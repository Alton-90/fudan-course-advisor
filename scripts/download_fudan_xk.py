"""
复旦大学选课系统（xk.fudan.edu.cn）本学期开放课程与培养方案批量下载脚本。
通过已认证的 JWT Token 与 Cookie，拉取：
1. 本学期全校全部开放的教学班（并标注是否可选、是否已在培养方案中、是否已选）
2. 个人培养方案课程清单（含模块层级与本学期开课状态）
3. 当前轮次已选课程
4. 可选导出脱敏后的全校公开课表（剔除个人可选/已选/培养方案标记与教师工号）
"""

import argparse
import csv
import json
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import requests

BASE_API = "https://xk.fudan.edu.cn/api/v1/student/course-select"

PUBLIC_FIELDS = [
    "教学班ID",
    "教学班代码",
    "课程代码",
    "课程名称",
    "学分",
    "授课教师",
    "开课院系",
    "课程类别",
    "课程性质",
    "校区",
    "上课时间地点",
    "人数上限",
    "总学时",
    "授课语言",
    "全英语",
    "考核方式",
    "考试时间",
    "选课备注",
]


def build_session(auth: dict) -> requests.Session:
    """构造带认证信息的 requests.Session。"""
    s = requests.Session()
    s.headers.update(
        {
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "Authorization": auth["authorization"],
            "Cookie": auth["cookie"],
            "Origin": "https://xk.fudan.edu.cn",
            "Referer": "https://xk.fudan.edu.cn/course-selection/",
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0"
            ),
        }
    )
    return s


def query_lessons_page(
    session: requests.Session,
    student_id: int,
    turn_id: int,
    page_no: int,
    page_size: int,
    can_select,
) -> tuple[int, int, list[dict]]:
    """拉取 query-lesson 指定页数据。"""
    url = f"{BASE_API}/query-lesson/{student_id}/{turn_id}"
    payload = {
        "turnId": turn_id,
        "studentId": student_id,
        "pageNo": page_no,
        "pageSize": page_size,
        "courseNameOrCode": "",
        "lessonNameOrCode": "",
        "teacherNameOrCode": "",
        "week": "",
        "grade": "",
        "departmentId": "",
        "majorId": "",
        "adminclassId": "",
        "campusId": "",
        "openDepartmentId": "",
        "courseTypeId": "",
        "coursePropertyId": "",
        "canSelect": can_select,
        "_canSelect": "可选" if can_select is True else "",
        "creditGte": None,
        "creditLte": None,
        "hasCount": None,
        "ids": None,
        "substitutedCourseId": None,
        "courseSubstitutePoolId": None,
        "sortField": "lesson",
        "sortType": "ASC",
    }
    resp = session.post(url, json=payload, timeout=30)
    resp.raise_for_status()
    data = resp.json().get("data") or {}
    page_info = data.get("pageInfo") or {}
    total_pages = int(page_info.get("totalPages", 0))
    lessons = data.get("lessons") or []
    return page_no, total_pages, lessons


def fetch_all_lessons(
    session: requests.Session,
    student_id: int,
    turn_id: int,
    can_select=None,
    page_size: int = 500,
    workers: int = 4,
) -> list[dict]:
    """并发拉取全部页的教学班列表。"""
    _, total_pages, first_items = query_lessons_page(
        session, student_id, turn_id, 1, page_size, can_select
    )
    pages = {1: first_items}
    if total_pages > 1:
        with ThreadPoolExecutor(max_workers=workers) as ex:
            futs = [
                ex.submit(query_lessons_page, session, student_id, turn_id, p, page_size, can_select)
                for p in range(2, total_pages + 1)
            ]
            for fut in as_completed(futs):
                p_no, _, items = fut.result()
                pages[p_no] = items
    all_items = []
    for p in range(1, total_pages + 1):
        all_items.extend(pages[p])
    return all_items


def flatten_major_plan(mp_data: dict) -> list[dict]:
    """展平个人培养方案树结构，提取所有方案内课程及所属模块路径。"""
    rows = []

    def walk(mod: dict, path: list[str]) -> None:
        name = mod.get("typeNameZh") or mod.get("programNameZh") or ""
        cur_path = path + ([name] if name else [])
        path_str = " > ".join(cur_path)
        for pc in mod.get("planCourses") or []:
            rows.append(
                {
                    "模块路径": path_str,
                    "课程ID": pc.get("id", ""),
                    "课程代码": pc.get("code", ""),
                    "课程名称": pc.get("nameZh", ""),
                    "英文名称": pc.get("nameEn", ""),
                    "是否必修": "是" if pc.get("compulsory") else "否",
                    "建议修读学期": pc.get("suggestTermsTextZh")
                    or pc.get("planCourseSuggestTermsTextZh")
                    or "",
                    "本学期是否开课": "是" if pc.get("open") == 1 else "否",
                    "备注": pc.get("remark") or "",
                }
            )
        for ch in mod.get("children") or []:
            walk(ch, cur_path)

    for m in mp_data.get("courseModules") or []:
        walk(m, [])
    return rows


def extract_lesson_row(
    lesson: dict,
    selectable_ids: set[int],
    selected_ids: set[int],
    plan_map: dict[str, list[str]],
) -> dict:
    """将单个教学班 JSON 提取为结构化中文表格行。"""
    course = lesson.get("course") or {}
    course_code = course.get("code") or ""
    teachers = lesson.get("teachers") or []
    teacher_names = "、".join(t.get("nameZh", "") for t in teachers if t.get("nameZh"))
    teacher_codes = ",".join(str(t.get("code", "")) for t in teachers if t.get("code"))
    dtp = lesson.get("dateTimePlace") or {}
    time_place = dtp.get("textZh") or ""
    lid = lesson.get("id")
    plan_modules = " | ".join(plan_map.get(course_code, []))

    return {
        "教学班ID": lid,
        "教学班代码": lesson.get("code", ""),
        "课程代码": course_code,
        "课程名称": lesson.get("nameZh") or course.get("nameZh") or "",
        "学分": course.get("credits", ""),
        "授课教师": teacher_names,
        "教师工号": teacher_codes,
        "是否当前可选": "是" if lid in selectable_ids else "否",
        "是否当前已选": "是" if lid in selected_ids else "否",
        "是否在培养方案中": "是" if plan_modules else "否",
        "培养方案所属模块": plan_modules,
        "开课院系": (lesson.get("openDepartment") or {}).get("nameZh", ""),
        "课程类别": (lesson.get("courseType") or {}).get("nameZh", ""),
        "课程性质": (lesson.get("courseProperty") or {}).get("nameZh", ""),
        "校区": (lesson.get("campus") or {}).get("nameZh", ""),
        "上课时间地点": time_place,
        "人数上限": lesson.get("limitCount", ""),
        "总学时": lesson.get("totalPeriod", ""),
        "授课语言": (lesson.get("teachLang") or {}).get("nameZh", ""),
        "全英语": "是" if lesson.get("allEnglish") else "否",
        "考核方式": (lesson.get("examMode") or {}).get("nameZh", ""),
        "考试时间": lesson.get("examDate") or "",
        "选课备注": lesson.get("selectionRemark") or "",
    }


def anonymize_public_rows(rows: list[dict]) -> list[dict]:
    """对公开课表中的教师姓名进行彻底脱敏（含授课教师列与上课时间地点列）。"""
    teacher_map: dict[str, str] = {}
    sanitized = []
    for row in rows:
        raw_teachers = [t.strip() for t in (row.get("授课教师") or "").split("、") if t.strip()]
        anon_names = []
        time_place = row.get("上课时间地点") or ""
        # 按长度降序替换，避免短名误伤长名
        for t in sorted(raw_teachers, key=len, reverse=True):
            if t not in teacher_map:
                teacher_map[t] = f"Teacher_{len(teacher_map) + 1:04d}"
            time_place = time_place.replace(t, "")
        for t in raw_teachers:
            anon_names.append(teacher_map[t])
        # 清理时间地点中去除教师名后多余的空格与孤立逗号
        cleaned_lines = []
        for line in time_place.splitlines():
            line = line.strip().rstrip(",，").strip()
            if line:
                cleaned_lines.append(line)
        new_row = dict(row)
        new_row["授课教师"] = "、".join(anon_names)
        new_row["上课时间地点"] = "\n".join(cleaned_lines)
        sanitized.append(new_row)
    return sanitized


def write_csv(rows: list[dict], path: Path, fieldnames: list[str] | None = None) -> None:
    if not rows:
        return
    cols = fieldnames or list(rows[0].keys())
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="下载复旦选课系统本学期开放课程与培养方案")
    parser.add_argument(
        "--auth-file",
        default="config/xk_auth.json",
        help="包含 authorization/cookie/studentId/turnId 的 JSON 文件（默认 config/xk_auth.json）",
    )
    parser.add_argument("--out-dir", default="data/private", help="私有数据输出目录（默认 data/private）")
    parser.add_argument("--semester-tag", default="current", help="输出文件名中的学期标识（如 2026_2027_2）")
    parser.add_argument("--export-public", default="", help="可选：额外导出脱敏公开课表 CSV 的路径")
    args = parser.parse_args()

    t0 = time.time()
    auth = json.loads(Path(args.auth_file).read_text(encoding="utf-8"))
    student_id = int(auth["studentId"])
    turn_id = int(auth["turnId"])
    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    session = build_session(auth)

    # 1. 培养方案
    mp_resp = session.get(f"{BASE_API}/major-plan/{turn_id}/{student_id}", timeout=30)
    mp_resp.raise_for_status()
    mp_json = mp_resp.json()
    plan_rows = flatten_major_plan(mp_json.get("data") or {})
    plan_map: dict[str, list[str]] = {}
    for r in plan_rows:
        code = r["课程代码"]
        if code:
            plan_map.setdefault(code, []).append(r["模块路径"])

    # 2. 当前已选课程
    sel_resp = session.get(f"{BASE_API}/selected-lessons/{turn_id}/{student_id}", timeout=30)
    sel_resp.raise_for_status()
    selected_lessons = sel_resp.json().get("data") or []
    selected_ids = {item["id"] for item in selected_lessons if "id" in item}

    # 3. 本学期全部开放课程 + 可选课程 ID 集
    all_lessons = fetch_all_lessons(session, student_id, turn_id, can_select=None, page_size=500)
    selectable_lessons = fetch_all_lessons(session, student_id, turn_id, can_select=True, page_size=500)
    selectable_ids = {item["id"] for item in selectable_lessons if "id" in item}

    # 导出开放课程 CSV & JSON
    lesson_rows = [
        extract_lesson_row(item, selectable_ids, selected_ids, plan_map) for item in all_lessons
    ]
    open_csv = out_dir / f"fudan_xk_{args.semester_tag}_open_courses.csv"
    open_json = out_dir / f"fudan_xk_{args.semester_tag}_open_courses.json"
    write_csv(lesson_rows, open_csv)
    open_json.write_text(json.dumps(all_lessons, ensure_ascii=False, indent=2), encoding="utf-8")

    # 导出个人培养方案 CSV & 已选课程 JSON
    plan_csv = out_dir / "fudan_xk_major_plan.csv"
    write_csv(plan_rows, plan_csv)
    sel_json = out_dir / "fudan_xk_selected_lessons.json"
    sel_json.write_text(json.dumps(selected_lessons, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.export_public:
        pub_path = Path(args.export_public).resolve()
        pub_path.parent.mkdir(parents=True, exist_ok=True)
        write_csv(anonymize_public_rows(lesson_rows), pub_path, fieldnames=PUBLIC_FIELDS)
        print(f"脱敏公开课表 CSV: {pub_path}")

    print(f"=== 下载完成 (耗时 {time.time() - t0:.2f} 秒) ===")
    print(
        f"全校本学期开放教学班: {len(all_lessons)} 条 "
        f"(其中当前可选: {len(selectable_ids)} 条, 当前已选: {len(selected_ids)} 条)"
    )
    print(
        f"个人培养方案课程条目: {len(plan_rows)} 条 "
        f"(其中本学期开课: {sum(1 for r in plan_rows if r['本学期是否开课'] == '是')} 条)"
    )
    print(f"开放课程 CSV: {open_csv}")
    print(f"培养方案 CSV: {plan_csv}")


if __name__ == "__main__":
    main()

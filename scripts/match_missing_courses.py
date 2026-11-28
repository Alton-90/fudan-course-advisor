"""
复旦大学通用版 2+X 培养方案缺口分析与高分课程匹配工具。

功能特点（适用于复旦全校任意本科专业）：
1. 自动解析任意学生的 `2plusX_audit.csv`：
   - 自动识别已通过课程与当前在读课程；
   - 自动扣除在读学分，精准识别仍存在真实缺口的必修单课与选修模块；
   - 自动识别通识核心七大模块中已修/在读的模块，避免重复推荐。
2. 自动关联个人培养方案 `fudan_xk_major_plan.csv` 与本学期开放课程表；
3. 自动关联评教数据 `fudan_ce_*.csv`（自动兼容 AnsweredPersonNum / AnsweredCount / ValidAnswerCount），
   采用「同课号+同教师 -> 同课名+同教师 -> 同课他师(参考)」两级匹配，兼容新旧课号；
4. 支持灵活命令行过滤（最低评教分、指定评教学期、排除特定课程代码前缀、仅看可选等）。
"""

import argparse
import csv
import re
from collections import defaultdict
from pathlib import Path


def norm_text(s: str) -> str:
    """标准化课程名/模块名，消除全角括号、星号与空白差异。"""
    s = (s or "").strip()
    s = s.replace("（", "(").replace("）", ")").replace("*", "").replace(" ", "").replace("\u3000", "")
    return s.lower()


def strip_module_title(raw: str) -> str:
    """清洗审核表中的模块标题，去除编号前缀与括号说明。"""
    s = (raw or "").strip()
    # 去除括号内要求说明，如 "(所有子项均应满足要求)" "(要求子组数量0)"
    s = re.sub(r"[\(（][^()（）]*[\)）]", "", s).strip()
    # 去除开头中文/阿拉伯编号，如 "一 " "(一) " "1.2 " "2.1.1 "
    s = re.sub(r"^(?:[一二三四五六七八九十]+[、\s]*|[\(（][一二三四五六七八九十]+[\)）]\s*|\d+(?:\.\d+)*\s+)", "", s)
    return s.strip()


def load_csv(path: Path) -> list[dict]:
    with path.open("r", encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def parse_float(val: str, default: float = 0.0) -> float:
    try:
        return float(val)
    except Exception:
        return default


def parse_audit_csv(audit_path: Path) -> dict:
    """
    通用解析 2plusX_audit.csv：
    返回：
    - completed_or_reading_codes: 已通过或在读的课程代码集合
    - completed_or_reading_names: 已通过或在读的标准化课程名集合
    - missing_mandatory_courses: dict[code, 模块说明]，未通过且非在读的必修单课
    - missing_module_keywords: dict[clean_module_name, 剩余缺口学分]，扣除在读后仍有缺口的模块
    - fulfilled_ge_submodules: 已修或在读的通识七大模块子模块名集合
    """
    completed_or_reading_codes: set[str] = set()
    completed_or_reading_names: set[str] = set()
    missing_mandatory_courses: dict[str, str] = {}

    # 记录每个模块行的缺口及该模块下紧跟的“在读”学分
    module_entries: list[dict] = []
    current_module_idx: int | None = None
    fulfilled_ge_submodules: set[str] = set()

    ge_submodule_names = [
        "文史经典与文化传承",
        "哲学智慧与批判性思维",
        "文明对话与世界视野",
        "社会研究与当代中国",
        "科学探索与技术创新",
        "生态环境与生命关怀",
        "艺术创作与审美体验",
        "通识微课",
    ]

    with audit_path.open("r", encoding="utf-8-sig") as f:
        in_table = False
        for row in csv.reader(f):
            if not row:
                continue
            if row[0].strip() == "序号" and len(row) >= 8 and row[1].strip() == "代码":
                in_table = True
                continue
            if not in_table:
                continue

            # 课程明细行（首列为数字序号）
            if row[0].strip().isdigit() and len(row) >= 9:
                code = row[1].strip()
                name = row[2].strip()
                compulsory = row[3].strip()
                credits = parse_float(row[4])
                passed = row[7].strip()
                reading = row[8].strip()

                if passed == "是" or reading == "在读":
                    completed_or_reading_codes.add(code)
                    completed_or_reading_names.add(norm_text(name))
                    if current_module_idx is not None:
                        mod_title = module_entries[current_module_idx]["clean_title"]
                        for ge_sub in ge_submodule_names:
                            if ge_sub in mod_title:
                                fulfilled_ge_submodules.add(ge_sub)
                        if reading == "在读":
                            module_entries[current_module_idx]["reading_credits"] += credits
                elif compulsory == "是" and passed == "否" and reading != "在读":
                    parent_title = (
                        module_entries[current_module_idx]["clean_title"]
                        if current_module_idx is not None
                        else "必修课程"
                    )
                    missing_mandatory_courses[code] = f"{parent_title}(必修未修)"
            else:
                # 模块汇总行
                raw_title = row[0].strip()
                req_credits = parse_float(row[1]) if len(row) > 1 else 0.0
                done_credits = parse_float(row[2]) if len(row) > 2 else 0.0
                status_str = row[4].strip() if len(row) > 4 else ""
                m_gap = re.search(r"缺([\d.]+)分", status_str)
                gap_credits = float(m_gap.group(1)) if m_gap else max(0.0, req_credits - done_credits)
                clean_title = strip_module_title(raw_title)
                module_entries.append(
                    {
                        "raw_title": raw_title,
                        "clean_title": clean_title,
                        "req_credits": req_credits,
                        "done_credits": done_credits,
                        "gap_credits": gap_credits,
                        "reading_credits": 0.0,
                        "status_str": status_str,
                    }
                )
                current_module_idx = len(module_entries) - 1

    # 为每个模块行维护父级标题栈，并把子模块的在读学分向上汇总
    # 识别编号层级：一/(一)/1/1.1/1.1.1
    def detect_level(raw_t: str) -> int:
        s = raw_t.strip()
        if re.match(r"^[一二三四五六七八九十]+[、\s]", s):
            return 1
        if re.match(r"^[\(（][一二三四五六七八九十]+[\)）]", s):
            return 2
        m_num = re.match(r"^(\d+(?:\.\d+)*)\s+", s)
        if m_num:
            return 2 + len(m_num.group(1).split("."))
        return 0

    for entry in module_entries:
        entry["level"] = detect_level(entry["raw_title"])
        entry["total_reading"] = entry["reading_credits"]
        entry["has_child"] = False
        entry["parent_title"] = ""

    # 向上累计在读学分并记录最近父标题
    stack: list[int] = []
    for i, entry in enumerate(module_entries):
        lvl = entry["level"]
        if lvl == 0:
            stack.clear()
            continue
        while stack and module_entries[stack[-1]]["level"] >= lvl:
            stack.pop()
        if stack:
            p_idx = stack[-1]
            module_entries[p_idx]["has_child"] = True
            entry["parent_title"] = module_entries[p_idx]["clean_title"]
        stack.append(i)
        if entry["reading_credits"] > 0:
            for anc_idx in stack[:-1]:
                module_entries[anc_idx]["total_reading"] += entry["reading_credits"]

    missing_modules: list[dict] = []
    ignore_top_titles = {
        "2+X方案整体修读情况",
        "2修读情况",
        "X修读情况",
        "通识教育课程",
        "通识教育核心课程",
        "通识教育专项教育课程",
        "专业培养课程",
        "专业核心教育课程",
        "专业进阶模块",
    }
    for entry in module_entries:
        title = entry["clean_title"]
        if not title or title in ignore_top_titles:
            continue
        net_gap = round(entry["gap_credits"] - entry["total_reading"], 2)
        if net_gap > 0 and "缺" in entry["status_str"]:
            # 若该模块只含纯必修单课（如国家安全教育/军事课程/大类基础/专业核心B组），已由 missing_mandatory_courses 精确覆盖
            missing_modules.append(
                {
                    "title": title,
                    "parent": entry["parent_title"],
                    "net_gap": net_gap,
                }
            )

    return {
        "completed_or_reading_codes": completed_or_reading_codes,
        "completed_or_reading_names": completed_or_reading_names,
        "missing_mandatory_courses": missing_mandatory_courses,
        "missing_modules": missing_modules,
        "fulfilled_ge_submodules": fulfilled_ge_submodules,
    }


def detect_recent_regular_semesters(ce_rows: list[dict], count: int = 2) -> list[str]:
    """自动从评教 CSV 中识别最近 N 个非暑期正学期（如 2025-2026-2、2025-2026-1）。"""
    sems = sorted(
        {r["学期"].strip() for r in ce_rows if r.get("学期") and not r["学期"].strip().endswith("-3")},
        reverse=True,
    )
    return sems[:count]


def build_ce_index(ce_rows: list[dict], target_semesters: set[str]) -> dict:
    """构建评教数据多级查询索引，兼容 AnsweredCount / ValidAnswerCount / AnsweredPersonNum。"""
    idx_code_teacher = defaultdict(list)
    idx_name_teacher = defaultdict(list)
    idx_course_code = defaultdict(list)
    idx_course_name = defaultdict(list)

    for r in ce_rows:
        sem = (r.get("学期") or "").strip()
        if target_semesters and sem not in target_semesters:
            continue
        code = (r.get("课程代码") or "").strip()
        cname = norm_text(r.get("课程名称") or "")
        tname = (r.get("教师姓名") or "").strip()
        try:
            avg = float(r["平均分"])
            ans_c = int(float(r.get("实评人次") or 0))
            ans_v = int(float(r.get("有效份数") or 0))
            ans_p = int(float(r.get("评价人数") or 0))
            ans = ans_c if ans_c > 0 else (ans_v if ans_v > 0 else ans_p)
        except Exception:
            continue
        rec = {"sem": sem, "teacher": tname, "avg": avg, "ans": ans}
        idx_code_teacher[(code, tname)].append(rec)
        idx_name_teacher[(cname, tname)].append(rec)
        idx_course_code[code].append(rec)
        idx_course_name[cname].append(rec)

    return {
        "code_teacher": idx_code_teacher,
        "name_teacher": idx_name_teacher,
        "course_code": idx_course_code,
        "course_name": idx_course_name,
    }


def calc_stats(recs: list[dict]) -> dict | None:
    if not recs:
        return None
    total_ans = sum(x["ans"] for x in recs)
    weighted_avg = (
        sum(x["avg"] * x["ans"] for x in recs) / total_ans
        if total_ans > 0
        else sum(x["avg"] for x in recs) / len(recs)
    )
    simple_avg = sum(x["avg"] for x in recs) / len(recs)
    sems = sorted({x["sem"] for x in recs}, reverse=True)
    detail = "; ".join(
        f"{x['sem']}({x['teacher']}:{x['avg']:.2f}分/{x['ans']}人)"
        for x in sorted(recs, key=lambda z: z["sem"], reverse=True)
    )
    return {
        "weighted_avg": round(weighted_avg, 2),
        "simple_avg": round(simple_avg, 2),
        "total_ans": total_ans,
        "sems": ",".join(sems),
        "detail": detail,
    }


def write_csv(rows: list[dict], path: Path) -> None:
    if not rows:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="复旦通用版 2+X 缺失课程与高分评教匹配脚本")
    parser.add_argument("--audit", default="data/private/2plusX_audit.csv", help="2+X 方案审核表 CSV 路径")
    parser.add_argument("--plan", default="data/private/fudan_xk_major_plan.csv", help="个人培养方案 CSV 路径")
    parser.add_argument(
        "--open-courses",
        default="data/private/fudan_xk_current_open_courses.csv",
        help="本学期开放课程 CSV 路径",
    )
    parser.add_argument("--ce-data", default="data/private/fudan_ce_4_semesters.csv", help="评教数据 CSV 路径")
    parser.add_argument("--completed", default="", help="可选：额外已修课程 CSV 路径")
    parser.add_argument("--semesters", default="", help="指定评教学期（逗号分隔），留空则自动取最近两个正学期")
    parser.add_argument("--min-score", type=float, default=90.0, help="最低评教加权均分阈值（默认 90.0）")
    parser.add_argument(
        "--exclude-prefixes",
        default="",
        help="可选：排除指定课程代码前缀（逗号分隔，如 STAT,COMP）",
    )
    parser.add_argument("--avoid-ge-modules", default="", help="可选：需回避的通识七大模块关键词（逗号分隔，如 社会研究）")
    parser.add_argument("--include-unselectable", action="store_true", help="是否包含当前不可选的开放教学班")
    parser.add_argument("--out-dir", default="output", help="结果输出目录（默认 output）")
    args = parser.parse_args()

    audit_info = parse_audit_csv(Path(args.audit))
    completed_codes = set(audit_info["completed_or_reading_codes"])
    completed_names = set(audit_info["completed_or_reading_names"])

    if args.completed and Path(args.completed).exists():
        for r in load_csv(Path(args.completed)):
            if r.get("课程代码"):
                completed_codes.add(r["课程代码"].strip())
            if r.get("课程名称"):
                completed_names.add(norm_text(r["课程名称"]))

    avoid_ge = {x.strip() for x in args.avoid_ge_modules.split(",") if x.strip()}
    exclude_prefixes = tuple(x.strip().upper() for x in args.exclude_prefixes.split(",") if x.strip())

    # 将缺失模块与培养方案课程树映射
    plan_rows = load_csv(Path(args.plan))
    missing_code_to_modules: dict[str, list[str]] = defaultdict(list)

    for code, desc in audit_info["missing_mandatory_courses"].items():
        if code not in completed_codes:
            missing_code_to_modules[code].append(desc)

    has_ge_gap = any("七大模块" in m["title"] for m in audit_info["missing_modules"])
    # 过滤掉纯单课必修已覆盖的模块，保留选修/进阶类缺失模块，并携带父级路径消除 A组/B组 歧义
    mandatory_parent_titles = {
        v.split("(")[0] for v in audit_info["missing_mandatory_courses"].values()
    }
    missing_elective_modules = [
        m
        for m in audit_info["missing_modules"]
        if "七大模块" not in m["title"]
        and m["title"] not in mandatory_parent_titles
        and m["title"] not in {"大类基础课程"}
    ]

    for r in plan_rows:
        code = (r.get("课程代码") or "").strip()
        name = (r.get("课程名称") or "").strip()
        mod_path = (r.get("模块路径") or "").strip()
        if not code or code in completed_codes or norm_text(name) in completed_names:
            continue

        # 1) 通识核心七大模块动态匹配
        if has_ge_gap and "核心课程七大模块" in mod_path:
            sub_name = mod_path.split(">")[-1].strip()
            if sub_name in audit_info["fulfilled_ge_submodules"]:
                continue
            if any(av in sub_name for av in avoid_ge):
                continue
            label = f"通识七大模块-{sub_name}"
            if label not in missing_code_to_modules[code]:
                missing_code_to_modules[code].append(label)
            continue

        # 2) 其他选修/进阶缺失模块按父子路径精确匹配
        path_parts = [strip_module_title(p) for p in mod_path.split(">")]
        for m in missing_elective_modules:
            m_name, m_parent, gap = m["title"], m["parent"], m["net_gap"]
            # 若模块名较短（如 A组/B组），必须同时匹配其父级模块名
            if m_name in {"A组", "B组", "C组"}:
                matched = bool(m_parent) and (m_parent in path_parts) and (m_name in path_parts)
                label = f"{m_parent}-{m_name}(缺{gap:g}分)"
            else:
                matched = m_name in path_parts
                label = f"{m_name}(缺{gap:g}分)"
            if matched and label not in missing_code_to_modules[code]:
                missing_code_to_modules[code].append(label)

    # 加载评教数据并构建索引
    ce_rows = load_csv(Path(args.ce_data))
    if args.semesters.strip():
        target_sems = {s.strip() for s in args.semesters.split(",") if s.strip()}
    else:
        target_sems = set(detect_recent_regular_semesters(ce_rows, count=2))
    print(f"已修/在读课程数: {len(completed_codes)}")
    print(f"识别到缺失模块: {audit_info['missing_modules']}")
    print(f"识别到未修必修单课: {list(audit_info['missing_mandatory_courses'].keys())}")
    print(f"评教统计学期: {sorted(target_sems, reverse=True)}")

    ce_idx = build_ce_index(ce_rows, target_sems)

    # 匹配本学期开放课程
    open_rows = load_csv(Path(args.open_courses))
    matched_all = []
    matched_high = []

    for r in open_rows:
        code = (r.get("课程代码") or "").strip()
        cname = (r.get("课程名称") or "").strip()
        if code not in missing_code_to_modules:
            continue
        if code in completed_codes or norm_text(cname) in completed_names:
            continue
        if exclude_prefixes and code.upper().startswith(exclude_prefixes):
            continue

        is_selectable = r.get("是否当前可选", "是") == "是"
        is_selected = r.get("是否当前已选", "否") == "是"
        if not args.include_unselectable and not (is_selectable or is_selected):
            continue

        teachers = [t.strip() for t in (r.get("授课教师") or "").split("、") if t.strip()]
        exact_recs = []
        match_type = "无目标学期评教"
        for t in teachers:
            recs = ce_idx["code_teacher"].get((code, t), [])
            if recs:
                exact_recs.extend(recs)
                match_type = "同课号+同教师"
            else:
                recs2 = ce_idx["name_teacher"].get((norm_text(cname), t), [])
                if recs2:
                    exact_recs.extend(recs2)
                    match_type = "同课名+同教师"

        stats = calc_stats(exact_recs)
        if not stats:
            course_recs = ce_idx["course_code"].get(code) or ce_idx["course_name"].get(norm_text(cname)) or []
            if course_recs:
                stats = calc_stats(course_recs)
                match_type = "同课其他教师(参考)"

        out_row = {
            "缺失模块": " | ".join(missing_code_to_modules[code]),
            "状态": "已选" if is_selected else ("可选" if is_selectable else "不可选"),
            "课程代码": code,
            "教学班代码": r.get("教学班代码", ""),
            "课程名称": cname,
            "学分": r.get("学分", ""),
            "授课教师": r.get("授课教师", ""),
            "匹配方式": match_type,
            "加权均分": stats["weighted_avg"] if stats else "",
            "简单均分": stats["simple_avg"] if stats else "",
            "总评价人数": stats["total_ans"] if stats else 0,
            "评教覆盖学期": stats["sems"] if stats else "",
            "评教明细": stats["detail"] if stats else "",
            "上课时间地点": r.get("上课时间地点", ""),
            "人数上限": r.get("人数上限", ""),
            "考核方式": r.get("考核方式", ""),
            "选课备注": r.get("选课备注", ""),
        }
        matched_all.append(out_row)
        if stats and stats["weighted_avg"] >= args.min_score:
            matched_high.append(out_row)

    matched_high.sort(key=lambda x: (x["缺失模块"], -(x["加权均分"] or 0), -(x["总评价人数"] or 0)))
    matched_all.sort(key=lambda x: (x["缺失模块"], -(x["加权均分"] if x["加权均分"] != "" else -1)))

    out_dir = Path(args.out_dir).resolve()
    high_path = out_dir / f"missing_courses_ge_{int(args.min_score)}.csv"
    all_path = out_dir / "missing_courses_all_selectable.csv"
    write_csv(matched_high, high_path)
    write_csv(matched_all, all_path)

    print(f"\n=== 匹配完成 ===")
    print(f"缺失模块可选教学班总数: {len(matched_all)}")
    print(f"其中加权均分 >= {args.min_score} 的教学班数: {len(matched_high)}")
    print(f"高分结果 CSV: {high_path}")
    print(f"全量结果 CSV: {all_path}")


if __name__ == "__main__":
    main()

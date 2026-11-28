"""
复旦大学教学质量管理平台（ce.fudan.edu.cn）评教问卷数据批量下载脚本。
通过解析前端 AES-ECB 请求加密协议，并发分页拉取指定学期的全部问卷评价人数与平均分，
并导出为 UTF-8 BOM CSV 文件（Excel 兼容）及原始 JSON 文件。
"""

import argparse
import base64
import copy
import csv
import json
import math
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import requests
from Crypto.Cipher import AES
from Crypto.Util.Padding import pad, unpad

# 前端静态资源中固定的 AES-ECB 密钥
AES_KEY = b"nfZYwnW2ppQc3CXr"
API_URL = (
    "https://ce.fudan.edu.cn/stat/SchoolFinalEvaluationResult/"
    "GetEvaluationResultClassTeacherListAsync"
)
HEADERS = {
    "accept": "application/json",
    "content-type": "application/json; charset=utf-8",
    "origin": "https://ce.fudan.edu.cn",
    "referer": "https://ce.fudan.edu.cn/index.html?v=4.7.1",
    "user-agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0"
    ),
}

# CSV 优先展示的中文列映射（其余字段将自动追加在后）
PRIMARY_COLUMNS = [
    ("Semester", "学期"),
    ("QuestionnaireName", "问卷名称"),
    ("QuestionnaireId", "问卷ID"),
    ("CourseCode", "课程代码"),
    ("CourseName", "课程名称"),
    ("ClassNumber", "教学班代码"),
    ("TeacherName", "教师姓名"),
    ("TeacherCode", "教师工号"),
    ("CourseDepartmentName", "课程所属学院"),
    ("TeacherDepartmentName", "教师所属学院"),
    ("EvaluationType", "评价类型"),
    ("CourseCreditStr", "学分"),
    ("SelectedPersonNum", "选课人数"),
    ("AnsweredPersonNum", "评价人数"),
    ("ShouldAnswerCount", "应评人次"),
    ("AnsweredCount", "实评人次"),
    ("ValidAnswerCount", "有效份数"),
    ("ParticipationRateStr", "参评率"),
    ("AvgScore", "平均分"),
    ("AvgScoreStr", "平均分(文本)"),
    ("MedianScore", "中位数"),
    ("StandardDeviationStr", "标准差"),
    ("TaskName", "任务名称"),
]


def decrypt_payload(raw_b64: str) -> tuple[dict, str]:
    """解密前端 Base64 AES-ECB 请求体，返回 (JSON对象, 尾部8位盐值)。"""
    cipher = AES.new(AES_KEY, AES.MODE_ECB)
    plain = unpad(cipher.decrypt(base64.b64decode(raw_b64.strip())), 16).decode("utf-8")
    decoder = json.JSONDecoder()
    obj, end_idx = decoder.raw_decode(plain)
    salt = plain[end_idx:]
    return obj, salt


def encrypt_payload(obj: dict, salt: str) -> str:
    """将 JSON 对象与尾部盐值重新加密为前端一致的 Base64 字符串。"""
    plain = json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + salt
    cipher = AES.new(AES_KEY, AES.MODE_ECB)
    encrypted = cipher.encrypt(pad(plain.encode("utf-8"), 16))
    return base64.b64encode(encrypted).decode("ascii")


def fetch_page(
    session: requests.Session,
    base_obj: dict,
    salt: str,
    page_index: int,
    page_size: int,
    max_retries: int = 4,
) -> tuple[int, int, list[dict]]:
    """拉取指定页码的数据，带自动重试机制。返回 (页码, 总条数, 当前页记录列表)。"""
    req_obj = copy.deepcopy(base_obj)
    req_obj["SystemParams"]["PageContext"]["PageIndex"] = page_index
    req_obj["SystemParams"]["PageContext"]["PageSize"] = page_size
    enc_body = encrypt_payload(req_obj, salt)

    last_err = None
    for attempt in range(1, max_retries + 1):
        try:
            resp = session.post(API_URL, data=enc_body, headers=HEADERS, timeout=30)
            resp.raise_for_status()
            data = resp.json()
            if not data.get("Success"):
                raise RuntimeError(
                    f"接口返回失败: {data.get('Message')} (Status={data.get('Status')})"
                )
            val = data.get("Value") or {}
            total_count = int(val.get("TotalCount", 0))
            items = val.get("Items") or []
            return page_index, total_count, items
        except Exception as exc:
            last_err = exc
            time.sleep(min(2 * attempt, 6))
    raise RuntimeError(f"第 {page_index} 页请求连续失败: {last_err}")


def save_outputs(items: list[dict], out_dir: Path, prefix: str) -> tuple[Path, Path]:
    """将结果分别保存为 CSV（UTF-8 BOM）与 JSON 文件。"""
    csv_path = out_dir / f"{prefix}.csv"
    json_path = out_dir / f"{prefix}.json"

    with json_path.open("w", encoding="utf-8") as f:
        json.dump(items, f, ensure_ascii=False, indent=2)

    primary_keys = [k for k, _ in PRIMARY_COLUMNS]
    extra_keys = []
    seen = set(primary_keys)
    for row in items:
        for k in row.keys():
            if k not in seen:
                seen.add(k)
                extra_keys.append(k)

    header_labels = [label for _, label in PRIMARY_COLUMNS] + extra_keys
    field_keys = primary_keys + extra_keys

    with csv_path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(header_labels)
        for row in items:
            writer.writerow([row.get(k, "") for k in field_keys])

    return csv_path, json_path


def main() -> None:
    parser = argparse.ArgumentParser(description="批量下载复旦教学质量管理平台评教问卷数据")
    parser.add_argument(
        "--raw-file",
        default="config/raw_payload.txt",
        help="包含浏览器 cURL --data-raw 密文的文本文件路径（默认 config/raw_payload.txt）",
    )
    parser.add_argument("--page-size", type=int, default=1000, help="请求每页条数（默认 1000）")
    parser.add_argument("--workers", type=int, default=6, help="并发线程数（默认 6）")
    parser.add_argument("--out-dir", default="data/private", help="输出目录（默认 data/private）")
    parser.add_argument("--prefix", default="fudan_ce_4_semesters", help="输出文件名前缀")
    args = parser.parse_args()

    raw_b64 = Path(args.raw_file).read_text(encoding="utf-8").strip()
    base_obj, salt = decrypt_payload(raw_b64)
    semesters = base_obj.get("RequestParams", {}).get("Semesters", [])
    print(f"目标学期: {semesters}")

    start_time = time.time()
    session = requests.Session()

    _, total_count, first_items = fetch_page(session, base_obj, salt, 1, args.page_size)
    actual_page_size = len(first_items)
    if total_count == 0 or actual_page_size == 0:
        raise RuntimeError(f"第 1 页未返回数据: TotalCount={total_count}, Returned={actual_page_size}")

    effective_page_size = (
        min(args.page_size, actual_page_size) if total_count > actual_page_size else args.page_size
    )
    total_pages = math.ceil(total_count / effective_page_size)
    print(
        f"探测完成: TotalCount={total_count}, 请求 PageSize={args.page_size}, "
        f"实际返回={actual_page_size}, 总页数={total_pages}"
    )

    pages_data: dict[int, list[dict]] = {1: first_items}
    if total_pages > 1:
        with ThreadPoolExecutor(max_workers=args.workers) as executor:
            futures = {
                executor.submit(fetch_page, session, base_obj, salt, p, effective_page_size): p
                for p in range(2, total_pages + 1)
            }
            done_pages = 1
            for fut in as_completed(futures):
                p_idx, _, items = fut.result()
                pages_data[p_idx] = items
                done_pages += 1
                if done_pages % 5 == 0 or done_pages == total_pages:
                    print(f"进度: {done_pages}/{total_pages} 页 ({done_pages * 100 / total_pages:.1f}%)")

    all_items: list[dict] = []
    for p in range(1, total_pages + 1):
        all_items.extend(pages_data[p])

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    csv_path, json_path = save_outputs(all_items, out_dir, args.prefix)

    elapsed = time.time() - start_time
    sem_counts = Counter(item.get("Semester", "未知") for item in all_items)
    print("\n=== 下载完成 ===")
    print(f"耗时: {elapsed:.2f} 秒")
    print(f"预期总条数: {total_count} | 实际获取条数: {len(all_items)}")
    print("各学期条数统计:")
    for sem, cnt in sorted(sem_counts.items(), reverse=True):
        print(f"  - {sem}: {cnt}")
    print(f"CSV 文件: {csv_path}")
    print(f"JSON 文件: {json_path}")


if __name__ == "__main__":
    main()

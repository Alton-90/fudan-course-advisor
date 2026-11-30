# Fudan Course Advisor（复旦大学 2+X 选课、评教与修读进度数据爬取工具）

每次选课都要在**选课系统、课评、培养方案完成情况**之间来回切？可以参考这套 **MIT 开源**的本地脚本，把全部数据一次性下载到本地，直接交给 **AI 协助选课并协调上课时间**。

1. **拉全近 4 学期评教均分与评价人数**（`ce.fudan.edu.cn`，实测 **21,778 条**）；
2. **拉全本学期开放课表与个人培养方案**（`xk.fudan.edu.cn`，实测 **3,646 个教学班**）；
3. **自动核对培养方案缺口**：从「**复旦 ehall → 培养方案完成情况 → 2+X方案审核**」导出审核表，自动扣除已修与在读学分；
4. **同课同师加权匹配（兼容复旦新旧课号）**：直接输出 **90+ 缺失好课表格**，支持按前缀排除不想选的课程，也便于导入 AI 进行时间冲突排查与排课规划。

> [!IMPORTANT]
> ⚠️ **纯本地运行，用自己账号查数据，无抢课功能，不上传任何隐私。**

---

## 工作流架构

```mermaid
flowchart LR
    A["评教数据采集 - ce.fudan.edu.cn"] --> D["同课同师加权匹配与缺口核对"]
    B["开放课表与培养方案 - xk.fudan.edu.cn"] --> D
    C["2+X方案审核导出 - 复旦 ehall"] --> D
    D --> E["输出 90+ 缺失好课表格 CSV / 交由 AI 协助排课"]
```

---

## 目录结构

```text
fudan-course-advisor/
├── config/
│   └── xk_auth.example.json                           # 选课系统鉴权配置模板（切勿提交真实凭据）
├── data/
│   └── public/
│       └── fudan_2026_2027_2_open_courses_public.csv  # 2026-2027-2 全校公开课表（已脱敏，3646 个教学班）
├── scripts/
│   ├── download_fudan_ce.py                           # 评教平台 AES-ECB 接口并发抓取
│   ├── download_fudan_xk.py                           # 选课系统开放课程与培养方案抓取
│   ├── export_2plusX_audit.js                         # 浏览器控制台一键导出 2+X 方案审核表
│   └── match_missing_courses.py                       # 全校任意专业通用：缺口解析 + 评教交叉匹配
├── requirements.txt
├── LICENSE
├── .gitignore
└── README.md
```

---

## 快速开始

### 0. 安装依赖

需要 Python 3.10+：

```bash
pip install -r requirements.txt
```

### 1. 下载评教数据（`ce.fudan.edu.cn`）

1. 在浏览器登录 `https://ce.fudan.edu.cn`，进入「全校期末评教结果」，勾选需要拉取的学期。
2. 按 `F12` → **Network（网络）** → 过滤 `GetEvaluationResultClassTeacherListAsync`，点击一次查询或翻页。
3. 右键该请求 → **Copy as cURL (bash)**，将其中的 `--data-raw '...'` 密文保存到本地 `config/raw_payload.txt`（该文件已被 `.gitignore` 忽略）。
4. 运行并发下载脚本：

```bash
python scripts/download_fudan_ce.py --raw-file config/raw_payload.txt --page-size 1000 --workers 6 --out-dir data/private
```

> **技术说明**：脚本自动解析前端固定的 `AES-ECB (PKCS7 + 8字节盐)` 加密协议，并发拉取全部页码。另针对 2025-2026-1/2 学期平台将评价人数记在 `AnsweredCount` / `ValidAnswerCount` 而 `AnsweredPersonNum` 为 0 的情况，匹配脚本已自动兼容。

### 2. 下载本学期开放课程与个人培养方案（`xk.fudan.edu.cn`）

1. 复制 `config/xk_auth.example.json` 为 `config/xk_auth.json`（已被 `.gitignore` 忽略）。
2. 打开选课页面，地址栏格式为 `https://xk.fudan.edu.cn/course-selection/#/course-select/{studentId}/turn/{turnId}/select`，可直接读出 `studentId` 和 `turnId`；再按 `F12` → **Network** → **Fetch/XHR**，从任意接口请求头复制 `Authorization` 和 `Cookie` 填入 `config/xk_auth.json`。
3. 运行下载脚本：

```bash
python scripts/download_fudan_xk.py --auth-file config/xk_auth.json --semester-tag 2026_2027_2 --out-dir data/private
```

如需同时导出不含个人选课/培养方案标记的脱敏全校公开课表，可追加 `--export-public data/public/open_courses_public.csv`。

### 3. 导出「2+X方案审核」表格

1. 进入 **复旦 ehall（`https://ehall.fudan.edu.cn`）→ 培养方案完成情况 → 点击「进入服务」→ 2+X方案审核**（教务系统页面 `https://fdjwgl.fudan.edu.cn/student/for-std/program-completion-preview/new-info/{studentId}`），确认各折叠模块已展开。
2. 按 `F12` → **Console（控制台）**（如提示禁止粘贴，先输入 `allow pasting` 回车）。
3. 复制粘贴 [scripts/export_2plusX_audit.js](scripts/export_2plusX_audit.js) 中的代码回车，浏览器自动下载 `2plusX_audit.csv`，将其放入 `data/private/2plusX_audit.csv`。

### 4. 自动核对毕业缺口并筛选高分课程（全校任意专业通用）

```bash
python scripts/match_missing_courses.py --audit data/private/2plusX_audit.csv --plan data/private/fudan_xk_major_plan.csv --open-courses data/private/fudan_xk_2026_2027_2_open_courses.csv --ce-data data/private/fudan_ce_4_semesters.csv --min-score 90 --out-dir output
```

#### 常用进阶参数
- `--exclude-prefixes STAT,COMP`：按课程代码前缀排除不感兴趣的学科方向（如排除统计/计算机类课程）。
- `--avoid-ge-modules 社会研究`：排除本专业培养方案要求回避的通识七大模块。
- `--semesters 2025-2026-2,2025-2026-1`：手动指定评教统计学期（默认自动取最近两个非暑期正学期）。
- `--include-unselectable`：包含当前无选课资格但本学期开放的旁听/参考教学班。

输出文件（UTF-8 BOM，Excel 双击直接打开不乱码）：
- `output/missing_courses_ge_90.csv`：满足缺口 + 可选 + 加权均分 ≥ 90 的高分清单
- `output/missing_courses_all_selectable.csv`：全部可选缺失课程及评教明细

---

## 隐私与合规声明

- 本仓库**不包含**任何个人学号、姓名、成绩单、培养方案进度、登录凭据（Token/Cookie）以及校内教师评教数据。
- `.gitignore` 已默认屏蔽 `config/xk_auth.json`、`config/raw_payload.txt`、`data/private/` 与 `output/`，请勿手动强制提交个人数据或校内非公开评教数据至公开仓库。
- 本项目仅用于个人学习与选课辅助，不包含任何自动抢课/高频压测功能，请遵守学校网络与信息安全相关规定，合理控制请求频率。

---

## 致谢

本项目在开发与文档整理过程中得到了 **Claude** 与 **Gemini** 的协作支持。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

---

## Star 历史

如果这个工具帮到了你，欢迎点个 Star 支持一下！

<a href="https://www.star-history.com/#Alton-90/fudan-course-advisor&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=Alton-90/fudan-course-advisor&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=Alton-90/fudan-course-advisor&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=Alton-90/fudan-course-advisor&type=Date" />
  </picture>
</a>

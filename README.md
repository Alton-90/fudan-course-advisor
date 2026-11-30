# Fudan Course Advisor（复旦大学 2+X 选课、评教与修读进度本地数据工具集）

一套基于 **MIT 协议**开源的本地选课数据工具集（提供 **Chrome / Edge 浏览器扩展** 与 **Python 命令行脚本** 两种使用方式），用于打通 **复旦教学质量管理平台（`ce.fudan.edu.cn`）**、**复旦选课系统（`xk.fudan.edu.cn`）** 与 **复旦 ehall「2+X 方案审核」** 三个分散数据源，将评教、开放课表与修读进度统一聚合为本地结构化 CSV，减少选课期间跨系统查表成本，并可直接作为上下文供 AI 工具辅助选课与协调上课时间。

### 核心功能

1. **多学期评教数据采集**（`ce.fudan.edu.cn`）：并发拉取近 4 学期全校期末评教均分与评价人数（实测 **21,778 条**记录）；
2. **本学期开放课表与培养方案采集**（`xk.fudan.edu.cn`）：拉取本学期全校开放教学班（实测 **3,646 个教学班**）及个人培养方案要求；
3. **2+X 方案审核导出与缺口核算**：从「复旦 ehall → 培养方案完成情况 → 2+X方案审核」导出审核表，自动扣除已修与在读学分，精准定位未完成模块缺口；
4. **同课同师加权匹配与高分筛选**：兼容复旦新旧课号，按「同课号 + 同教师 / 同课名 + 同教师」两级加权匹配，输出近两学期评教 ≥ 90 分的缺失课程清单，支持按课程代码前缀排除不感兴趣的学科方向。

> [!IMPORTANT]
> 本工具集完全在本地运行，仅使用用户本人账号凭据获取数据；不包含任何自动抢课或高频压测功能，亦不向任何第三方上传个人隐私或校内非公开数据。

---

## 工作流架构

```mermaid
flowchart LR
    A["评教数据<br/>ce.fudan.edu.cn"] --> D["本地数据聚合<br/>扩展 / 脚本"]
    B["开放课表与方案<br/>xk.fudan.edu.cn"] --> D
    C["2+X 方案审核<br/>复旦 ehall"] --> D
    D --> E["结构化 CSV<br/>供 AI 辅助排课"]
    D --> F["高分缺口清单<br/>Python 自动匹配"]
```

---

## 目录结构

```text
fudan-course-advisor/
├── extension/                                         # Chrome / Edge 浏览器扩展（Manifest V3，免 Python 免 F12 抓包）
│   ├── manifest.json                                  # 扩展清单（仅声明 4 个复旦必要域名权限）
│   ├── background.js                                  # 后台 Service Worker（悬浮窗管理与自动捕获鉴权头）
│   ├── content/                                       # 评教/选课页面静默捕获桥接脚本
│   ├── core/                                          # 纯 JS AES-ECB、CSV、IndexedDB 缓存与核心工具
│   └── sidepanel/                                     # 可自由拖动的极简悬浮工具窗 UI
├── config/
│   └── xk_auth.example.json                           # 选课系统鉴权配置模板（切勿提交真实凭据）
├── data/
│   └── public/
│       └── fudan_2026_2027_2_open_courses_public.csv  # 2026-2027-2 全校公开课表（已脱敏，3646 个教学班）
├── scripts/
│   ├── build_extension.py                             # 生成扩展图标并打包 dist/fudan-course-advisor-extension.zip
│   ├── download_fudan_ce.py                           # 评教平台 AES-ECB 接口并发抓取
│   ├── download_fudan_xk.py                           # 选课系统开放课程与培养方案抓取
│   ├── export_2plusX_audit.js                         # 浏览器控制台一键导出 2+X 方案审核表
│   └── match_missing_courses.py                       # 全校任意专业通用：缺口解析 + 评教交叉匹配
├── tests/
│   └── test_extension_core.mjs                        # 扩展 AES-ECB 与匹配引擎一致性自动化测试
├── requirements.txt
├── LICENSE
├── .gitignore
└── README.md
```

---

## 方式一：浏览器扩展（推荐，免 Python、免 F12 抓包）

适合所有 Chrome / Edge 用户，**无需安装 Python 或打开开发者工具抓包**。采用可自由拖动的极简悬浮工具窗，采集的数据仅缓存在浏览器本地 IndexedDB 中，可一键导出全部 UTF-8 BOM CSV 文件交由 AI 工具分析，或配合下方 Python 匹配脚本使用。

### 1. 安装扩展（约 30 秒）

1. 从 [GitHub Releases](https://github.com/Alton-90/fudan-course-advisor/releases/latest) 下载 [**`fudan-course-advisor-extension.zip`**](https://github.com/Alton-90/fudan-course-advisor/releases/latest/download/fudan-course-advisor-extension.zip)，右键将其解压到同名文件夹 **`fudan-course-advisor-extension`**（也可直接克隆仓库，或运行 `python scripts/build_extension.py` 自行打包）。
2. 在 Edge 打开 `edge://extensions`（或在 Chrome 打开 `chrome://extensions`）。
3. 开启页面中的 **「开发人员模式」**。
4. 点击 **「加载解压缩的扩展」**，选择对应文件夹：
   - **下载压缩包解压的用户**：选中解压得到的 **`fudan-course-advisor-extension`** 文件夹（打开它第一层即可直接看到 `manifest.json`、`background.js` 等文件；切勿选中 `sidepanel`、`core` 等子目录，若解压工具多套了一层同名目录则选直接包含 `manifest.json` 的那一层）；
   - **克隆本仓库的用户**：选中仓库内的 **`fudan-course-advisor/extension`** 文件夹（不要选最外层的 `fudan-course-advisor`）。

### 2. 使用流程

点击浏览器工具栏的扩展图标打开可自由拖动的悬浮工具窗，按面板中的 4 步依次操作：

1. **评教数据**：点击「打开评教页」登录 `ce.fudan.edu.cn`，勾选学期点一次「查询」→ 待状态变为「参数就绪」后点击 **「一键拉取评教」**。
2. **开放课表与培养方案**：点击「打开选课页」进入本学期选课轮次 → 待状态变为「会话就绪」后点击 **「一键拉取课表与方案」**。
3. **2+X 方案审核表**：点击「打开 ehall」进入 `复旦 ehall → 培养方案完成情况 → 2+X方案审核` 并展开各折叠模块 → 点击 **「提取当前页审核表」**。
4. **导出原始采集数据 CSV**：点击 **「一键导出」**，浏览器将自动把已采集的 4 份 UTF-8 BOM 表格保存至本地「下载」目录：
   - `fudan_ce_cached.csv`（全校评教数据）
   - `fudan_xk_open_courses.csv`（本学期开放课表）
   - `fudan_xk_major_plan.csv`（个人培养方案）
   - `2plusX_audit.csv`（2+X 方案审核表）

导出后可直接将文件上传给任意 AI 工具辅助选课与排课协调，也可随时点击窗口右上角 **「清空缓存」** 删除全部本地缓存与凭据。

---

## 方式二：命令行脚本（进阶）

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
- 浏览器扩展严格遵循最小权限原则，仅声明 `ce.fudan.edu.cn`、`xk.fudan.edu.cn`、`fdjwgl.fudan.edu.cn`、`ehall.fudan.edu.cn` 四个必要域名，不向任何第三方服务器发送请求；所有采集数据均仅保存在本机浏览器 IndexedDB 中，可随时点击「清空缓存」彻底清除。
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

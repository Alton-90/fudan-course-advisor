/**
 * 浏览器扩展核心模块自动化测试：
 * 1. 验证纯 JS AES-128-ECB 加解密与 Node crypto 标准实现字节级 100% 一致；
 * 2. 验证 CSV 解析/序列化、2+X 审核解析与匹配引擎输出与 Python 原版一致；
 * 3. 验证 AI 选课排课 Markdown 数据包生成完整。
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { fileURLToPath } from "node:url";

import { CE_AES_KEY, decryptCePayload, encryptCePayload } from "../extension/core/aes_ecb.js";
import { parseCsvObjects, toCsvString } from "../extension/core/csv.js";
import { buildAiPromptBundle, parseAuditCsv, runCourseMatching } from "../extension/core/matcher.js";

// ========== 测试 1：AES-128-ECB 与 Node 标准库交叉验证 ==========
{
  const sampleObj = {
    SystemParams: { PageContext: { PageIndex: 1, PageSize: 1000 } },
    RequestParams: { Semesters: ["2025-2026-2", "2025-2026-1"], Keyword: "中文课程测试" },
  };
  const salt = "a1b2c3d4";

  // 用 Node 原生 OpenSSL crypto 加密作为标准基准
  const plain = JSON.stringify(sampleObj) + salt;
  const cipher = crypto.createCipheriv("aes-128-ecb", Buffer.from(CE_AES_KEY, "utf8"), null);
  const expectedB64 = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]).toString("base64");

  const jsEncrypted = encryptCePayload(sampleObj, salt);
  assert.equal(jsEncrypted, expectedB64, "纯 JS AES-ECB 加密结果与 OpenSSL 标准库不一致");

  const { obj: decObj, salt: decSalt } = decryptCePayload(expectedB64);
  assert.deepEqual(decObj, sampleObj, "纯 JS AES-ECB 解密 JSON 不一致");
  assert.equal(decSalt, salt, "纯 JS AES-ECB 解密盐值不一致");
  console.log("[PASS] 测试 1：AES-128-ECB 加解密与标准库字节级 100% 一致");
}

// ========== 测试 2：与 Python match_missing_courses.py 端到端一致性对比 ==========
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fca-test-"));
  const auditCsv = [
    '"序号","代码","名称","是否必修","学分","成绩","绩点","是否通过","修读状态"',
    '"一 2修读情况(所有子项均应满足要求)","60","50","","缺10分"',
    '"(一) 通识教育课程","20","14","","缺6分"',
    '"1 通识教育核心课程","12","6","","缺6分"',
    '"1.1 核心课程七大模块","12","6","","缺6分"',
    '"1.1.1 文史经典与文化传承","2","2","","已通过"',
    '"1","HIST110001","中国近代史纲要","否","2","A","4.0","是",""',
    '"1.1.2 科学探索与技术创新","2","0","","缺2分"',
    '"2","PHYS110002","宇宙探索","否","2","","","否","在读"',
    '"(二) 专业培养课程","40","36","","缺4分"',
    '"1 专业核心教育课程","10","8","","缺2分"',
    '"1.1 专业核心B组","10","8","","缺2分"',
    '"3","MANA130001","微观经济学","是","2","","","否",""',
    '"2 专业进阶模块","10","8","","缺2分"',
    '"2.1 专业选修A组","10","8","","缺2分"',
  ].join("\n");

  const planRows = [
    {
      模块路径: "通识教育课程 > 通识教育核心课程 > 核心课程七大模块 > 哲学智慧与批判性思维",
      课程代码: "PHIL110010",
      课程名称: "逻辑导论",
    },
    {
      模块路径: "通识教育课程 > 通识教育核心课程 > 核心课程七大模块 > 文史经典与文化传承",
      课程代码: "HIST110099",
      课程名称: "世界文明史",
    },
    {
      模块路径: "通识教育课程 > 通识教育核心课程 > 核心课程七大模块 > 社会研究与当代中国",
      课程代码: "SOCI110005",
      课程名称: "当代中国社会",
    },
    {
      模块路径: "专业培养课程 > 专业进阶模块 > 专业选修A组",
      课程代码: "MANA130088",
      课程名称: "量化投资分析",
    },
    {
      模块路径: "专业培养课程 > 专业进阶模块 > 专业选修A组",
      课程代码: "STAT130001",
      课程名称: "高等数理统计",
    },
  ];

  const openRows = [
    {
      教学班代码: "PHIL110010.01",
      课程代码: "PHIL110010",
      课程名称: "逻辑导论",
      学分: "2",
      授课教师: "张教授",
      是否当前可选: "是",
      是否当前已选: "否",
      上课时间地点: "周二 3-4节 光华楼",
      人数上限: "60",
      考核方式: "论文",
      选课备注: "",
    },
    {
      教学班代码: "HIST110099.01",
      课程代码: "HIST110099",
      课程名称: "世界文明史",
      学分: "2",
      授课教师: "李教授",
      是否当前可选: "是",
      是否当前已选: "否",
      上课时间地点: "周三 5-6节",
      人数上限: "80",
      考核方式: "考试",
      选课备注: "",
    },
    {
      教学班代码: "SOCI110005.01",
      课程代码: "SOCI110005",
      课程名称: "当代中国社会",
      学分: "2",
      授课教师: "王教授",
      是否当前可选: "是",
      是否当前已选: "否",
      上课时间地点: "周四 1-2节",
      人数上限: "60",
      考核方式: "论文",
      选课备注: "",
    },
    {
      教学班代码: "MANA130001.01",
      课程代码: "MANA130001",
      课程名称: "微观经济学",
      学分: "2",
      授课教师: "赵教授",
      是否当前可选: "是",
      是否当前已选: "否",
      上课时间地点: "周一 3-4节 史带楼",
      人数上限: "50",
      考核方式: "闭卷",
      选课备注: "",
    },
    {
      教学班代码: "MANA130088.01",
      课程代码: "MANA130088",
      课程名称: "量化投资分析",
      学分: "2",
      授课教师: "陈教授",
      是否当前可选: "是",
      是否当前已选: "否",
      上课时间地点: "周五 6-7节 李达三楼",
      人数上限: "40",
      考核方式: "项目",
      选课备注: "",
    },
    {
      教学班代码: "STAT130001.01",
      课程代码: "STAT130001",
      课程名称: "高等数理统计",
      学分: "3",
      授课教师: "周教授",
      是否当前可选: "是",
      是否当前已选: "否",
      上课时间地点: "周三 1-3节",
      人数上限: "40",
      考核方式: "考试",
      选课备注: "",
    },
  ];

  const ceRows = [
    {
      学期: "2025-2026-2",
      课程代码: "PHIL110010",
      课程名称: "逻辑导论",
      教师姓名: "张教授",
      平均分: "94.5",
      评价人数: "0",
      实评人次: "40",
      有效份数: "40",
    },
    {
      学期: "2025-2026-1",
      课程代码: "PHIL110010",
      课程名称: "逻辑导论",
      教师姓名: "张教授",
      平均分: "92.5",
      评价人数: "0",
      实评人次: "20",
      有效份数: "20",
    },
    {
      学期: "2025-2026-2",
      课程代码: "OLD_MANA01",
      课程名称: "微观经济学",
      教师姓名: "赵教授",
      平均分: "91.0",
      评价人数: "30",
      实评人次: "0",
      有效份数: "0",
    },
    {
      学期: "2025-2026-2",
      课程代码: "MANA130088",
      课程名称: "量化投资分析",
      教师姓名: "陈教授",
      平均分: "88.0",
      评价人数: "25",
      实评人次: "25",
      有效份数: "25",
    },
  ];

  // 运行 JS 版本
  const jsRes = runCourseMatching({
    auditCsvText: auditCsv,
    planRows,
    openRows,
    ceRows,
    minScore: 90,
    excludePrefixes: ["STAT"],
    avoidGeModules: ["社会研究"],
    includeUnselectable: false,
  });

  // 写入临时 CSV 并运行 Python 原版做严格对比
  const auditPath = path.join(tmpDir, "audit.csv");
  const planPath = path.join(tmpDir, "plan.csv");
  const openPath = path.join(tmpDir, "open.csv");
  const cePath = path.join(tmpDir, "ce.csv");
  const outDir = path.join(tmpDir, "out");
  fs.writeFileSync(auditPath, "\uFEFF" + auditCsv, "utf8");
  fs.writeFileSync(planPath, toCsvString(planRows), "utf8");
  fs.writeFileSync(openPath, toCsvString(openRows), "utf8");
  fs.writeFileSync(cePath, toCsvString(ceRows), "utf8");

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  execFileSync("python", [
    path.join(repoRoot, "scripts", "match_missing_courses.py"),
    "--audit", auditPath,
    "--plan", planPath,
    "--open-courses", openPath,
    "--ce-data", cePath,
    "--min-score", "90",
    "--exclude-prefixes", "STAT",
    "--avoid-ge-modules", "社会研究",
    "--out-dir", outDir,
  ]);

  const pyHigh = parseCsvObjects(fs.readFileSync(path.join(outDir, "missing_courses_ge_90.csv"), "utf8"));
  const pyAll = parseCsvObjects(fs.readFileSync(path.join(outDir, "missing_courses_all_selectable.csv"), "utf8"));

  // 统一把数字字段转字符串（浮点数统一保留 2 位小数以消除 Python 91.0 与 JS 91 的格式差异）
  const normRows = (rows) =>
    rows.map((r) => {
      const o = {};
      for (const [k, v] of Object.entries(r)) {
        if ((k === "加权均分" || k === "简单均分") && v !== "" && v !== null && v !== undefined) {
          o[k] = Number(v).toFixed(2);
        } else {
          o[k] = String(v ?? "");
        }
      }
      return o;
    });

  assert.deepEqual(normRows(jsRes.matchedHigh), normRows(pyHigh), "JS 与 Python 高分匹配结果不一致");
  assert.deepEqual(normRows(jsRes.matchedAll), normRows(pyAll), "JS 与 Python 全量匹配结果不一致");

  // 验证 AI Prompt Bundle 生成
  const md = buildAiPromptBundle(jsRes, [], { minScore: 90 });
  assert.ok(md.includes("逻辑导论") && md.includes("微观经济学"), "AI 数据包缺少高分课程");
  assert.ok(!md.includes("世界文明史"), "已修通识子模块不应出现");
  assert.ok(!md.includes("当代中国社会"), "回避通识模块不应出现");
  assert.ok(!md.includes("高等数理统计"), "排除前缀课程不应出现");

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log("[PASS] 测试 2：JS 匹配引擎与 Python 原版输出 100% 逐字段一致");
  console.log("[PASS] 测试 3：AI 选课排课 Markdown 数据包生成校验通过");
}

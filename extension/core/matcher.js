/**
 * 复旦大学 2+X 培养方案缺口分析、评教加权匹配与 AI 排课数据包生成引擎。
 * 与 scripts/match_missing_courses.py、download_fudan_ce.py、download_fudan_xk.py 保持一致的数据口径。
 */

import { parseCsvMatrix } from "./csv.js";

// 评教原始 JSON 字段到中文列名的映射（与 download_fudan_ce.py 一致）
export const CE_PRIMARY_COLUMNS = [
  ["Semester", "学期"],
  ["QuestionnaireName", "问卷名称"],
  ["QuestionnaireId", "问卷ID"],
  ["CourseCode", "课程代码"],
  ["CourseName", "课程名称"],
  ["ClassNumber", "教学班代码"],
  ["TeacherName", "教师姓名"],
  ["TeacherCode", "教师工号"],
  ["CourseDepartmentName", "课程所属学院"],
  ["TeacherDepartmentName", "教师所属学院"],
  ["EvaluationType", "评价类型"],
  ["CourseCreditStr", "学分"],
  ["SelectedPersonNum", "选课人数"],
  ["AnsweredPersonNum", "评价人数"],
  ["ShouldAnswerCount", "应评人次"],
  ["AnsweredCount", "实评人次"],
  ["ValidAnswerCount", "有效份数"],
  ["ParticipationRateStr", "参评率"],
  ["AvgScore", "平均分"],
  ["AvgScoreStr", "平均分(文本)"],
  ["MedianScore", "中位数"],
  ["StandardDeviationStr", "标准差"],
  ["TaskName", "任务名称"],
];

/**
 * 将评教接口原始 Items 数组转换为标准中文表格行（兼容 matcher 与 CSV 导出）。
 */
export function ceItemsToRows(items) {
  return (items || []).map((item) => {
    const row = {};
    for (const [key, label] of CE_PRIMARY_COLUMNS) {
      row[label] = item?.[key] ?? "";
    }
    return row;
  });
}

/**
 * 展平选课系统个人培养方案树结构（等价于 download_fudan_xk.py::flatten_major_plan）。
 */
export function flattenMajorPlan(mpData) {
  const rows = [];
  function walk(mod, path) {
    const name = mod?.typeNameZh || mod?.programNameZh || "";
    const curPath = name ? [...path, name] : [...path];
    const pathStr = curPath.join(" > ");
    for (const pc of mod?.planCourses || []) {
      rows.push({
        模块路径: pathStr,
        课程ID: pc?.id ?? "",
        课程代码: pc?.code ?? "",
        课程名称: pc?.nameZh ?? "",
        英文名称: pc?.nameEn ?? "",
        是否必修: pc?.compulsory ? "是" : "否",
        建议修读学期: pc?.suggestTermsTextZh || pc?.planCourseSuggestTermsTextZh || "",
        本学期是否开课: pc?.open === 1 ? "是" : "否",
        备注: pc?.remark || "",
      });
    }
    for (const ch of mod?.children || []) {
      walk(ch, curPath);
    }
  }
  for (const m of mpData?.courseModules || []) {
    walk(m, []);
  }
  return rows;
}

/**
 * 将单个选课教学班 JSON 转换为结构化中文表格行（等价于 download_fudan_xk.py::extract_lesson_row）。
 */
export function extractLessonRow(lesson, selectableIds, selectedIds, planMap) {
  const course = lesson?.course || {};
  const courseCode = course.code || "";
  const teachers = lesson?.teachers || [];
  const teacherNames = teachers.map((t) => t?.nameZh || "").filter(Boolean).join("、");
  const teacherCodes = teachers.map((t) => (t?.code ? String(t.code) : "")).filter(Boolean).join(",");
  const timePlace = lesson?.dateTimePlace?.textZh || "";
  const lid = lesson?.id;
  const planModules = (planMap.get(courseCode) || []).join(" | ");

  return {
    教学班ID: lid ?? "",
    教学班代码: lesson?.code || "",
    课程代码: courseCode,
    课程名称: lesson?.nameZh || course.nameZh || "",
    学分: course.credits ?? "",
    授课教师: teacherNames,
    教师工号: teacherCodes,
    是否当前可选: selectableIds.has(lid) ? "是" : "否",
    是否当前已选: selectedIds.has(lid) ? "是" : "否",
    是否在培养方案中: planModules ? "是" : "否",
    培养方案所属模块: planModules,
    开课院系: lesson?.openDepartment?.nameZh || "",
    课程类别: lesson?.courseType?.nameZh || "",
    课程性质: lesson?.courseProperty?.nameZh || "",
    校区: lesson?.campus?.nameZh || "",
    上课时间地点: timePlace,
    人数上限: lesson?.limitCount ?? "",
    总学时: lesson?.totalPeriod ?? "",
    授课语言: lesson?.teachLang?.nameZh || "",
    全英语: lesson?.allEnglish ? "是" : "否",
    考核方式: lesson?.examMode?.nameZh || "",
    考试时间: lesson?.examDate || "",
    选课备注: lesson?.selectionRemark || "",
  };
}

/**
 * 标准化课程名/模块名，消除全角括号、星号与空白差异。
 */
export function normText(s) {
  return String(s || "")
    .trim()
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/\*/g, "")
    .replace(/[ \u3000]/g, "")
    .toLowerCase();
}

/**
 * 清洗审核表中的模块标题，去除编号前缀与括号说明。
 */
export function stripModuleTitle(raw) {
  let s = String(raw || "").trim();
  s = s.replace(/[（(][^()（）]*[）)]/g, "").trim();
  s = s.replace(/^(?:[一二三四五六七八九十]+[、\s]*|[（(][一二三四五六七八九十]+[）)]\s*|\d+(?:\.\d+)*\s+)/, "");
  return s.trim();
}

function parseFloatSafe(val, def = 0.0) {
  const n = Number.parseFloat(String(val ?? "").trim());
  return Number.isFinite(n) ? n : def;
}

function round2(num) {
  return Math.round(num * 100) / 100;
}

function formatGapNumber(num) {
  // 模拟 Python 的 {gap:g} 格式
  return Number(num.toPrecision(6)).toString();
}

const GE_SUBMODULE_NAMES = [
  "文史经典与文化传承",
  "哲学智慧与批判性思维",
  "文明对话与世界视野",
  "社会研究与当代中国",
  "科学探索与技术创新",
  "生态环境与生命关怀",
  "艺术创作与审美体验",
  "通识微课",
];

const IGNORE_TOP_TITLES = new Set([
  "2+X方案整体修读情况",
  "2修读情况",
  "X修读情况",
  "通识教育课程",
  "通识教育核心课程",
  "通识教育专项教育课程",
  "专业培养课程",
  "专业核心教育课程",
  "专业进阶模块",
]);

function detectLevel(rawTitle) {
  const s = String(rawTitle || "").trim();
  if (/^[一二三四五六七八九十]+[、\s]/.test(s)) return 1;
  if (/^[（(][一二三四五六七八九十]+[）)]/.test(s)) return 2;
  const m = s.match(/^(\d+(?:\.\d+)*)\s+/);
  if (m) return 2 + m[1].split(".").length;
  return 0;
}

/**
 * 通用解析 2plusX_audit.csv（与 match_missing_courses.py::parse_audit_csv 一致）。
 */
export function parseAuditCsv(csvText) {
  const matrix = parseCsvMatrix(csvText);
  const completedOrReadingCodes = new Set();
  const completedOrReadingNames = new Set();
  const missingMandatoryCourses = {};
  const moduleEntries = [];
  let currentModuleIdx = null;
  const fulfilledGeSubmodules = new Set();

  let inTable = false;
  for (const row of matrix) {
    if (!row || row.length === 0 || (row.length === 1 && row[0].trim() === "")) {
      continue;
    }
    if ((row[0] || "").trim() === "序号" && row.length >= 8 && (row[1] || "").trim() === "代码") {
      inTable = true;
      continue;
    }
    if (!inTable) continue;

    const firstCell = (row[0] || "").trim();
    if (/^\d+$/.test(firstCell) && row.length >= 9) {
      const code = (row[1] || "").trim();
      const name = (row[2] || "").trim();
      const compulsory = (row[3] || "").trim();
      const credits = parseFloatSafe(row[4], 0.0);
      const passed = (row[7] || "").trim();
      const reading = (row[8] || "").trim();

      if (passed === "是" || reading === "在读") {
        completedOrReadingCodes.add(code);
        completedOrReadingNames.add(normText(name));
        if (currentModuleIdx !== null) {
          const modTitle = moduleEntries[currentModuleIdx].cleanTitle;
          for (const geSub of GE_SUBMODULE_NAMES) {
            if (modTitle.includes(geSub)) {
              fulfilledGeSubmodules.add(geSub);
            }
          }
          if (reading === "在读") {
            moduleEntries[currentModuleIdx].readingCredits += credits;
          }
        }
      } else if (compulsory === "是" && passed === "否" && reading !== "在读") {
        const parentTitle =
          currentModuleIdx !== null ? moduleEntries[currentModuleIdx].cleanTitle : "必修课程";
        missingMandatoryCourses[code] = `${parentTitle}(必修未修)`;
      }
    } else {
      const rawTitle = firstCell;
      const reqCredits = row.length > 1 ? parseFloatSafe(row[1], 0.0) : 0.0;
      const doneCredits = row.length > 2 ? parseFloatSafe(row[2], 0.0) : 0.0;
      const statusStr = row.length > 4 ? (row[4] || "").trim() : "";
      const mGap = statusStr.match(/缺([\d.]+)分/);
      const gapCredits = mGap ? Number.parseFloat(mGap[1]) : Math.max(0.0, reqCredits - doneCredits);
      const cleanTitle = stripModuleTitle(rawTitle);
      moduleEntries.push({
        rawTitle,
        cleanTitle,
        reqCredits,
        doneCredits,
        gapCredits,
        readingCredits: 0.0,
        statusStr,
        level: 0,
        totalReading: 0.0,
        hasChild: false,
        parentTitle: "",
      });
      currentModuleIdx = moduleEntries.length - 1;
    }
  }

  for (const entry of moduleEntries) {
    entry.level = detectLevel(entry.rawTitle);
    entry.totalReading = entry.readingCredits;
  }

  const stack = [];
  for (let i = 0; i < moduleEntries.length; i++) {
    const entry = moduleEntries[i];
    const lvl = entry.level;
    if (lvl === 0) {
      stack.length = 0;
      continue;
    }
    while (stack.length > 0 && moduleEntries[stack[stack.length - 1]].level >= lvl) {
      stack.pop();
    }
    if (stack.length > 0) {
      const pIdx = stack[stack.length - 1];
      moduleEntries[pIdx].hasChild = true;
      entry.parentTitle = moduleEntries[pIdx].cleanTitle;
    }
    stack.push(i);
    if (entry.readingCredits > 0) {
      for (let k = 0; k < stack.length - 1; k++) {
        moduleEntries[stack[k]].totalReading += entry.readingCredits;
      }
    }
  }

  const missingModules = [];
  for (const entry of moduleEntries) {
    const title = entry.cleanTitle;
    if (!title || IGNORE_TOP_TITLES.has(title)) continue;
    const netGap = round2(entry.gapCredits - entry.totalReading);
    if (netGap > 0 && entry.statusStr.includes("缺")) {
      missingModules.push({
        title,
        parent: entry.parentTitle,
        netGap,
      });
    }
  }

  return {
    completedOrReadingCodes,
    completedOrReadingNames,
    missingMandatoryCourses,
    missingModules,
    fulfilledGeSubmodules,
  };
}

/**
 * 自动识别评教数据中最近 N 个非暑期正学期。
 */
export function detectRecentRegularSemesters(ceRows, count = 2) {
  const set = new Set();
  for (const r of ceRows || []) {
    const sem = String(r["学期"] || "").trim();
    if (sem && !sem.endsWith("-3")) {
      set.add(sem);
    }
  }
  return Array.from(set).sort().reverse().slice(0, count);
}

/**
 * 构建评教多级索引，兼容 实评人次 / 有效份数 / 评价人数。
 */
export function buildCeIndex(ceRows, targetSemesters) {
  const idxCodeTeacher = new Map();
  const idxNameTeacher = new Map();
  const idxCourseCode = new Map();
  const idxCourseName = new Map();

  function pushMap(map, key, rec) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(rec);
  }

  for (const r of ceRows || []) {
    const sem = String(r["学期"] || "").trim();
    if (targetSemesters && targetSemesters.size > 0 && !targetSemesters.has(sem)) {
      continue;
    }
    const code = String(r["课程代码"] || "").trim();
    const cname = normText(r["课程名称"] || "");
    const tname = String(r["教师姓名"] || "").trim();
    const avg = Number.parseFloat(String(r["平均分"] ?? ""));
    if (!Number.isFinite(avg)) continue;

    const ansC = Math.trunc(parseFloatSafe(r["实评人次"], 0));
    const ansV = Math.trunc(parseFloatSafe(r["有效份数"], 0));
    const ansP = Math.trunc(parseFloatSafe(r["评价人数"], 0));
    const ans = ansC > 0 ? ansC : ansV > 0 ? ansV : ansP;

    const rec = { sem, teacher: tname, avg, ans };
    pushMap(idxCodeTeacher, `${code}\0${tname}`, rec);
    pushMap(idxNameTeacher, `${cname}\0${tname}`, rec);
    pushMap(idxCourseCode, code, rec);
    pushMap(idxCourseName, cname, rec);
  }

  return {
    codeTeacher: idxCodeTeacher,
    nameTeacher: idxNameTeacher,
    courseCode: idxCourseCode,
    courseName: idxCourseName,
  };
}

export function calcStats(recs) {
  if (!recs || recs.length === 0) return null;
  let totalAns = 0;
  let weightedSum = 0;
  let simpleSum = 0;
  const semSet = new Set();

  for (const x of recs) {
    totalAns += x.ans;
    weightedSum += x.avg * x.ans;
    simpleSum += x.avg;
    semSet.add(x.sem);
  }

  const weightedAvg = totalAns > 0 ? weightedSum / totalAns : simpleSum / recs.length;
  const simpleAvg = simpleSum / recs.length;
  const sems = Array.from(semSet).sort().reverse();
  const sortedRecs = [...recs].sort((a, b) => (b.sem > a.sem ? 1 : b.sem < a.sem ? -1 : 0));
  const detail = sortedRecs
    .map((x) => `${x.sem}(${x.teacher}:${x.avg.toFixed(2)}分/${x.ans}人)`)
    .join("; ");

  return {
    weightedAvg: round2(weightedAvg),
    simpleAvg: round2(simpleAvg),
    totalAns,
    sems: sems.join(","),
    detail,
  };
}

/**
 * 执行完整的缺口核对与高分课程匹配。
 */
export function runCourseMatching({
  auditCsvText,
  planRows,
  openRows,
  ceRows,
  minScore = 90.0,
  semesters = [],
  excludePrefixes = [],
  avoidGeModules = [],
  includeUnselectable = false,
}) {
  const auditInfo = parseAuditCsv(auditCsvText);
  const completedCodes = new Set(auditInfo.completedOrReadingCodes);
  const completedNames = new Set(auditInfo.completedOrReadingNames);

  const avoidGe = new Set(avoidGeModules.map((x) => x.trim()).filter(Boolean));
  const exclPrefixes = excludePrefixes.map((x) => x.trim().toUpperCase()).filter(Boolean);

  const missingCodeToModules = new Map();
  function addMissingModule(code, label) {
    if (!missingCodeToModules.has(code)) missingCodeToModules.set(code, []);
    const arr = missingCodeToModules.get(code);
    if (!arr.includes(label)) arr.push(label);
  }

  for (const [code, desc] of Object.entries(auditInfo.missingMandatoryCourses)) {
    if (!completedCodes.has(code)) {
      addMissingModule(code, desc);
    }
  }

  const hasGeGap = auditInfo.missingModules.some((m) => m.title.includes("七大模块"));
  const mandatoryParentTitles = new Set(
    Object.values(auditInfo.missingMandatoryCourses).map((v) => v.split("(")[0])
  );
  const missingElectiveModules = auditInfo.missingModules.filter(
    (m) =>
      !m.title.includes("七大模块") &&
      !mandatoryParentTitles.has(m.title) &&
      m.title !== "大类基础课程"
  );

  for (const r of planRows || []) {
    const code = String(r["课程代码"] || "").trim();
    const name = String(r["课程名称"] || "").trim();
    const modPath = String(r["模块路径"] || "").trim();
    if (!code || completedCodes.has(code) || completedNames.has(normText(name))) {
      continue;
    }

    if (hasGeGap && modPath.includes("核心课程七大模块")) {
      const subName = modPath.split(">").pop().trim();
      if (auditInfo.fulfilledGeSubmodules.has(subName)) continue;
      let shouldAvoid = false;
      for (const av of avoidGe) {
        if (subName.includes(av)) {
          shouldAvoid = true;
          break;
        }
      }
      if (shouldAvoid) continue;
      addMissingModule(code, `通识七大模块-${subName}`);
      continue;
    }

    const pathParts = modPath.split(">").map((p) => stripModuleTitle(p));
    for (const m of missingElectiveModules) {
      const { title: mName, parent: mParent, netGap: gap } = m;
      let matched = false;
      let label = "";
      if (mName === "A组" || mName === "B组" || mName === "C组") {
        matched = Boolean(mParent) && pathParts.includes(mParent) && pathParts.includes(mName);
        label = `${mParent}-${mName}(缺${formatGapNumber(gap)}分)`;
      } else {
        matched = pathParts.includes(mName);
        label = `${mName}(缺${formatGapNumber(gap)}分)`;
      }
      if (matched) {
        addMissingModule(code, label);
      }
    }
  }

  const targetSemsList =
    semesters && semesters.length > 0
      ? semesters.map((s) => s.trim()).filter(Boolean)
      : detectRecentRegularSemesters(ceRows, 2);
  const targetSems = new Set(targetSemsList);
  const ceIdx = buildCeIndex(ceRows, targetSems);

  const matchedAll = [];
  const matchedHigh = [];

  for (const r of openRows || []) {
    const code = String(r["课程代码"] || "").trim();
    const cname = String(r["课程名称"] || "").trim();
    if (!missingCodeToModules.has(code)) continue;
    if (completedCodes.has(code) || completedNames.has(normText(cname))) continue;
    if (exclPrefixes.length > 0 && exclPrefixes.some((p) => code.toUpperCase().startsWith(p))) {
      continue;
    }

    const isSelectable = (r["是否当前可选"] ?? "是") === "是";
    const isSelected = (r["是否当前已选"] ?? "否") === "是";
    if (!includeUnselectable && !(isSelectable || isSelected)) {
      continue;
    }

    const teachers = String(r["授课教师"] || "")
      .split("、")
      .map((t) => t.trim())
      .filter(Boolean);

    const exactRecs = [];
    let matchType = "无目标学期评教";
    for (const t of teachers) {
      const recs = ceIdx.codeTeacher.get(`${code}\0${t}`) || [];
      if (recs.length > 0) {
        exactRecs.push(...recs);
        matchType = "同课号+同教师";
      } else {
        const recs2 = ceIdx.nameTeacher.get(`${normText(cname)}\0${t}`) || [];
        if (recs2.length > 0) {
          exactRecs.push(...recs2);
          matchType = "同课名+同教师";
        }
      }
    }

    let stats = calcStats(exactRecs);
    if (!stats) {
      const courseRecs =
        ceIdx.courseCode.get(code) || ceIdx.courseName.get(normText(cname)) || [];
      if (courseRecs.length > 0) {
        stats = calcStats(courseRecs);
        matchType = "同课其他教师(参考)";
      }
    }

    const outRow = {
      缺失模块: missingCodeToModules.get(code).join(" | "),
      状态: isSelected ? "已选" : isSelectable ? "可选" : "不可选",
      课程代码: code,
      教学班代码: r["教学班代码"] || "",
      课程名称: cname,
      学分: r["学分"] ?? "",
      授课教师: r["授课教师"] || "",
      匹配方式: matchType,
      加权均分: stats ? stats.weightedAvg : "",
      简单均分: stats ? stats.simpleAvg : "",
      总评价人数: stats ? stats.totalAns : 0,
      评教覆盖学期: stats ? stats.sems : "",
      评教明细: stats ? stats.detail : "",
      上课时间地点: r["上课时间地点"] || "",
      人数上限: r["人数上限"] ?? "",
      考核方式: r["考核方式"] || "",
      选课备注: r["选课备注"] || "",
    };

    matchedAll.push(outRow);
    if (stats && stats.weightedAvg >= minScore) {
      matchedHigh.push(outRow);
    }
  }

  matchedHigh.sort((a, b) => {
    if (a["缺失模块"] !== b["缺失模块"]) return a["缺失模块"] < b["缺失模块"] ? -1 : 1;
    const scoreDiff = (Number(b["加权均分"]) || 0) - (Number(a["加权均分"]) || 0);
    if (scoreDiff !== 0) return scoreDiff;
    return (Number(b["总评价人数"]) || 0) - (Number(a["总评价人数"]) || 0);
  });

  matchedAll.sort((a, b) => {
    if (a["缺失模块"] !== b["缺失模块"]) return a["缺失模块"] < b["缺失模块"] ? -1 : 1;
    const scoreA = a["加权均分"] === "" ? -1 : Number(a["加权均分"]);
    const scoreB = b["加权均分"] === "" ? -1 : Number(b["加权均分"]);
    return scoreB - scoreA;
  });

  return {
    summary: {
      completedCount: completedCodes.size,
      missingMandatoryCodes: Object.keys(auditInfo.missingMandatoryCourses),
      missingModules: auditInfo.missingModules,
      fulfilledGeSubmodules: Array.from(auditInfo.fulfilledGeSubmodules),
      targetSemesters: targetSemsList.sort().reverse(),
      totalMatched: matchedAll.length,
      highMatched: matchedHigh.length,
    },
    matchedHigh,
    matchedAll,
  };
}

/**
 * 生成可直接发送给 Claude / Gemini / ChatGPT 的结构化 AI 选课排课 Markdown 上下文包。
 */
export function buildAiPromptBundle(result, selectedLessons = [], options = {}) {
  const { minScore = 90 } = options;
  const { summary, matchedHigh } = result;

  const lines = [
    "# 复旦选课与时间冲突协调请求（由 Fudan Course Advisor 自动生成）",
    "",
    "请基于以下我的 **2+X 培养方案真实缺口**、**当前已选课程** 与 **本学期可选高分候选课程表**，帮我：",
    "1. 优先覆盖未修必修单课与学分缺口最大的模块；",
    "2. 严格检查「上课时间地点」避免时间冲突（注意单双周、节次与校区通勤时间）；",
    "3. 给出 2–3 套不同侧重点的选课组合方案（如：稳妥高分方案 / 轻松少早八方案），并说明每套方案覆盖的缺口学分与时间安排。",
    "",
    "## 一、我的培养方案缺口摘要",
    `- 已修/在读课程总数：${summary.completedCount} 门`,
    `- 评教统计学期：${summary.targetSemesters.join(", ") || "未指定"}`,
    `- 未修必修单课代码：${summary.missingMandatoryCodes.length ? summary.missingMandatoryCodes.join(", ") : "无"}`,
    `- 仍存在净缺口的模块（已扣除在读学分）：`,
  ];

  if (summary.missingModules.length === 0) {
    lines.push("  - 无（所有模块学分均已满足或在读覆盖）");
  } else {
    for (const m of summary.missingModules) {
      const prefix = m.parent ? `${m.parent} > ` : "";
      lines.push(`  - ${prefix}${m.title}：缺 ${formatGapNumber(m.netGap)} 学分`);
    }
  }

  lines.push("", "## 二、本轮已选课程（排课需避开以下时间）");
  if (!selectedLessons || selectedLessons.length === 0) {
    lines.push("- 暂无已选课程记录");
  } else {
    for (const item of selectedLessons) {
      const code = item?.course?.code || item?.code || "";
      const name = item?.nameZh || item?.course?.nameZh || "";
      const tp = (item?.dateTimePlace?.textZh || "").replace(/\s+/g, " ");
      lines.push(`- ${code} ${name}｜${tp || "时间待定"}`);
    }
  }

  lines.push(
    "",
    `## 三、本学期可选高分候选课程（加权均分 ≥ ${minScore}，共 ${matchedHigh.length} 个教学班）`,
    "",
    "| 缺失模块 | 状态 | 课号 | 课程名称 | 学分 | 教师 | 均分(人数) | 上课时间地点 | 考核/备注 |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |"
  );

  for (const r of matchedHigh) {
    const cleanCell = (v) => String(v ?? "").replace(/\|/g, "/").replace(/\r?\n/g, "；").trim();
    const scoreStr = r["加权均分"] !== "" ? `${r["加权均分"]}(${r["总评价人数"]}人)` : "-";
    const note = [r["考核方式"], r["选课备注"]].filter(Boolean).join(" / ");
    lines.push(
      `| ${cleanCell(r["缺失模块"])} | ${cleanCell(r["状态"])} | ${cleanCell(r["课程代码"])} | ${cleanCell(r["课程名称"])} | ${cleanCell(r["学分"])} | ${cleanCell(r["授课教师"])} | ${scoreStr} | ${cleanCell(r["上课时间地点"])} | ${cleanCell(note)} |`
    );
  }

  return lines.join("\n");
}

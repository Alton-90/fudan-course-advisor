/**
 * 复旦选课顾问 Side Panel 主控制器：
 * 串联 评教采集 / 选课系统采集 / 2+X 审核提取 与 本地原始 CSV 一键导出。
 */

import { decryptCePayload, encryptCePayload } from "../core/aes_ecb.js";
import { toCsvString } from "../core/csv.js";
import { clearAllDatasets, loadDataset, saveDataset } from "../core/db.js";
import {
  ceItemsToRows,
  extractLessonRow,
  flattenMajorPlan,
  parseAuditCsv,
} from "../core/matcher.js";

const CE_API_URL =
  "https://ce.fudan.edu.cn/stat/SchoolFinalEvaluationResult/GetEvaluationResultClassTeacherListAsync";
const XK_BASE_API = "https://xk.fudan.edu.cn/api/v1/student/course-select";

const $ = (id) => document.getElementById(id);

let capturedState = {};

// ================= 通用 UI 工具 =================

let toastTimer = null;
function showToast(msg, type = "info") {
  const el = $("toast");
  el.textContent = msg;
  el.className = `toast ${type}`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 4500);
}

function setBadge(id, text, kind) {
  const el = $(id);
  el.textContent = text;
  el.className = `chip chip-${kind}`;
}

/**
 * 自动调整独立悬浮窗高度以精准贴合内容，消除底部空白留白。
 */
async function fitWindowHeight() {
  try {
    const win = await chrome.windows.getCurrent();
    if (!win || win.type !== "popup" || !win.id) return;
    const chromeFrameHeight = Math.max(0, win.height - window.innerHeight);
    const contentHeight = document.querySelector(".app-shell")?.scrollHeight || document.body.scrollHeight;
    const targetHeight = Math.min(Math.max(contentHeight + chromeFrameHeight + 2, 360), 760);
    if (Math.abs(win.height - targetHeight) > 4) {
      await chrome.windows.update(win.id, { height: Math.round(targetHeight) });
    }
  } catch {
    // 忽略窗口尺寸调整异常
  }
}

/**
 * 在主浏览器普通窗口（非迷你悬浮窗）中打开目标网址，或复用已有标签页。
 */
async function openInNormalBrowser(url) {
  const normalWindows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  const targetWin = normalWindows.find((w) => w.focused) || normalWindows[0];
  if (targetWin?.id) {
    await chrome.tabs.create({ windowId: targetWin.id, url, active: true });
    await chrome.windows.update(targetWin.id, { focused: true }).catch(() => {});
  } else {
    await chrome.tabs.create({ url });
  }
}

function setProgress(prefix, pct, show = true) {
  const wrap = $(`progress-${prefix}-wrap`);
  const bar = $(`progress-${prefix}-bar`);
  if (!show) {
    wrap.classList.add("hidden");
    bar.style.width = "0%";
    return;
  }
  wrap.classList.remove("hidden");
  bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
}

function triggerDownload(content, filename, mime = "text/csv;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function runPool(tasks, concurrency = 4) {
  const results = new Array(tasks.length);
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < tasks.length) {
      const idx = nextIdx++;
      results[idx] = await tasks[idx]();
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/**
 * 在已打开的目标同源标签页中代发 fetch 请求，确保 Origin、Referer、Sec-Fetch-Site 与 Cookie
 * 与页面原生请求一致，避免扩展侧边栏直接请求触发校内后端 403 拦截。
 */
async function findSiteTab(urlPattern, siteName) {
  const tabs = await chrome.tabs.query({ url: urlPattern });
  const activeTab = tabs.find((t) => t.active) || tabs[0];
  if (!activeTab || !activeTab.id) {
    throw new Error(`请先打开并登录 ${siteName} 页面，保持标签页开启后再点击拉取。`);
  }
  return activeTab.id;
}

async function fetchJsonInTab(tabId, url, fetchOptions = {}) {
  const injected = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [url, fetchOptions],
    func: async (reqUrl, opts) => {
      try {
        const normHeaders = {};
        const seenLower = new Set();
        for (const [k, v] of Object.entries(opts.headers || {})) {
          const lk = k.toLowerCase();
          if (seenLower.has(lk)) continue;
          seenLower.add(lk);
          normHeaders[k] = v;
        }
        const fetchFn = window.__FCA_ORIG_FETCH__ || window.fetch;
        const resp = await fetchFn(reqUrl, {
          credentials: opts.credentials || "include",
          ...opts,
          headers: normHeaders,
        });
        const text = await resp.text();
        let data = null;
        try {
          data = JSON.parse(text);
        } catch {
          // 非 JSON 响应交由调用方处理
        }
        const respHeaders = {};
        for (const key of ["server", "www-authenticate", "content-type", "x-powered-by"]) {
          const val = resp.headers.get(key);
          if (val) respHeaders[key] = val;
        }
        return {
          ok: resp.ok,
          status: resp.status,
          data,
          text: text.slice(0, 300),
          pageUrl: window.location.href,
          sentHeaderKeys: Object.keys(normHeaders),
          respHeaders,
        };
      } catch (err) {
        return { ok: false, status: 0, error: String(err), pageUrl: window.location.href };
      }
    },
  });
  const res = injected?.[0]?.result;
  if (!res) {
    throw new Error("页面脚本执行失败，请刷新目标页面后重试。");
  }
  if (res.error) {
    throw new Error(res.error);
  }
  if (!res.ok) {
    const diag = [
      res.text ? `body=${res.text.slice(0, 120)}` : "empty-body",
      res.sentHeaderKeys ? `reqHeaders=[${res.sentHeaderKeys.join(",")}]` : "",
      res.respHeaders && Object.keys(res.respHeaders).length
        ? `respHeaders=${JSON.stringify(res.respHeaders)}`
        : "",
      res.pageUrl ? `page=${res.pageUrl}` : "",
    ]
      .filter(Boolean)
      .join(" | ");
    throw new Error(`HTTP ${res.status} (${diag})`);
  }
  if (res.data === null) {
    throw new Error(`返回非 JSON 内容：${res.text}`);
  }
  return res.data;
}

// ================= 状态刷新 =================

async function refreshCapturedState() {
  const res = await chrome.runtime.sendMessage({ type: "FCA_GET_CAPTURED_STATE" });
  capturedState = res?.state || {};
  renderCapturedHints();
}

function renderCapturedHints() {
  if (capturedState.ceRawPayload) {
    try {
      const { obj } = decryptCePayload(capturedState.ceRawPayload);
      const sems = obj?.RequestParams?.Semesters || [];
      $("status-ce").textContent = `已自动捕获查询参数，目标学期：${sems.length ? sems.join(", ") : "默认"}`;
      $("btn-fetch-ce").disabled = false;
      if ($("badge-ce").classList.contains("chip-idle")) {
        setBadge("badge-ce", "参数就绪", "ready");
      }
    } catch {
      $("status-ce").textContent = "已捕获负载但解密异常，请重新点击评教页「查询」。";
    }
  }

  const { xkStudentId, xkTurnId, xkAuthorization } = capturedState;
  if (xkStudentId && xkTurnId && xkAuthorization) {
    const tokenPreview = `${xkAuthorization.slice(0, 14)}…`;
    $("status-xk").textContent = `已识别会话：studentId=${xkStudentId}, turnId=${xkTurnId}, Token=${tokenPreview}`;
    $("btn-fetch-xk").disabled = false;
    if ($("badge-xk").classList.contains("chip-idle")) {
      setBadge("badge-xk", "会话就绪", "ready");
    }
  } else if (xkStudentId || xkTurnId || xkAuthorization) {
    $("status-xk").textContent = `部分就绪（studentId=${xkStudentId || "待获取"}, turnId=${xkTurnId || "待获取"}, Token=${xkAuthorization ? "已获取" : "待获取"}），请在选课页点一次查询或刷新。`;
  }
  fitWindowHeight();
}

async function restoreCachedDatasets() {
  const ce = await loadDataset("ceRows");
  if (ce?.value?.length) {
    setBadge("badge-ce", `已缓存 ${ce.value.length} 条`, "ok");
    $("status-ce").textContent = `本地已缓存 ${ce.value.length} 条评教记录（更新于 ${new Date(ce.meta.updatedAt).toLocaleString()}）`;
  }

  const open = await loadDataset("openRows");
  const plan = await loadDataset("planRows");
  if (open?.value?.length && plan?.value?.length) {
    setBadge("badge-xk", `已缓存 ${open.value.length} 班`, "ok");
    $("status-xk").textContent = `本地已缓存 ${open.value.length} 个教学班、${plan.value.length} 条培养方案课程（更新于 ${new Date(open.meta.updatedAt).toLocaleString()}）`;
  }

  const audit = await loadDataset("auditCsv");
  if (audit?.value) {
    const info = parseAuditCsv(audit.value);
    setBadge("badge-audit", "已提取", "ok");
    $("status-audit").textContent = `已修/在读 ${info.completedOrReadingCodes.size} 门 · 未修必修 ${Object.keys(info.missingMandatoryCourses).length} 门 · 缺口模块 ${info.missingModules.length} 个`;
  }
}

// ================= Step 1: 评教采集 =================

async function fetchCePage(tabId, baseObj, salt, pageIndex, pageSize, maxRetries = 4) {
  const reqObj = structuredClone(baseObj);
  reqObj.SystemParams.PageContext.PageIndex = pageIndex;
  reqObj.SystemParams.PageContext.PageSize = pageSize;
  const encBody = encryptCePayload(reqObj, salt);

  let lastErr = null;
  const targetUrl = capturedState.ceApiUrl || CE_API_URL;
  const mergedHeaders = {
    ...(capturedState.ceHeaders || {}),
    ...(capturedState.ceWebHeaders || {}),
    accept: "application/json",
    "content-type": "application/json; charset=utf-8",
  };
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      let data;
      try {
        data = await fetchJsonInTab(tabId, targetUrl, {
          method: "POST",
          credentials: "include",
          headers: mergedHeaders,
          body: encBody,
        });
      } catch (err1) {
        if (String(err1?.message || "").includes("HTTP 403")) {
          data = await fetchJsonInTab(tabId, targetUrl, {
            method: "POST",
            credentials: "omit",
            headers: {
              accept: "application/json",
              "content-type": "application/json; charset=utf-8",
            },
            body: encBody,
          });
        } else {
          throw err1;
        }
      }
      if (!data.Success) {
        throw new Error(data.Message || `Status=${data.Status}`);
      }
      const val = data.Value || {};
      return {
        pageIndex,
        totalCount: Number(val.TotalCount || 0),
        items: val.Items || [],
      };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, Math.min(1500 * attempt, 5000)));
    }
  }
  throw new Error(`第 ${pageIndex} 页请求失败: ${lastErr?.message || lastErr}`);
}

async function handleFetchCe() {
  if (!capturedState.ceRawPayload) {
    showToast("尚未捕获评教查询参数，请先在评教页点一次「查询」。", "err");
    return;
  }
  const btn = $("btn-fetch-ce");
  btn.disabled = true;
  setProgress("ce", 5, true);

  try {
    const tabId = await findSiteTab("https://ce.fudan.edu.cn/*", "ce.fudan.edu.cn（评教平台）");
    const { obj: baseObj, salt } = decryptCePayload(capturedState.ceRawPayload);
    const reqPageSize = 1000;
    $("status-ce").textContent = "正在探测第 1 页并获取总条数…";
    const first = await fetchCePage(tabId, baseObj, salt, 1, reqPageSize);
    const totalCount = first.totalCount;
    const actualPageSize = first.items.length;
    if (totalCount === 0 || actualPageSize === 0) {
      throw new Error("未查询到评教数据，请确认已在评教平台登录并勾选学期。");
    }

    const effectivePageSize =
      totalCount > actualPageSize ? Math.min(reqPageSize, actualPageSize) : reqPageSize;
    const totalPages = Math.ceil(totalCount / effectivePageSize);
    const pagesData = new Map([[1, first.items]]);
    let donePages = 1;
    setProgress("ce", Math.round((donePages / totalPages) * 100), true);
    $("status-ce").textContent = `共 ${totalCount} 条（${totalPages} 页），正在并发拉取…`;

    if (totalPages > 1) {
      const tasks = [];
      for (let p = 2; p <= totalPages; p++) {
        tasks.push(async () => {
          const res = await fetchCePage(tabId, baseObj, salt, p, effectivePageSize);
          pagesData.set(res.pageIndex, res.items);
          donePages++;
          setProgress("ce", Math.round((donePages / totalPages) * 100), true);
          $("status-ce").textContent = `拉取进度：${donePages}/${totalPages} 页…`;
        });
      }
      await runPool(tasks, 4);
    }

    const allItems = [];
    for (let p = 1; p <= totalPages; p++) {
      allItems.push(...(pagesData.get(p) || []));
    }
    const ceRows = ceItemsToRows(allItems);
    await saveDataset("ceRows", ceRows, { count: ceRows.length });

    setBadge("badge-ce", `已缓存 ${ceRows.length} 条`, "ok");
    $("status-ce").textContent = `拉取完成：共 ${ceRows.length} 条评教记录（预期 ${totalCount} 条），已缓存在本地。`;
    showToast(`评教数据拉取成功（${ceRows.length} 条）`, "ok");
  } catch (err) {
    $("status-ce").textContent = `拉取失败：${err.message}`;
    showToast(`评教拉取失败：${err.message}`, "err");
  } finally {
    btn.disabled = false;
    setTimeout(() => setProgress("ce", 0, false), 1200);
  }
}

// ================= Step 2: 选课系统采集 =================

async function xkFetchJson(tabId, url, options = {}) {
  return fetchJsonInTab(tabId, url, {
    ...options,
    headers: {
      Accept: "application/json, text/plain, */*",
      Authorization: capturedState.xkAuthorization,
      ...(options.headers || {}),
    },
  });
}

async function queryXkLessonsPage(tabId, studentId, turnId, pageNo, pageSize, canSelect) {
  const url = `${XK_BASE_API}/query-lesson/${studentId}/${turnId}`;
  const payload = {
    turnId,
    studentId,
    pageNo,
    pageSize,
    courseNameOrCode: "",
    lessonNameOrCode: "",
    teacherNameOrCode: "",
    week: "",
    grade: "",
    departmentId: "",
    majorId: "",
    adminclassId: "",
    campusId: "",
    openDepartmentId: "",
    courseTypeId: "",
    coursePropertyId: "",
    canSelect,
    _canSelect: canSelect === true ? "可选" : "",
    creditGte: null,
    creditLte: null,
    hasCount: null,
    ids: null,
    substitutedCourseId: null,
    courseSubstitutePoolId: null,
    sortField: "lesson",
    sortType: "ASC",
  };
  const json = await xkFetchJson(tabId, url, {
    method: "POST",
    headers: { "Content-Type": "application/json;charset=UTF-8" },
    body: JSON.stringify(payload),
  });
  const data = json?.data || {};
  const totalPages = Number(data?.pageInfo?.totalPages || 0);
  const lessons = data?.lessons || [];
  return { pageNo, totalPages, lessons };
}

async function fetchAllXkLessons(tabId, studentId, turnId, canSelect, onProgress) {
  const pageSize = 500;
  const first = await queryXkLessonsPage(tabId, studentId, turnId, 1, pageSize, canSelect);
  const totalPages = Math.max(first.totalPages, 1);
  const pages = new Map([[1, first.lessons]]);
  let done = 1;
  onProgress?.(done, totalPages);

  if (totalPages > 1) {
    const tasks = [];
    for (let p = 2; p <= totalPages; p++) {
      tasks.push(async () => {
        const res = await queryXkLessonsPage(tabId, studentId, turnId, p, pageSize, canSelect);
        pages.set(res.pageNo, res.lessons);
        done++;
        onProgress?.(done, totalPages);
      });
    }
    await runPool(tasks, 4);
  }
  const all = [];
  for (let p = 1; p <= totalPages; p++) {
    all.push(...(pages.get(p) || []));
  }
  return all;
}

async function handleFetchXk() {
  const { xkStudentId: studentId, xkTurnId: turnId, xkAuthorization } = capturedState;
  if (!studentId || !turnId || !xkAuthorization) {
    showToast("尚未捕获完整的选课会话信息，请打开选课轮次页面并刷新一次。", "err");
    return;
  }

  const btn = $("btn-fetch-xk");
  btn.disabled = true;
  setProgress("xk", 8, true);

  try {
    const tabId = await findSiteTab("https://xk.fudan.edu.cn/*", "xk.fudan.edu.cn（选课系统）");
    $("status-xk").textContent = "正在拉取个人培养方案与已选课程…";
    const [mpJson, selJson] = await Promise.all([
      xkFetchJson(tabId, `${XK_BASE_API}/major-plan/${turnId}/${studentId}`),
      xkFetchJson(tabId, `${XK_BASE_API}/selected-lessons/${turnId}/${studentId}`),
    ]);
    const planRows = flattenMajorPlan(mpJson?.data || {});
    const planMap = new Map();
    for (const r of planRows) {
      if (r["课程代码"]) {
        if (!planMap.has(r["课程代码"])) planMap.set(r["课程代码"], []);
        planMap.get(r["课程代码"]).push(r["模块路径"]);
      }
    }
    const selectedLessons = selJson?.data || [];
    const selectedIds = new Set(selectedLessons.map((x) => x.id).filter((x) => x !== undefined));
    setProgress("xk", 25, true);

    $("status-xk").textContent = "正在拉取全校本学期全部开放教学班…";
    const allLessons = await fetchAllXkLessons(tabId, studentId, turnId, null, (done, total) => {
      setProgress("xk", 25 + Math.round((done / total) * 40), true);
    });

    $("status-xk").textContent = "正在识别当前可选教学班…";
    const selectableLessons = await fetchAllXkLessons(tabId, studentId, turnId, true, (done, total) => {
      setProgress("xk", 65 + Math.round((done / total) * 30), true);
    });
    const selectableIds = new Set(selectableLessons.map((x) => x.id).filter((x) => x !== undefined));

    const openRows = allLessons.map((item) =>
      extractLessonRow(item, selectableIds, selectedIds, planMap)
    );

    await Promise.all([
      saveDataset("openRows", openRows, { count: openRows.length }),
      saveDataset("planRows", planRows, { count: planRows.length }),
      saveDataset("selectedLessons", selectedLessons, { count: selectedLessons.length }),
    ]);

    setProgress("xk", 100, true);
    setBadge("badge-xk", `已缓存 ${openRows.length} 班`, "ok");
    $("status-xk").textContent = `拉取完成：全校开放 ${openRows.length} 班（当前可选 ${selectableIds.size}，已选 ${selectedIds.size}），培养方案 ${planRows.length} 条。`;
    showToast(`课表与培养方案拉取成功（${openRows.length} 个班）`, "ok");
  } catch (err) {
    $("status-xk").textContent = `拉取失败：${err.message}`;
    showToast(`选课数据拉取失败：${err.message}`, "err");
  } finally {
    btn.disabled = false;
    setTimeout(() => setProgress("xk", 0, false), 1200);
  }
}

// ================= Step 3: 2+X 审核表提取 =================

function extractTablesFromDom() {
  const docs = [
    document,
    ...Array.from(document.querySelectorAll("iframe"))
      .map((f) => {
        try {
          return f.contentDocument;
        } catch {
          return null;
        }
      })
      .filter(Boolean),
  ];

  const rows = [];
  docs.forEach((d) => {
    d.querySelectorAll("table").forEach((t) => {
      t.querySelectorAll("tr").forEach((tr) => {
        const cells = Array.from(tr.querySelectorAll("th,td")).map(
          (td) => '"' + td.innerText.replace(/\s+/g, " ").trim().replace(/"/g, '""') + '"'
        );
        if (cells.length) rows.push(cells.join(","));
      });
      rows.push("");
    });
  });

  return {
    csvText: "\uFEFF" + rows.join("\n"),
    rowCount: rows.length,
    url: window.location.href,
  };
}

async function handleExtractAudit() {
  try {
    // 优先在主浏览器窗口查找活跃的复旦教务标签页，避免选中悬浮窗自身
    let targetTab = null;
    const activeNormalTabs = await chrome.tabs.query({ active: true, windowType: "normal" });
    targetTab = activeNormalTabs.find((t) => /fudan\.edu\.cn/.test(t.url || "")) || null;
    if (!targetTab) {
      const auditTabs = await chrome.tabs.query({
        url: ["https://fdjwgl.fudan.edu.cn/*", "https://ehall.fudan.edu.cn/*"],
      });
      targetTab = auditTabs.find((t) => /fdjwgl\.fudan\.edu\.cn/.test(t.url || "")) || auditTabs[0] || null;
    }
    if (!targetTab || !targetTab.id) {
      throw new Error("未检测到已打开的复旦教务「2+X 方案审核」页面，请先在浏览器中打开该页面。");
    }

    const injected = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      func: extractTablesFromDom,
    });
    const payload = injected?.[0]?.result;
    if (!payload || !payload.csvText || payload.rowCount < 5) {
      throw new Error("当前页面未检测到有效的 2+X 审核表格，请确认页面已加载完成并展开折叠模块。");
    }

    const info = parseAuditCsv(payload.csvText);
    if (info.completedOrReadingCodes.size === 0 && info.missingModules.length === 0) {
      throw new Error("已提取表格但未识别到「序号 / 代码」审核表头，请确认当前处于「2+X方案审核」页。");
    }

    await saveDataset("auditCsv", payload.csvText, { rowCount: payload.rowCount });
    setBadge("badge-audit", "已提取", "ok");
    $("status-audit").textContent = `提取成功：已修/在读 ${info.completedOrReadingCodes.size} 门 · 未修必修 ${Object.keys(info.missingMandatoryCourses).length} 门 · 缺口模块 ${info.missingModules.length} 个`;
    showToast("2+X 方案审核表提取成功！", "ok");
  } catch (err) {
    showToast(err.message, "err");
  }
}

// ================= Step 4: 一键导出原始数据 CSV =================

async function handleExportAllRaw() {
  const [ce, open, plan, audit] = await Promise.all([
    loadDataset("ceRows"),
    loadDataset("openRows"),
    loadDataset("planRows"),
    loadDataset("auditCsv"),
  ]);

  const files = [];
  if (ce?.value?.length) {
    files.push({ content: toCsvString(ce.value), name: "fudan_ce_cached.csv" });
  }
  if (open?.value?.length) {
    files.push({ content: toCsvString(open.value), name: "fudan_xk_open_courses.csv" });
  }
  if (plan?.value?.length) {
    files.push({ content: toCsvString(plan.value), name: "fudan_xk_major_plan.csv" });
  }
  if (audit?.value) {
    files.push({ content: audit.value, name: "2plusX_audit.csv" });
  }

  if (files.length === 0) {
    showToast("本地暂无已采集的数据，请先完成第 1–3 步。", "err");
    return;
  }

  // 分批间隔触发下载，避免浏览器拦截连续多个文件下载
  for (let i = 0; i < files.length; i++) {
    triggerDownload(files[i].content, files[i].name);
    if (i < files.length - 1) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  showToast(`已一键导出 ${files.length} 个 CSV 文件到浏览器「下载」文件夹。`, "ok");
}

// ================= 事件绑定 =================

function bindEvents() {
  $("btn-open-ce").addEventListener("click", () => {
    openInNormalBrowser("https://ce.fudan.edu.cn/");
  });
  $("btn-open-xk").addEventListener("click", () => {
    openInNormalBrowser("https://xk.fudan.edu.cn/course-selection/");
  });
  $("btn-open-ehall").addEventListener("click", () => {
    openInNormalBrowser("https://ehall.fudan.edu.cn/");
  });

  $("btn-fetch-ce").addEventListener("click", handleFetchCe);
  $("btn-fetch-xk").addEventListener("click", handleFetchXk);
  $("btn-extract-audit").addEventListener("click", handleExtractAudit);
  $("btn-raw-all").addEventListener("click", handleExportAllRaw);

  $("btn-clear-all").addEventListener("click", async () => {
    await clearAllDatasets();
    await chrome.storage.local.clear();
    capturedState = {};
    setBadge("badge-ce", "未采集", "idle");
    setBadge("badge-xk", "未采集", "idle");
    setBadge("badge-audit", "未采集", "idle");
    $("status-ce").textContent = "等待自动捕获查询参数…";
    $("status-xk").textContent = "等待自动识别选课会话…";
    $("status-audit").textContent = "尚未提取 2+X 审核表";
    $("btn-fetch-ce").disabled = true;
    $("btn-fetch-xk").disabled = true;
    showToast("已清空全部本地缓存与捕获凭据", "ok");
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "FCA_STATE_UPDATED" && msg.state) {
      capturedState = msg.state;
      renderCapturedHints();
    }
  });
}

async function init() {
  bindEvents();
  await restoreCachedDatasets();
  await refreshCapturedState();
  await fitWindowHeight();
  const shell = document.querySelector(".app-shell");
  if (shell && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => fitWindowHeight()).observe(shell);
  }
}

init();

/**
 * 扩展后台 Service Worker：
 * 1. 点击工具栏图标时打开或聚焦可自由拖动的独立悬浮工具窗（避免侧边栏固定挤占网页与留白）；
 * 2. 通过 webRequest 静默捕获 xk.fudan.edu.cn 与 ce.fudan.edu.cn 的请求头与上下文参数；
 * 3. 中转内容脚本捕获到的评教加密负载（raw_payload）与选课上下文。
 */

const CAPTURED_STATE_KEY = "fca_captured_state";
const PANEL_WINDOW_ID_KEY = "fca_panel_window_id";
const PANEL_URL = chrome.runtime.getURL("sidepanel/index.html");

// 点击扩展图标：若悬浮窗已存在则聚焦，否则创建紧凑可拖动悬浮窗
chrome.action.onClicked.addListener(async (tab) => {
  try {
    const stored = await chrome.storage.local.get(PANEL_WINDOW_ID_KEY);
    const existingId = stored[PANEL_WINDOW_ID_KEY];
    if (existingId) {
      try {
        await chrome.windows.update(existingId, { focused: true });
        return;
      } catch {
        // 窗口已关闭，继续新建
      }
    }

    const width = 376;
    const height = 500;
    let left;
    let top;
    if (tab?.windowId) {
      try {
        const parentWin = await chrome.windows.get(tab.windowId);
        if (typeof parentWin.left === "number" && typeof parentWin.width === "number") {
          left = Math.max(0, parentWin.left + parentWin.width - width - 24);
        }
        if (typeof parentWin.top === "number") {
          top = Math.max(0, parentWin.top + 72);
        }
      } catch {
        // 使用默认位置
      }
    }

    const createOpts = {
      url: PANEL_URL,
      type: "popup",
      width,
      height,
      focused: true,
    };
    if (typeof left === "number") createOpts.left = left;
    if (typeof top === "number") createOpts.top = top;

    const win = await chrome.windows.create(createOpts);
    if (win?.id) {
      await chrome.storage.local.set({ [PANEL_WINDOW_ID_KEY]: win.id });
    }
  } catch (err) {
    console.error("打开悬浮窗失败:", err);
  }
});

chrome.windows.onRemoved.addListener((windowId) => {
  chrome.storage.local.get(PANEL_WINDOW_ID_KEY).then((res) => {
    if (res[PANEL_WINDOW_ID_KEY] === windowId) {
      chrome.storage.local.remove(PANEL_WINDOW_ID_KEY).catch(() => {});
    }
  });
});

async function mergeCapturedState(patch) {
  const prevObj = await chrome.storage.local.get(CAPTURED_STATE_KEY);
  const prev = prevObj[CAPTURED_STATE_KEY] || {};
  const next = {
    ...prev,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  await chrome.storage.local.set({ [CAPTURED_STATE_KEY]: next });
  chrome.runtime.sendMessage({ type: "FCA_STATE_UPDATED", state: next }).catch(() => {});
  return next;
}

// 静默监听选课系统 API 请求头，自动提取 Authorization 及 studentId / turnId
chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    const headers = details.requestHeaders || [];
    const authHeader = headers.find((h) => h.name.toLowerCase() === "authorization");
    if (authHeader && authHeader.value) {
      const patch = { xkAuthorization: authHeader.value };
      const mQuery = details.url.match(/query-lesson\/(\d+)\/(\d+)/);
      const mPlan = details.url.match(/(?:major-plan|selected-lessons)\/(\d+)\/(\d+)/);
      if (mQuery) {
        patch.xkStudentId = Number(mQuery[1]);
        patch.xkTurnId = Number(mQuery[2]);
      } else if (mPlan) {
        patch.xkTurnId = Number(mPlan[1]);
        patch.xkStudentId = Number(mPlan[2]);
      } else {
        try {
          const u = new URL(details.url);
          const sid = u.searchParams.get("studentId");
          const tid = u.searchParams.get("turnId");
          if (sid && /^\d+$/.test(sid)) patch.xkStudentId = Number(sid);
          if (tid && /^\d+$/.test(tid)) patch.xkTurnId = Number(tid);
        } catch {
          // 忽略解析异常
        }
      }
      mergeCapturedState(patch).catch(() => {});
    }
  },
  { urls: ["https://xk.fudan.edu.cn/api/*"] },
  ["requestHeaders"]
);

// 监听评教接口请求头作为双保险
chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    const headers = {};
    const skip = new Set([
      "cookie",
      "origin",
      "referer",
      "host",
      "content-length",
      "user-agent",
      "accept-encoding",
      "accept-language",
      "connection",
    ]);
    for (const h of details.requestHeaders || []) {
      const lower = (h.name || "").toLowerCase();
      if (!skip.has(lower) && !lower.startsWith("sec-") && h.value) {
        headers[h.name] = h.value;
      }
    }
    if (Object.keys(headers).length > 0) {
      mergeCapturedState({ ceWebHeaders: headers }).catch(() => {});
    }
  },
  { urls: ["https://ce.fudan.edu.cn/stat/*"] },
  ["requestHeaders"]
);

// 接收内容脚本上报的捕获信息
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return;

  if (message.type === "FCA_CE_PAYLOAD_CAPTURED") {
    const patch = {
      ceRawPayload: message.rawPayload,
      ceCapturedAt: new Date().toISOString(),
    };
    if (message.headers && Object.keys(message.headers).length > 0) {
      patch.ceHeaders = message.headers;
    }
    if (message.apiUrl) {
      patch.ceApiUrl = message.apiUrl;
    }
    mergeCapturedState(patch)
      .then((state) => sendResponse({ ok: true, state }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === "FCA_XK_CONTEXT_CAPTURED") {
    const patch = {};
    if (message.studentId) patch.xkStudentId = Number(message.studentId);
    if (message.turnId) patch.xkTurnId = Number(message.turnId);
    if (message.authorization) patch.xkAuthorization = message.authorization;
    mergeCapturedState(patch)
      .then((state) => sendResponse({ ok: true, state }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === "FCA_GET_CAPTURED_STATE") {
    chrome.storage.local
      .get(CAPTURED_STATE_KEY)
      .then((res) => sendResponse({ ok: true, state: res[CAPTURED_STATE_KEY] || {} }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
});

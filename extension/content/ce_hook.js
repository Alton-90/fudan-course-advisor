/**
 * 注入 ce.fudan.edu.cn 主世界（MAIN world）的轻量监听脚本：
 * 当用户在评教页面点击「查询」或翻页时，自动捕获前端发出的加密请求体，
 * 避免用户手动打开 F12 复制 cURL 密文。
 */
(() => {
  if (window.__FCA_CE_HOOKED__) return;
  window.__FCA_CE_HOOKED__ = true;

  const TARGET_PATH = "GetEvaluationResultClassTeacherListAsync";
  const FORBIDDEN_HEADERS = new Set([
    "cookie",
    "origin",
    "referer",
    "host",
    "content-length",
    "user-agent",
    "accept-encoding",
    "connection",
  ]);

  function filterHeaders(rawHeaders) {
    const out = {};
    if (!rawHeaders) return out;
    for (const [k, v] of Object.entries(rawHeaders)) {
      const lower = k.toLowerCase();
      if (!FORBIDDEN_HEADERS.has(lower) && !lower.startsWith("sec-") && v) {
        out[k] = String(v);
      }
    }
    return out;
  }

  function notifyPayload(body, headers) {
    if (typeof body !== "string") return;
    const trimmed = body.trim();
    if (trimmed.length < 32) return;
    window.postMessage(
      {
        source: "FCA_CE_HOOK",
        type: "CE_PAYLOAD",
        rawPayload: trimmed,
        headers: filterHeaders(headers),
      },
      window.location.origin
    );
  }

  // 1. 监听 XMLHttpRequest（同时记录原始请求头）
  const origOpen = XMLHttpRequest.prototype.open;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__fcaUrl = typeof url === "string" ? url : String(url || "");
    this.__fcaHeaders = {};
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try {
      if (this.__fcaHeaders && name) {
        this.__fcaHeaders[String(name)] = String(value ?? "");
      }
    } catch {
      // 忽略异常
    }
    return origSetHeader.call(this, name, value);
  };
  XMLHttpRequest.prototype.send = function (body) {
    try {
      if (this.__fcaUrl && this.__fcaUrl.includes(TARGET_PATH) && typeof body === "string") {
        notifyPayload(body, this.__fcaHeaders);
      }
    } catch {
      // 忽略异常，不影响页面正常请求
    }
    return origSend.call(this, body);
  };

  // 2. 监听 fetch
  if (typeof window.fetch === "function") {
    const origFetch = window.fetch;
    window.fetch = function (input, init) {
      try {
        const url = typeof input === "string" ? input : input?.url || "";
        if (url.includes(TARGET_PATH) && init && typeof init.body === "string") {
          const hdrs = {};
          if (init.headers instanceof Headers) {
            init.headers.forEach((v, k) => {
              hdrs[k] = v;
            });
          } else if (init.headers && typeof init.headers === "object") {
            Object.assign(hdrs, init.headers);
          }
          notifyPayload(init.body, hdrs);
        }
      } catch {
        // 忽略异常
      }
      return origFetch.apply(this, arguments);
    };
  }
})();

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

  function notifyPayload(body, headers, url) {
    if (typeof body !== "string") return;
    const trimmed = body.trim();
    if (trimmed.length < 32) return;
    window.postMessage(
      {
        source: "FCA_CE_HOOK",
        type: "CE_PAYLOAD",
        rawPayload: trimmed,
        headers: filterHeaders(headers),
        apiUrl: url || "",
      },
      window.location.origin
    );
  }

  // 1. 监听 XMLHttpRequest（同时记录原始请求头与 URL）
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
        const fullUrl = new URL(this.__fcaUrl, window.location.href).href;
        notifyPayload(body, this.__fcaHeaders, fullUrl);
      }
    } catch {
      // 忽略异常，不影响页面正常请求
    }
    return origSend.call(this, body);
  };

  // 2. 监听 fetch（保留原始引用供扩展自身请求调用，避免循环捕获）
  if (typeof window.fetch === "function") {
    const origFetch = window.fetch;
    window.__FCA_ORIG_FETCH__ = origFetch;
    window.fetch = function (input, init) {
      try {
        if (!init?.__fcaInternal) {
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
            const fullUrl = new URL(url, window.location.href).href;
            notifyPayload(init.body, hdrs, fullUrl);
          }
        }
      } catch {
        // 忽略异常
      }
      return origFetch.apply(this, arguments);
    };
  }
})();

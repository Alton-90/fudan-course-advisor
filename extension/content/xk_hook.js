/**
 * 注入 xk.fudan.edu.cn 主世界（MAIN world）的轻量监听脚本：
 * 自动从页面 URL 中提取 studentId 与 turnId，并在发请求时作为双保险捕获 Authorization。
 */
(() => {
  if (window.__FCA_XK_HOOKED__) return;
  window.__FCA_XK_HOOKED__ = true;

  function emitContext(payload) {
    window.postMessage(
      {
        source: "FCA_XK_HOOK",
        type: "XK_CONTEXT",
        ...payload,
      },
      window.location.origin
    );
  }

  function parseUrlIds() {
    const href = window.location.href || "";
    const m = href.match(/course-select\/(\d+)\/turn\/(\d+)/);
    if (m) {
      emitContext({ studentId: Number(m[1]), turnId: Number(m[2]) });
    }
  }

  parseUrlIds();
  window.addEventListener("hashchange", parseUrlIds);
  window.addEventListener("popstate", parseUrlIds);

  // 监听 XHR setRequestHeader 捕获 Authorization
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try {
      if (typeof name === "string" && name.toLowerCase() === "authorization" && value) {
        emitContext({ authorization: String(value) });
      }
    } catch {
      // 忽略异常
    }
    return origSetHeader.call(this, name, value);
  };

  // 监听 fetch 请求头捕获 Authorization
  if (typeof window.fetch === "function") {
    const origFetch = window.fetch;
    window.fetch = function (_input, init) {
      try {
        const headers = init?.headers;
        if (headers) {
          let auth = "";
          if (headers instanceof Headers) {
            auth = headers.get("authorization") || "";
          } else if (typeof headers === "object") {
            for (const [k, v] of Object.entries(headers)) {
              if (k.toLowerCase() === "authorization" && v) {
                auth = String(v);
                break;
              }
            }
          }
          if (auth) emitContext({ authorization: auth });
        }
      } catch {
        // 忽略异常
      }
      return origFetch.apply(this, arguments);
    };
  }
})();

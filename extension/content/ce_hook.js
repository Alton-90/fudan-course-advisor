/**
 * 注入 ce.fudan.edu.cn 主世界（MAIN world）的轻量监听脚本：
 * 当用户在评教页面点击「查询」或翻页时，自动捕获前端发出的加密请求体，
 * 避免用户手动打开 F12 复制 cURL 密文。
 */
(() => {
  if (window.__FCA_CE_HOOKED__) return;
  window.__FCA_CE_HOOKED__ = true;

  const TARGET_PATH = "GetEvaluationResultClassTeacherListAsync";

  function notifyPayload(body) {
    if (typeof body !== "string") return;
    const trimmed = body.trim();
    if (trimmed.length < 32) return;
    window.postMessage(
      {
        source: "FCA_CE_HOOK",
        type: "CE_PAYLOAD",
        rawPayload: trimmed,
      },
      window.location.origin
    );
  }

  // 1. 监听 XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__fcaUrl = typeof url === "string" ? url : String(url || "");
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    try {
      if (this.__fcaUrl && this.__fcaUrl.includes(TARGET_PATH) && typeof body === "string") {
        notifyPayload(body);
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
          notifyPayload(init.body);
        }
      } catch {
        // 忽略异常
      }
      return origFetch.apply(this, arguments);
    };
  }
})();

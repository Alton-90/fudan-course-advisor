/**
 * ce.fudan.edu.cn 隔离世界桥接脚本：
 * 接收 ce_hook.js 捕获到的加密请求负载并转发给扩展后台保存。
 */
(() => {
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "FCA_CE_HOOK" || data.type !== "CE_PAYLOAD") return;
    chrome.runtime
      .sendMessage({
        type: "FCA_CE_PAYLOAD_CAPTURED",
        rawPayload: data.rawPayload,
        headers: data.headers || {},
        apiUrl: data.apiUrl || "",
      })
      .catch(() => {});
  });
})();

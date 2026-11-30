/**
 * xk.fudan.edu.cn 隔离世界桥接脚本：
 * 转发 URL 中的 studentId/turnId 及 Authorization 到扩展后台。
 */
(() => {
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "FCA_XK_HOOK" || data.type !== "XK_CONTEXT") return;
    chrome.runtime
      .sendMessage({
        type: "FCA_XK_CONTEXT_CAPTURED",
        studentId: data.studentId,
        turnId: data.turnId,
        authorization: data.authorization,
      })
      .catch(() => {});
  });
})();

/**
 * Report 零依赖第三方系统嵌入集成 SDK（iframe + postMessage 双向通信）
 * 用法：
 *   const inst = ReportEmbed.mount("#container", {
 *     baseUrl: "http://127.0.0.1:18085",
 *     targetType: "dashboard", // report | dashboard | document | portal
 *     targetId: 1,
 *     token: "",
 *     params: { region: "华东" },
 *     hideToolbar: true,
 *     mobile: false,
 *     onDrill: (payload) => {},
 *     onWriteback: (payload) => {},
 *   });
 *   inst.setParams({ region: "华北" });
 *   inst.refresh();
 *   inst.destroy();
 */

export function mountReportEmbed(container, opts = {}) {
  const host = typeof container === "string" ? document.querySelector(container) : container;
  if (!host) throw new Error("ReportEmbed: 未找到挂载容器");

  const base = String(opts.baseUrl || window.location.origin).replace(/\/$/, "");
  const qs = new URLSearchParams();
  qs.set("embed", "1");
  qs.set("embedType", opts.targetType || "report");
  if (opts.targetId != null) qs.set("embedId", String(opts.targetId));
  if (opts.hideToolbar) qs.set("hideToolbar", "1");
  if (opts.mobile) qs.set("mobile", "1");
  if (opts.token) qs.set("token", String(opts.token));
  Object.entries(opts.params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v) !== "") qs.set(`p_${k}`, String(v));
  });

  const iframe = document.createElement("iframe");
  iframe.src = `${base}/?${qs.toString()}`;
  iframe.style.width = opts.width || "100%";
  iframe.style.height = opts.height || "100%";
  iframe.style.border = "0";
  iframe.style.display = "block";
  iframe.allow = "fullscreen";
  host.innerHTML = "";
  host.appendChild(iframe);

  const onMessage = (e) => {
    const data = e.data;
    if (!data || typeof data !== "object" || !String(data.type || "").startsWith("report:")) return;
    if (data.type === "report:ready") opts.onReady?.(data.payload || {});
    else if (data.type === "report:drill") opts.onDrill?.(data.payload || {});
    else if (data.type === "report:writeback") opts.onWriteback?.(data.payload || {});
  };
  window.addEventListener("message", onMessage);

  const post = (type, payload = {}) => {
    try {
      iframe.contentWindow?.postMessage({ type, payload }, "*");
    } catch { /* ignore */ }
  };

  return {
    iframe,
    setParams: (params) => post("report:setParams", params || {}),
    refresh: () => post("report:refresh", {}),
    destroy: () => {
      window.removeEventListener("message", onMessage);
      iframe.remove();
    },
  };
}

if (typeof window !== "undefined") {
  window.ReportEmbed = { mount: mountReportEmbed };
}

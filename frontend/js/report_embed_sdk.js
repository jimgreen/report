/**
 * Report 零依赖企业中台嵌入集成 SDK 2.0（iframe + postMessage 双向事件总线）
 * 支持：一次性短期免登 Ticket、主题/三语同步、严格 Origin 校验、参数联动、远程导出触发与高度自适应。
 *
 * 用法：
 *   const inst = ReportEmbed.mount("#container", {
 *     baseUrl: "http://127.0.0.1:18085",
 *     targetType: "dashboard", // report | dashboard | document | portal
 *     targetId: 1,
 *     ticket: "tkt_xxx",       // 推荐：服务端签发的短期免登票据（优先于 token）
 *     theme: "precision-dark", // 可选：minimalist-light | precision-dark | industrial-ocean
 *     lang: "zh-CN",           // 可选：zh-CN | en-US | ru-RU
 *     params: { region: "华东" },
 *     hideToolbar: true,
 *     mobile: false,
 *     allowedOrigin: "http://127.0.0.1:18085",
 *     onReady: (payload) => {},
 *     onDrill: (payload) => {},
 *     onWriteback: (payload) => {},
 *     onResize: ({ height }) => {},
 *     onError: (payload) => {},
 *   });
 *   inst.setParams({ region: "华北" });
 *   inst.setTheme("industrial-ocean");
 *   inst.setLang("en-US");
 *   inst.exportFile("xlsx");
 *   inst.refresh();
 *   inst.destroy();
 */

(function (globalScope) {
  "use strict";

  function mountReportEmbed(container, opts) {
    opts = opts || {};
    const host = typeof container === "string" ? document.querySelector(container) : container;
    if (!host) throw new Error("ReportEmbed: 未找到挂载容器");

    const rawBase = String(opts.baseUrl || (typeof window !== "undefined" ? window.location.origin : "")).trim();
    let parsedBase;
    try {
      parsedBase = new URL(rawBase, typeof window !== "undefined" ? window.location.origin : "http://localhost");
    } catch {
      throw new Error("ReportEmbed: 非法的 baseUrl");
    }
    if (parsedBase.protocol !== "http:" && parsedBase.protocol !== "https:") {
      throw new Error("ReportEmbed: baseUrl 仅允许 http:// 或 https:// 协议");
    }
    const base = parsedBase.href.replace(/\/$/, "");
    const targetOrigin = parsedBase.origin;
    const allowedOrigin = opts.allowedOrigin || targetOrigin;

    const qs = new URLSearchParams();
    qs.set("embed", "1");
    qs.set("embedType", opts.targetType || "report");
    if (opts.targetId != null) qs.set("embedId", String(opts.targetId));
    if (opts.hideToolbar) qs.set("hideToolbar", "1");
    if (opts.mobile) qs.set("mobile", "1");
    if (opts.theme) qs.set("theme", String(opts.theme));
    if (opts.lang) qs.set("lang", String(opts.lang));
    if (opts.ticket) qs.set("ticket", String(opts.ticket));
    else if (opts.token) qs.set("token", String(opts.token));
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
      if (allowedOrigin && allowedOrigin !== "*" && e.origin !== allowedOrigin) return;
      if (iframe.contentWindow && e.source !== iframe.contentWindow) return;
      const data = e.data;
      if (!data || typeof data !== "object" || !String(data.type || "").startsWith("report:")) return;
      if (data.type === "report:ready") opts.onReady?.(data.payload || {});
      else if (data.type === "report:drill") opts.onDrill?.(data.payload || {});
      else if (data.type === "report:writeback") opts.onWriteback?.(data.payload || {});
      else if (data.type === "report:resize") {
        if (opts.autoHeight && data.payload?.height) {
          iframe.style.height = `${Math.max(240, Number(data.payload.height))}px`;
        }
        opts.onResize?.(data.payload || {});
      } else if (data.type === "report:error") opts.onError?.(data.payload || {});
    };
    window.addEventListener("message", onMessage);

    const post = (type, payload) => {
      try {
        iframe.contentWindow?.postMessage({ type, payload: payload || {} }, targetOrigin);
      } catch { /* ignore */ }
    };

    return {
      iframe,
      setParams: (params) => post("report:setParams", params || {}),
      setTheme: (theme) => post("report:setTheme", { theme }),
      setLang: (lang) => post("report:setLang", { lang }),
      exportFile: (format) => post("report:export", { format: format || "xlsx" }),
      refresh: () => post("report:refresh", {}),
      destroy: () => {
        window.removeEventListener("message", onMessage);
        iframe.remove();
      },
    };
  }

  const api = { mount: mountReportEmbed, mountReportEmbed };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (globalScope) {
    globalScope.ReportEmbed = api;
  }
})(typeof window !== "undefined" ? window : globalThis);

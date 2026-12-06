/**
 * v22.6 专业 AI 控制台窗口（参考秦岭 MCP 移动控制台交互范式）
 * - 五向缩放 + 拖拽定位 + 最大化/还原 + 尺寸持久化
 * - 100% 跟随主画面 themes.css 全部 14 套 Design Tokens
 * - 左侧历史指令栏（嵌入 / 悬浮抽屉 / 显隐 / 外缘拖拽调宽 / 滑动指示器 / 搜索筛选 / 右键菜单 / 定点删除与清空）
 * - 顶部单行三态分页：日志 / 独立结果直览页 / 宽窗分屏（含上下篇翻阅、复制、打印、新窗口）
 * - 等候指令队列托盘：运行中自动排队、↳ 插入当前（实时 Steer）、上下移/拖拽排序、撤回编辑、删除、协作式中止
 * - 独立 client_id 强隔离，支撑后端 >=50 人并发使用零冲突
 */

import { api, openQuickFormModal, showToast, safeCopyText } from "./api.js";
import { renderBiWidget } from "./charts.js";

const LS_CLIENT_ID = "report_ai_client_id_v1";
const LS_SESSION_ID = "report_ai_harness_sid";
const LS_WIN_W = "report_ai_win_w";
const LS_WIN_H = "report_ai_win_h";
const LS_SB_OPEN = "report_ai_sb_open";
const LS_SB_MODE = "report_ai_sb_mode";
const LS_SB_W = "report_ai_sb_w";
const LS_SPLIT_W = "report_ai_split_w";
const LS_FOOT_H = "report_ai_foot_h";

function _genId(prefix) {
  const rnd = Math.random().toString(16).slice(2, 10);
  return `${prefix}_${Date.now().toString(36).slice(-4)}${rnd.slice(0, 4)}`;
}

function _esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function _fmtClock(ts) {
  const d = new Date(ts || Date.now());
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function _fmtShortTime(raw) {
  if (!raw) return "";
  if (typeof raw === "number") {
    const d = new Date(raw);
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  return String(raw).slice(5, 16);
}

function _stripBrief(raw) {
  return String(raw || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`~|-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 轻量 Markdown 富文本渲染（支持标题/表格/引用/列表/代码块一键复制） */
function _renderMd(raw) {
  const src = String(raw || "").replace(/\r\n?/g, "\n");
  if (!src.trim()) return "";
  const codeBlocks = [];
  const text = src.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, _lang, body) => {
    const idx = codeBlocks.length;
    codeBlocks.push(
      `<div class="ai-md-pre-wrap"><button type="button" class="ai-code-copy">复制</button><pre><code>${_esc(body.replace(/\n$/, ""))}</code></pre></div>`,
    );
    return `\n\u0000B${idx}\u0000\n`;
  });

  const inline = (line) => {
    const codes = [];
    let s = _esc(line).replace(/`([^`\n]+)`/g, (_m, c) => {
      codes.push(`<code>${c}</code>`);
      return `\u0000C${codes.length - 1}\u0000`;
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    return s.replace(/\u0000C(\d+)\u0000/g, (_m, i) => codes[Number(i)] || "");
  };

  const lines = text.split("\n");
  const out = [];
  const isSep = (l) => /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(l);
  const splitRow = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => inline(c.trim()));

  let i = 0;
  while (i < lines.length) {
    const ln = lines[i];
    const tr = ln.trim();
    if (!tr) { i += 1; continue; }
    const bm = tr.match(/^\u0000B(\d+)\u0000$/);
    if (bm) { out.push(codeBlocks[Number(bm[1])] || ""); i += 1; continue; }
    const hm = tr.match(/^(#{1,3})\s+(.+)$/);
    if (hm) { out.push(`<h${hm[1].length}>${inline(hm[2])}</h${hm[1].length}>`); i += 1; continue; }
    if (tr.includes("|") && i + 1 < lines.length && isSep(lines[i + 1])) {
      const ths = splitRow(lines[i]);
      i += 2;
      const trs = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        trs.push(splitRow(lines[i]));
        i += 1;
      }
      out.push(
        `<div class="ai-md-table-wrap"><table><thead><tr>${ths.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${trs
          .map((r) => `<tr>${ths.map((_h, ci) => `<td>${r[ci] || ""}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
      continue;
    }
    if (/^\s*[-*•]\s+/.test(ln)) {
      const lis = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        lis.push(`<li>${inline(lines[i].replace(/^\s*[-*•]\s+/, ""))}</li>`);
        i += 1;
      }
      out.push(`<ul>${lis.join("")}</ul>`);
      continue;
    }
    const ps = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\u0000B\d+\u0000$/.test(lines[i].trim()) &&
      !/^(#{1,3})\s+/.test(lines[i].trim()) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isSep(lines[i + 1]))
    ) {
      ps.push(inline(lines[i]));
      i += 1;
    }
    out.push(`<p>${ps.join("<br/>")}</p>`);
  }
  return out.join("");
}

/** 初始化专业 AI 控制台窗口 */
export function initAiConsole(deps) {
  const {
    state,
    openAiGenerateModal,
    collectContext,
    refreshContextBadge,
    toggleWindow,
    loadAllMeta,
    switchView,
    syncGlobalActiveScene,
    renderWorkspace,
    sheetDesigner,
    screenDesigner,
    docDesigner,
    webDesigner,
  } = deps;

  const win = document.getElementById("aiFloatWin");
  const fab = document.getElementById("aiCopilotFab");
  const feed = document.getElementById("aiFloatFeed");
  const input = document.getElementById("aiFloatInput");
  if (!win || !fab || !feed || !input) return;

  // 独立多用户 Client ID（每浏览器独立，支持复制与右键换新 ID 防冲突）
  let clientId = localStorage.getItem(LS_CLIENT_ID) || _genId("u");
  try { localStorage.setItem(LS_CLIENT_ID, clientId); } catch {}
  let harnessSessionId = localStorage.getItem(LS_SESSION_ID) || _genId("s");
  try { localStorage.setItem(LS_SESSION_ID, harnessSessionId); } catch {}

  const cidBadge = document.getElementById("aiFloatClientBadge");
  const syncCidBadge = () => {
    if (cidBadge) {
      cidBadge.textContent = clientId;
      cidBadge.title = `当前独立用户 ID：${clientId}（左键复制 / 右键换新 ID 隔离历史）`;
    }
  };
  syncCidBadge();
  cidBadge?.addEventListener("click", () => {
    safeCopyText(clientId).then(() => showToast(`已复制用户 ID：${clientId}`, "ok")).catch(() => {});
  });
  cidBadge?.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    clientId = _genId("u");
    harnessSessionId = _genId("s");
    try {
      localStorage.setItem(LS_CLIENT_ID, clientId);
      localStorage.setItem(LS_SESSION_ID, harnessSessionId);
    } catch {}
    historyItems = [];
    copilotHistory = [];
    activeResultReqId = "";
    syncCidBadge();
    renderHistorySidebar(true);
    renderResultPane(null);
    feed.innerHTML = "";
    showToast(`已切换为新独立身份：${clientId}`, "ok");
  });

  // 浮球贴边折叠
  const fabWrap = document.getElementById("aiFabWrap");
  const dockBtn = document.getElementById("btnAiFabDock");
  const applyDockState = (docked) => {
    if (!fabWrap) return;
    fabWrap.classList.toggle("is-docked", !!docked);
    if (dockBtn) {
      dockBtn.textContent = docked ? "‹" : "›";
      dockBtn.title = docked ? "展开 AI 浮球" : "折叠贴边";
    }
    try { localStorage.setItem("report_ai_fab_docked", docked ? "1" : "0"); } catch {}
  };
  applyDockState(localStorage.getItem("report_ai_fab_docked") === "1");
  dockBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    applyDockState(!fabWrap?.classList.contains("is-docked"));
  });
  fab.addEventListener("click", () => {
    if (fabWrap?.classList.contains("is-docked")) applyDockState(false);
    toggleWindow();
    syncServerHistory();
  });

  document.getElementById("btnAiFloatClose")?.addEventListener("click", () => toggleWindow(false));
  document.getElementById("btnAiFloatCfg")?.addEventListener("click", () => openAiGenerateModal("cfg"));
  document.getElementById("aiFloatModelBadge")?.addEventListener("click", () => openAiGenerateModal("cfg"));

  const maxBtn = document.getElementById("btnAiFloatMax");
  const toggleMaximize = () => {
    const isMax = win.classList.toggle("is-maximized");
    if (maxBtn) maxBtn.textContent = isMax ? "⤡" : "⤢";
    updateSplitBtnState();
    requestAnimationFrame(() => syncSidebarIndicator(true));
  };
  maxBtn?.addEventListener("click", toggleMaximize);

  // 状态数据
  let copilotHistory = [];
  let historyItems = []; // [{ req_id, prompt, steers, reply, reasoning, status, model, mode, tool_trace, actions, data, elapsed_ms, created_at }]
  let queuedCommands = []; // [{ id, text, shot, createdAt }]
  let queueCollapsed = false;
  let activeTask = null; // { reqId, abortCtrl, cardEl, stepCard, steersBox, statusEl, ackEl, replyEl, reasonBox, reasonTxt, steers: [] }
  let activeTab = "log"; // "log" | "result" | "split"
  let activeResultReqId = "";
  let ctxTargetItem = null;

  // 模型与并发状态徽标
  const refreshHarnessModelBadge = async () => {
    const b = document.getElementById("aiFloatModelBadge");
    if (!b) return;
    try {
      const st = await api.aiHarnessStatus();
      if (st?.live_llm) {
        b.textContent = `${st.model} · ${st.harness_tool_count}工具`;
        b.classList.add("is-live");
      } else {
        b.textContent = `离线 Harness · 点此配 DeepSeek`;
        b.classList.remove("is-live");
      }
      b.title = `模型：${st?.model || "offline"} | 并发池：${st?.active_tasks ?? 0}/${st?.max_concurrency ?? 96} | 点击配置`;
    } catch {}
  };
  refreshHarnessModelBadge();
  window.__refreshHarnessModelBadge = refreshHarnessModelBadge;

  // 新对话
  document.getElementById("btnAiFloatClear")?.addEventListener("click", () => {
    const oldSid = harnessSessionId;
    copilotHistory = [];
    harnessSessionId = _genId("s");
    try { localStorage.setItem(LS_SESSION_ID, harnessSessionId); } catch {}
    feed.innerHTML = "";
    api.aiHarnessClearSession(oldSid, clientId).catch(() => {});
    showToast("已开启新对话上下文", "ok");
  });

  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      toggleWindow();
    }
  });

  // ==================== 窗口拖动 + 五向缩放 + 尺寸持久化 ====================
  const savedW = Number(localStorage.getItem(LS_WIN_W) || 0);
  const savedH = Number(localStorage.getItem(LS_WIN_H) || 0);
  if (savedW >= 380 && savedW <= 1600) win.style.width = `${Math.min(savedW, window.innerWidth - 20)}px`;
  if (savedH >= 380 && savedH <= 1100) win.style.height = `${Math.min(savedH, window.innerHeight - 64)}px`;

  const dragHandle = document.getElementById("aiFloatDragHandle");
  dragHandle?.addEventListener("dblclick", (e) => {
    if (e.target.closest("button")) return;
    toggleMaximize();
  });
  dragHandle?.addEventListener("mousedown", (ev) => {
    if (ev.target.closest("button") || win.classList.contains("is-maximized")) return;
    const rect = win.getBoundingClientRect();
    const ox = ev.clientX - rect.left;
    const oy = ev.clientY - rect.top;
    const onMove = (m) => {
      const nx = Math.max(8, Math.min(window.innerWidth - rect.width - 8, m.clientX - ox));
      const ny = Math.max(8, Math.min(window.innerHeight - rect.height - 8, m.clientY - oy));
      win.style.left = `${nx}px`;
      win.style.top = `${ny}px`;
      win.style.right = "auto";
      win.style.bottom = "auto";
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  win.querySelectorAll("[data-ai-resize]").forEach((hEl) => {
    hEl.addEventListener("pointerdown", (ev) => {
      if (win.classList.contains("is-maximized")) return;
      ev.preventDefault();
      ev.stopPropagation();
      const dir = hEl.dataset.aiResize;
      const rect = win.getBoundingClientRect();
      const startX = ev.clientX;
      const startY = ev.clientY;
      win.style.left = `${rect.left}px`;
      win.style.top = `${rect.top}px`;
      win.style.right = "auto";
      win.style.bottom = "auto";
      win.style.width = `${rect.width}px`;
      win.style.height = `${rect.height}px`;
      try { hEl.setPointerCapture(ev.pointerId); } catch {}
      const onMove = (m) => {
        const dx = m.clientX - startX;
        const dy = m.clientY - startY;
        let nextL = rect.left;
        let nextT = rect.top;
        let nextW = rect.width;
        let nextH = rect.height;
        if (dir.includes("w")) {
          nextW = Math.max(380, Math.min(window.innerWidth - 16, rect.width - dx));
          nextL = Math.max(8, rect.right - nextW);
        } else if (dir.includes("e")) {
          nextW = Math.max(380, Math.min(window.innerWidth - rect.left - 8, rect.width + dx));
        }
        if (dir.includes("n")) {
          nextH = Math.max(380, Math.min(window.innerHeight - 16, rect.height - dy));
          nextT = Math.max(8, rect.bottom - nextH);
        } else if (dir.includes("s")) {
          nextH = Math.max(380, Math.min(window.innerHeight - rect.top - 8, rect.height + dy));
        }
        win.style.left = `${Math.round(nextL)}px`;
        win.style.top = `${Math.round(nextT)}px`;
        win.style.width = `${Math.round(nextW)}px`;
        win.style.height = `${Math.round(nextH)}px`;
        updateSplitBtnState();
      };
      const onUp = () => {
        const r = win.getBoundingClientRect();
        try {
          localStorage.setItem(LS_WIN_W, String(Math.round(r.width)));
          localStorage.setItem(LS_WIN_H, String(Math.round(r.height)));
        } catch {}
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  });

  // ==================== 左侧历史指令栏（嵌入 / 悬浮 / 显隐 / 拖拽调宽 / 筛选 / 右键菜单） ====================
  const bodyShell = document.getElementById("aiBodyShell");
  const btnToggleSb = document.getElementById("btnAiToggleSidebar");
  const btnSbMode = document.getElementById("btnAiSbMode");
  const sbListEl = document.getElementById("aiSbList");
  const sbCountEl = document.getElementById("aiSbCount");
  const sbSearchEl = document.getElementById("aiSbSearch");
  const sbResetEl = document.getElementById("btnAiSbReset");
  const sbTimeEl = document.getElementById("aiSbTimeFilter");
  const sbStatusEl = document.getElementById("aiSbStatusFilter");
  const sbResizer = document.getElementById("aiSbResizer");
  const sbCtxMenu = document.getElementById("aiSbCtxMenu");

  let sbOpen = localStorage.getItem(LS_SB_OPEN) === "1" || (localStorage.getItem(LS_SB_OPEN) === null && window.innerWidth >= 1100);
  let sbMode = localStorage.getItem(LS_SB_MODE) === "floating" ? "floating" : "docked";
  let sbWidth = Number(localStorage.getItem(LS_SB_W) || 226);
  if (!Number.isFinite(sbWidth) || sbWidth < 176 || sbWidth > 360) sbWidth = 226;

  const isSbFloatingEffective = () => sbMode === "floating" || win.getBoundingClientRect().width < 620;

  const applySbLayout = () => {
    if (!bodyShell) return;
    win.style.setProperty("--ai-sb-w", `${sbWidth}px`);
    bodyShell.classList.toggle("sb-hidden", !sbOpen);
    bodyShell.classList.toggle("sb-floating", isSbFloatingEffective());
    btnToggleSb?.classList.toggle("is-active", sbOpen);
    btnToggleSb?.setAttribute("aria-expanded", String(sbOpen));
    btnSbMode?.classList.toggle("is-active", sbMode === "docked");
    if (btnSbMode) btnSbMode.title = sbMode === "docked" ? "切换为悬浮抽屉" : "切换为嵌入侧栏";
    if (sbOpen) requestAnimationFrame(() => syncSidebarIndicator(true));
  };
  applySbLayout();

  btnToggleSb?.addEventListener("click", () => {
    sbOpen = !sbOpen;
    try { localStorage.setItem(LS_SB_OPEN, sbOpen ? "1" : "0"); } catch {}
    applySbLayout();
  });
  document.getElementById("btnAiSbClose")?.addEventListener("click", () => {
    sbOpen = false;
    try { localStorage.setItem(LS_SB_OPEN, "0"); } catch {}
    applySbLayout();
  });
  document.getElementById("aiSbBackdrop")?.addEventListener("click", () => {
    sbOpen = false;
    applySbLayout();
  });
  btnSbMode?.addEventListener("click", () => {
    sbMode = sbMode === "docked" ? "floating" : "docked";
    try { localStorage.setItem(LS_SB_MODE, sbMode); } catch {}
    applySbLayout();
  });

  sbResizer?.addEventListener("dblclick", () => {
    sbWidth = 226;
    try { localStorage.setItem(LS_SB_W, "226"); } catch {}
    applySbLayout();
  });
  sbResizer?.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    const startX = ev.clientX;
    const startW = sbWidth;
    sbResizer.classList.add("is-dragging");
    try { sbResizer.setPointerCapture(ev.pointerId); } catch {}
    const onMove = (m) => {
      sbWidth = Math.max(176, Math.min(360, Math.round(startW + (m.clientX - startX))));
      win.style.setProperty("--ai-sb-w", `${sbWidth}px`);
    };
    const onUp = () => {
      sbResizer.classList.remove("is-dragging");
      try { localStorage.setItem(LS_SB_W, String(sbWidth)); } catch {}
      syncSidebarIndicator(true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });

  const syncSidebarIndicator = (instant = false) => {
    const ind = document.getElementById("aiSbIndicator");
    if (!sbListEl || !ind) return;
    const act = sbListEl.querySelector(".ai-sb-item.is-selected");
    if (!act) {
      ind.style.opacity = "0";
      ind.classList.remove("is-ready");
      return;
    }
    const lr = sbListEl.getBoundingClientRect();
    const ir = act.getBoundingClientRect();
    const y = ir.top - lr.top + sbListEl.scrollTop + 5;
    const h = Math.max(14, ir.height - 10);
    if (instant) ind.style.transition = "none";
    ind.style.transform = `translate3d(0, ${Math.round(y)}px, 0)`;
    ind.style.height = `${Math.round(h)}px`;
    ind.style.opacity = "1";
    ind.classList.add("is-ready");
    if (instant) { ind.getBoundingClientRect(); ind.style.transition = ""; }
  };
  sbListEl?.addEventListener("scroll", () => syncSidebarIndicator(true), { passive: true });

  const getFilteredHistory = () => {
    const kw = (sbSearchEl?.value || "").trim().toLowerCase();
    const statusF = sbStatusEl?.value || "all";
    const timeF = sbTimeEl?.value || "all";
    const now = Date.now();
    let minTs = 0;
    if (timeF === "today") {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      minTs = d.getTime();
    } else if (timeF === "24h") minTs = now - 24 * 3600 * 1000;
    else if (timeF === "7d") minTs = now - 7 * 24 * 3600 * 1000;

    return historyItems.filter((it) => {
      if (statusF !== "all" && (it.status || "done") !== statusF) return false;
      if (minTs > 0) {
        const ts = typeof it.tsMs === "number" ? it.tsMs : Date.parse(String(it.created_at || "").replace(" ", "T") + "Z");
        if (Number.isFinite(ts) && ts < minTs) return false;
      }
      if (!kw) return true;
      const hay = `${it.prompt || ""} ${(it.steers || []).join(" ")} ${it.reply || ""}`.toLowerCase();
      return hay.includes(kw);
    });
  };

  const renderHistorySidebar = (instant = false) => {
    if (!sbListEl) return;
    const items = getFilteredHistory();
    const total = historyItems.length;
    if (sbCountEl) sbCountEl.textContent = items.length === total ? String(total) : `${items.length}/${total}`;
    if (sbResetEl) {
      sbResetEl.hidden = !((sbSearchEl?.value || "").trim() || (sbTimeEl?.value || "all") !== "all" || (sbStatusEl?.value || "all") !== "all");
    }

    let ind = document.getElementById("aiSbIndicator");
    sbListEl.innerHTML = "";
    if (!ind) {
      ind = document.createElement("div");
      ind.id = "aiSbIndicator";
      ind.className = "ai-sb-indicator";
    }
    sbListEl.appendChild(ind);

    if (!items.length) {
      const emp = document.createElement("div");
      emp.className = "ai-sb-empty";
      emp.textContent = "暂无历史指令";
      sbListEl.appendChild(emp);
      syncSidebarIndicator(true);
      updateResNavButtons();
      return;
    }

    const frag = document.createDocumentFragment();
    items.forEach((it) => {
      const isWorking = it.status === "working";
      const isSel = it.req_id === activeResultReqId;
      const card = document.createElement("div");
      card.className = `ai-sb-item ${isSel ? "is-selected" : ""}`;
      card.dataset.reqId = it.req_id;
      const stCls = isWorking ? "is-work" : (it.status === "error" || it.status === "cancelled" ? "is-err" : "is-done");
      const stTxt = isWorking ? "执行中" : (it.status === "cancelled" ? "已中止" : (it.status === "error" ? "失败" : "完成"));
      const steersHtml = Array.isArray(it.steers) && it.steers.length
        ? `<div class="ai-sb-steers">${it.steers.map((s) => `<div class="ai-sb-steer-line" title="${_esc(s)}">↳ ${_esc(s)}</div>`).join("")}</div>`
        : "";
      card.innerHTML = `
        <div class="ai-sb-item-head">
          <div class="ai-sb-item-q" title="${_esc(it.prompt)}">${_esc(it.prompt || "—")}</div>
          ${isWorking ? "" : `<button type="button" class="ai-sb-item-del" title="删除该条历史">✕</button>`}
        </div>
        ${steersHtml}
        <div class="ai-sb-item-ans">${_esc(_stripBrief(it.reply) || (isWorking ? "处理中…" : "—"))}</div>
        <div class="ai-sb-item-meta mono">
          <span>${_esc(_fmtShortTime(it.tsMs || it.created_at))}</span>
          <span class="ai-sb-badge ${stCls}">${stTxt}</span>
        </div>`;

      card.querySelector(".ai-sb-item-del")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        confirmDeleteHistory([it]);
      });
      card.addEventListener("click", () => {
        openHistoryResult(it, activeTab !== "split");
        if (isSbFloatingEffective()) { sbOpen = false; applySbLayout(); }
      });
      card.addEventListener("contextmenu", (ev) => openSbContextMenu(ev, it));
      frag.appendChild(card);
    });
    sbListEl.appendChild(frag);
    updateResNavButtons();
    requestAnimationFrame(() => syncSidebarIndicator(instant));
  };

  const closeSbCtx = () => {
    if (sbCtxMenu) sbCtxMenu.hidden = true;
    ctxTargetItem = null;
  };
  const openSbContextMenu = (ev, item) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!sbCtxMenu) return;
    ctxTargetItem = item;
    const reuseBtn = document.getElementById("aiCtxReuse");
    const delOneBtn = document.getElementById("aiCtxDelOne");
    const delFilBtn = document.getElementById("aiCtxDelFiltered");
    if (reuseBtn) reuseBtn.hidden = !(item && item.prompt);
    if (delOneBtn) delOneBtn.hidden = !(item && item.status !== "working");
    const filtered = getFilteredHistory().filter((x) => x.status !== "working");
    const isSub = filtered.length > 0 && filtered.length < historyItems.length;
    if (delFilBtn) {
      delFilBtn.hidden = !isSub;
      if (isSub) delFilBtn.textContent = `✕ 删除当前筛选 (${filtered.length} 条)`;
    }
    sbCtxMenu.hidden = false;
    const mw = sbCtxMenu.offsetWidth || 158;
    const mh = sbCtxMenu.offsetHeight || 110;
    sbCtxMenu.style.left = `${Math.max(8, Math.min(ev.clientX, window.innerWidth - mw - 8))}px`;
    sbCtxMenu.style.top = `${Math.max(8, Math.min(ev.clientY, window.innerHeight - mh - 8))}px`;
  };
  document.getElementById("aiHistSidebar")?.addEventListener("contextmenu", (ev) => openSbContextMenu(ev, null));
  document.addEventListener("click", closeSbCtx);

  document.getElementById("aiCtxReuse")?.addEventListener("click", () => {
    const it = ctxTargetItem;
    closeSbCtx();
    if (it?.prompt) {
      input.value = it.prompt;
      input.focus();
    }
  });
  document.getElementById("aiCtxDelOne")?.addEventListener("click", () => {
    const it = ctxTargetItem;
    closeSbCtx();
    if (it) confirmDeleteHistory([it]);
  });
  document.getElementById("aiCtxDelFiltered")?.addEventListener("click", () => {
    closeSbCtx();
    const list = getFilteredHistory().filter((x) => x.status !== "working");
    if (list.length) confirmDeleteHistory(list);
  });
  document.getElementById("aiCtxSync")?.addEventListener("click", () => { closeSbCtx(); syncServerHistory(true); });
  document.getElementById("aiCtxClearAll")?.addEventListener("click", () => {
    closeSbCtx();
    confirmClearAllHistory();
  });

  const confirmDeleteHistory = (items) => {
    const targets = items.filter((x) => x && x.status !== "working");
    if (!targets.length) return;
    const msg = targets.length === 1
      ? `确定删除历史指令「${String(targets[0].prompt || "").slice(0, 32)}」？`
      : `确定删除所选 ${targets.length} 条历史指令？`;
    openQuickFormModal({
      title: "删除历史指令",
      fields: [{ name: "info", label: "确认操作", value: msg, readonly: true }],
      confirmText: "确认删除",
      danger: true,
      onConfirm: async () => {
        const ids = new Set(targets.map((x) => x.req_id));
        historyItems = historyItems.filter((x) => !ids.has(x.req_id));
        for (const t of targets) {
          api.aiHarnessDeleteHistory(t.req_id, clientId).catch(() => {});
        }
        if (ids.has(activeResultReqId)) {
          const next = historyItems.find((x) => x.status === "done");
          if (next) openHistoryResult(next, false);
          else { activeResultReqId = ""; renderResultPane(null); }
        }
        renderHistorySidebar(true);
        showToast(`已删除 ${targets.length} 条历史指令`, "ok");
      },
    });
  };

  const confirmClearAllHistory = () => {
    openQuickFormModal({
      title: "清空全部历史指令",
      fields: [{ name: "info", label: "高危确认", value: "将清空当前用户 ID 下的全部已完成历史记录（运行中任务自动保留）。", readonly: true }],
      confirmText: "确认清空",
      danger: true,
      onConfirm: async () => {
        historyItems = historyItems.filter((x) => x.status === "working");
        activeResultReqId = "";
        api.aiHarnessClearHistory(clientId).catch(() => {});
        renderHistorySidebar(true);
        renderResultPane(null);
        showToast("已清空个人历史指令", "ok");
      },
    });
  };

  const syncServerHistory = async (notify = false) => {
    try {
      const res = await api.aiHarnessHistory({ client_id: clientId, limit: 80 });
      if (res?.ok && Array.isArray(res.items)) {
        const map = new Map();
        // 保留当前本地运行中任务优先
        historyItems.filter((x) => x.status === "working").forEach((x) => map.set(x.req_id, x));
        res.items.forEach((it) => {
          if (!map.has(it.req_id)) map.set(it.req_id, it);
        });
        historyItems = Array.from(map.values());
        renderHistorySidebar(true);
        if (!activeResultReqId) {
          const firstDone = historyItems.find((x) => x.status === "done");
          if (firstDone) openHistoryResult(firstDone, false);
        }
        if (notify) showToast(`已同步 ${res.items.length} 条个人历史`, "ok");
      }
    } catch {}
  };
  document.getElementById("btnAiSbSync")?.addEventListener("click", () => syncServerHistory(true));
  sbSearchEl?.addEventListener("input", () => renderHistorySidebar(true));
  sbTimeEl?.addEventListener("change", () => renderHistorySidebar(true));
  sbStatusEl?.addEventListener("change", () => renderHistorySidebar(true));
  sbResetEl?.addEventListener("click", () => {
    if (sbSearchEl) sbSearchEl.value = "";
    if (sbTimeEl) sbTimeEl.value = "all";
    if (sbStatusEl) sbStatusEl.value = "all";
    renderHistorySidebar(true);
  });

  // ==================== 三态分页：日志 / 独立结果页 / 分屏 ====================
  const stageBody = document.getElementById("aiStageBody");
  const tabLog = document.getElementById("aiTabLog");
  const tabResult = document.getElementById("aiTabResult");
  const tabSplit = document.getElementById("aiTabSplit");
  const paneLog = document.getElementById("aiPaneLog");
  const paneResult = document.getElementById("aiPaneResult");
  const resTools = document.getElementById("aiResultTools");
  const resViewport = document.getElementById("aiResultViewport");
  const resTitle = document.getElementById("aiResTitle");
  const badgeLog = document.getElementById("aiBadgeLog");
  const badgeRes = document.getElementById("aiBadgeResult");
  const splitResizer = document.getElementById("aiSplitResizer");

  const canSplitNow = () => win.getBoundingClientRect().width >= 660;
  const updateSplitBtnState = () => {
    const ok = canSplitNow();
    if (tabSplit) tabSplit.style.display = ok ? "inline-flex" : "none";
    if (!ok && activeTab === "split") switchAiTab("result");
  };

  const switchAiTab = (next) => {
    const target = next === "split" ? (canSplitNow() ? "split" : "result") : (next === "result" ? "result" : "log");
    activeTab = target;
    const isLog = target === "log";
    const isRes = target === "result";
    const isSplit = target === "split";
    stageBody?.classList.toggle("is-split", isSplit);
    tabLog?.classList.toggle("active", isLog);
    tabResult?.classList.toggle("active", isRes);
    tabSplit?.classList.toggle("active", isSplit);
    paneLog?.classList.toggle("active", isLog || isSplit);
    paneResult?.classList.toggle("active", isRes || isSplit);
    if (resTools) resTools.hidden = !((isRes || isSplit) && Boolean(activeResultReqId));
    if (isLog || isSplit) feed.scrollTop = feed.scrollHeight;
  };
  tabLog?.addEventListener("click", () => switchAiTab("log"));
  tabResult?.addEventListener("click", () => switchAiTab("result"));
  tabSplit?.addEventListener("click", () => switchAiTab(activeTab === "split" ? "result" : "split"));

  // 分屏拖拽条
  const savedSplit = parseFloat(localStorage.getItem(LS_SPLIT_W) || "45");
  if (Number.isFinite(savedSplit) && savedSplit >= 25 && savedSplit <= 70) {
    win.style.setProperty("--ai-split-log-w", `${savedSplit}%`);
  }
  splitResizer?.addEventListener("dblclick", () => {
    win.style.setProperty("--ai-split-log-w", "45%");
    try { localStorage.setItem(LS_SPLIT_W, "45"); } catch {}
  });
  splitResizer?.addEventListener("pointerdown", (ev) => {
    if (activeTab !== "split" || !stageBody) return;
    ev.preventDefault();
    splitResizer.classList.add("is-dragging");
    const onMove = (m) => {
      const r = stageBody.getBoundingClientRect();
      if (r.width <= 0) return;
      const pct = Math.max(25, Math.min(70, ((m.clientX - r.left) / r.width) * 100));
      win.style.setProperty("--ai-split-log-w", `${pct.toFixed(1)}%`);
      try { localStorage.setItem(LS_SPLIT_W, pct.toFixed(1)); } catch {}
    };
    const onUp = () => {
      splitResizer.classList.remove("is-dragging");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });

  const updateBadges = () => {
    if (badgeLog) {
      if (activeTask) {
        const subCnt = activeTask.steers.length;
        badgeLog.textContent = subCnt > 0 ? `运行中 · +${subCnt}` : "运行中";
        badgeLog.hidden = false;
      } else {
        badgeLog.hidden = true;
      }
    }
    const stopBtn = document.getElementById("btnAiFloatStop");
    const sendBtn = document.getElementById("btnAiFloatSend");
    if (stopBtn) stopBtn.hidden = !activeTask;
    if (sendBtn) sendBtn.textContent = activeTask ? "排队" : "发送";
    if (badgeRes) {
      const cur = historyItems.find((x) => x.req_id === activeResultReqId);
      if (cur) {
        badgeRes.textContent = cur.data?.recommended_chart ? "BI" : (cur.actions?.length ? "ACT" : "MD");
        badgeRes.hidden = false;
      } else {
        badgeRes.hidden = true;
      }
    }
  };

  const updateResNavButtons = () => {
    const prevBtn = document.getElementById("btnAiResPrev");
    const nextBtn = document.getElementById("btnAiResNext");
    if (!prevBtn || !nextBtn) return;
    const list = getFilteredHistory();
    const idx = list.findIndex((x) => x.req_id === activeResultReqId);
    prevBtn.disabled = list.length <= 1 || idx <= 0;
    nextBtn.disabled = list.length <= 1 || idx < 0 || idx >= list.length - 1;
  };
  document.getElementById("btnAiResPrev")?.addEventListener("click", () => {
    const list = getFilteredHistory();
    const idx = list.findIndex((x) => x.req_id === activeResultReqId);
    if (idx > 0) openHistoryResult(list[idx - 1], false);
  });
  document.getElementById("btnAiResNext")?.addEventListener("click", () => {
    const list = getFilteredHistory();
    const idx = list.findIndex((x) => x.req_id === activeResultReqId);
    if (idx >= 0 && idx < list.length - 1) openHistoryResult(list[idx + 1], false);
  });

  const renderActionsBar = (hostEl, actions) => {
    if (!Array.isArray(actions) || !actions.length) return;
    const bar = document.createElement("div");
    bar.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;margin-top:6px;";
    actions.forEach((a) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-xs btn-primary";
      btn.textContent = a.label || a.type;
      btn.addEventListener("click", async () => {
        if (a.type === "open_website" && a.site_id) {
          await switchView("webDesigner");
          await webDesigner.init(a.site_id);
        } else if (a.type === "open_url" && a.url) {
          if (/^(https?:\/\/|\/(?!\/))/i.test(String(a.url).trim())) {
            window.open(a.url, "_blank", "noopener,noreferrer");
          }
        } else if (a.type === "download_url" && a.url) {
          if (/^(https?:\/\/|\/(?!\/))/i.test(String(a.url).trim())) {
            const link = document.createElement("a");
            link.href = a.url;
            if (a.filename) link.download = a.filename;
            document.body.appendChild(link);
            link.click();
            link.remove();
          }
        } else if (a.type === "open_template" && a.id) {
          await loadAllMeta();
          if (a.target_type === "report") { await switchView("sheetDesigner"); await sheetDesigner.populateSelector(a.id); }
          else if (a.target_type === "dashboard") { await switchView("screenDesigner"); await screenDesigner.populateSelector(a.id); }
          else if (a.target_type === "document") { await switchView("docDesigner"); await docDesigner.populateSelector(a.id); }
        } else if (a.type === "switch_scene" && a.scene_code) {
          await loadAllMeta();
          syncGlobalActiveScene(a.scene_code);
          renderWorkspace();
        }
      });
      bar.appendChild(btn);
    });
    hostEl.appendChild(bar);
  };

  const _disposeChartsIn = (root) => {
    if (!root) return;
    try {
      const ec = window.echarts;
      if (ec && typeof ec.getInstanceByDom === "function") {
        root.querySelectorAll("div, canvas").forEach((el) => {
          const inst = ec.getInstanceByDom(el);
          if (inst) {
            try { inst.dispose(); } catch { /* ignore */ }
          }
        });
      }
    } catch { /* ignore */ }
  };

  const renderResultPane = (item) => {
    if (!resViewport) return;
    _disposeChartsIn(resViewport);
    if (!item) {
      resViewport.innerHTML = `<div class="ai-result-empty">—</div>`;
      if (resTitle) resTitle.textContent = "—";
      if (resTools) resTools.hidden = true;
      updateBadges();
      return;
    }
    if (resTitle) {
      resTitle.textContent = item.prompt || "结果";
      resTitle.title = item.prompt || "";
    }
    if (resTools) resTools.hidden = !(activeTab === "result" || activeTab === "split");

    const card = document.createElement("div");
    card.className = "ai-result-card";
    const steersHtml = Array.isArray(item.steers) && item.steers.length
      ? `<div class="ai-sb-steers" style="margin-top:4px;">${item.steers.map((s) => `<div class="ai-sb-steer-line">↳ ${_esc(s)}</div>`).join("")}</div>`
      : "";
    const traceHtml = Array.isArray(item.tool_trace) && item.tool_trace.length
      ? `<details class="ai-reasoning-box" style="margin-top:4px;"><summary>🔧 工具执行轨迹 (${item.tool_trace.length})</summary><div class="ai-step-card">${item.tool_trace
          .map((t) => `<div class="ai-step-row ${t.status === "ok" ? "is-ok" : "is-err"}"><span>${t.status === "ok" ? "✓" : "✕"} ${_esc(t.title || t.tool)}</span><span class="mono">${t.elapsed_ms ?? 0}ms</span></div>`)
          .join("")}</div></details>`
      : "";
    const reasonHtml = item.reasoning
      ? `<details class="ai-reasoning-box"><summary>💭 深度思考过程</summary><div class="ai-reasoning-txt">${_esc(item.reasoning)}</div></details>`
      : "";

    card.innerHTML = `
      <div class="ai-result-hdr">
        <div style="min-width:0;flex:1;">
          <div class="ai-result-prompt">${_esc(item.prompt || "—")}</div>
          ${steersHtml}
        </div>
        <div class="ai-result-meta mono">
          <span>${_esc(item.model || "harness")}</span>
          ${item.elapsed_ms ? `<span>${item.elapsed_ms}ms</span>` : ""}
        </div>
      </div>
      ${reasonHtml}
      ${traceHtml}
      <div class="ai-md-body">${_renderMd(item.reply || "—")}</div>`;

    if (item.data?.recommended_chart && Array.isArray(item.data.rows)) {
      const chBox = document.createElement("div");
      chBox.style.cssText = "width:100%;height:260px;background:var(--bg-canvas);border:1px solid var(--border-color);border-radius:6px;margin-top:6px;";
      card.appendChild(chBox);
      const rec = item.data.recommended_chart;
      requestAnimationFrame(() => {
        renderBiWidget(
          chBox,
          { type: rec.type || "bar", title: rec.title || item.prompt, style: { renderer: "echarts" }, dataConfig: { datasetCode: item.data.dataset_code, xField: rec.xField, yField: rec.yField, yFields: rec.yFields, columns: rec.columns } },
          { [item.data.dataset_code]: { fields: item.data.fields, rows: item.data.rows } },
        );
      });
    }
    if (Array.isArray(item.actions) && item.actions.length) renderActionsBar(card, item.actions);

    resViewport.innerHTML = "";
    resViewport.appendChild(card);
    updateBadges();
    updateResNavButtons();
  };

  const openHistoryResult = (item, switchToResult = true) => {
    if (!item) return;
    activeResultReqId = item.req_id;
    renderResultPane(item);
    renderHistorySidebar(false);
    if (switchToResult && activeTab !== "split") switchAiTab("result");
  };

  document.getElementById("btnAiResCopy")?.addEventListener("click", () => {
    const cur = historyItems.find((x) => x.req_id === activeResultReqId);
    if (cur?.reply) safeCopyText(cur.reply).then(() => showToast("已复制完整结果", "ok")).catch(() => showToast("复制失败", "warn"));
  });
  document.getElementById("btnAiResPrint")?.addEventListener("click", () => {
    const cur = historyItems.find((x) => x.req_id === activeResultReqId);
    if (!cur) return;
    const w = window.open("", "_blank");
    if (!w) return;
    const theme = document.documentElement.getAttribute("data-theme") || "minimalist-light";
    w.document.write(`<!doctype html><html lang="zh-CN" data-theme="${_esc(theme)}"><head><meta charset="utf-8"><title>${_esc(cur.prompt || "AI 结果")}</title><link rel="stylesheet" href="/static/css/themes.css"><link rel="stylesheet" href="/static/css/app.css"><style>body{overflow:auto;height:auto;padding:20px;background:var(--bg-canvas);color:var(--text-primary);}</style></head><body><div class="ai-result-card"><div class="ai-result-prompt">${_esc(cur.prompt)}</div><div class="ai-md-body">${_renderMd(cur.reply)}</div></div></body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 250);
  });
  document.getElementById("btnAiResOpenExt")?.addEventListener("click", () => {
    const cur = historyItems.find((x) => x.req_id === activeResultReqId);
    if (!cur) return;
    const theme = document.documentElement.getAttribute("data-theme") || "minimalist-light";
    const origin = window.location.origin;
    const html = `<!doctype html><html lang="zh-CN" data-theme="${_esc(theme)}"><head><meta charset="utf-8"><title>${_esc(cur.prompt || "AI 结果")}</title><link rel="stylesheet" href="${origin}/static/css/themes.css"><link rel="stylesheet" href="${origin}/static/css/app.css"><style>body{overflow:auto;height:auto;max-width:960px;margin:0 auto;padding:24px;background:var(--bg-canvas);color:var(--text-primary);}</style></head><body><div class="ai-result-card"><div class="ai-result-hdr"><div class="ai-result-prompt">${_esc(cur.prompt)}</div><div class="ai-result-meta mono">${_esc(cur.model || "harness")}</div></div><div class="ai-md-body">${_renderMd(cur.reply)}</div></div></body></html>`;
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });

  // 代码块一键复制事件委托
  const bindCodeCopy = (el) => {
    el?.addEventListener("click", (e) => {
      const btn = e.target.closest(".ai-code-copy");
      if (!btn) return;
      const code = btn.closest(".ai-md-pre-wrap")?.querySelector("pre code")?.textContent || "";
      safeCopyText(code).then(() => {
        btn.textContent = "✓ 已复制";
        setTimeout(() => { btn.textContent = "复制"; }, 1200);
      }).catch(() => showToast("复制失败", "warn"));
    });
  };
  bindCodeCopy(feed);
  bindCodeCopy(resViewport);

  // 回到底部按钮
  const scrollBtn = document.getElementById("btnAiScrollBottom");
  feed.addEventListener("scroll", () => {
    if (!scrollBtn) return;
    scrollBtn.hidden = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 110;
  }, { passive: true });
  scrollBtn?.addEventListener("click", () => { feed.scrollTop = feed.scrollHeight; });

  // ==================== 等候指令队列 + 插入当前（Steer）+ 排序/编辑/删除 ====================
  const queuePanel = document.getElementById("aiQueuePanel");
  const queueCount = document.getElementById("aiQueueCount");
  const queueList = document.getElementById("aiQueueList");
  const queueCaret = document.getElementById("aiQueueCaret");

  document.getElementById("aiQueueHead")?.addEventListener("click", () => {
    queueCollapsed = !queueCollapsed;
    queuePanel?.classList.toggle("is-collapsed", queueCollapsed);
    if (queueCaret) queueCaret.textContent = queueCollapsed ? "▸" : "▾";
  });

  const renderQueue = () => {
    if (!queuePanel || !queueList || !queueCount) return;
    queueCount.textContent = String(queuedCommands.length);
    queuePanel.hidden = queuedCommands.length === 0;
    queuePanel.classList.toggle("is-collapsed", queueCollapsed);
    queueList.innerHTML = "";
    if (!queuedCommands.length) return;

    let dragIdx = -1;
    queuedCommands.forEach((q, idx) => {
      const row = document.createElement("div");
      row.className = "ai-queue-item";
      if (queuedCommands.length > 1) {
        row.draggable = true;
        row.addEventListener("dragstart", () => { dragIdx = idx; });
        row.addEventListener("dragover", (e) => e.preventDefault());
        row.addEventListener("drop", (e) => {
          e.preventDefault();
          if (dragIdx >= 0 && dragIdx !== idx) {
            const [mv] = queuedCommands.splice(dragIdx, 1);
            queuedCommands.splice(idx, 0, mv);
            renderQueue();
          }
        });
      }
      row.innerHTML = `
        <div class="ai-queue-item-main">
          <span class="ai-queue-idx mono">${idx + 1}</span>
          <span class="ai-queue-text" title="${_esc(q.text)}">${_esc(q.text)}</span>
        </div>
        <div class="ai-queue-acts">
          ${queuedCommands.length > 1 ? `<button type="button" class="ai-q-btn" data-q-act="up" ${idx === 0 ? "disabled" : ""} title="上移">↑</button><button type="button" class="ai-q-btn" data-q-act="down" ${idx === queuedCommands.length - 1 ? "disabled" : ""} title="下移">↓</button>` : ""}
          <button type="button" class="ai-q-btn is-inject" data-q-act="inject" title="立即插入当前正在执行的任务（补充/修正）">↳ 插入当前</button>
          <button type="button" class="ai-q-btn" data-q-act="edit" title="撤回编辑">✎</button>
          <button type="button" class="ai-q-btn is-del" data-q-act="del" title="删除">✕</button>
        </div>`;
      row.querySelector('[data-q-act="up"]')?.addEventListener("click", () => {
        if (idx > 0) { const [m] = queuedCommands.splice(idx, 1); queuedCommands.splice(idx - 1, 0, m); renderQueue(); }
      });
      row.querySelector('[data-q-act="down"]')?.addEventListener("click", () => {
        if (idx < queuedCommands.length - 1) { const [m] = queuedCommands.splice(idx, 1); queuedCommands.splice(idx + 1, 0, m); renderQueue(); }
      });
      row.querySelector('[data-q-act="edit"]')?.addEventListener("click", () => {
        const [item] = queuedCommands.splice(idx, 1);
        renderQueue();
        input.value = input.value.trim() ? `${item.text}\n${input.value}` : item.text;
        input.focus();
      });
      row.querySelector('[data-q-act="del"]')?.addEventListener("click", () => {
        queuedCommands.splice(idx, 1);
        renderQueue();
      });
      row.querySelector('[data-q-act="inject"]')?.addEventListener("click", () => injectQueuedItem(q.id));
      queueList.appendChild(row);
    });
  };

  const injectQueuedItem = async (qid) => {
    const idx = queuedCommands.findIndex((x) => x.id === qid);
    if (idx < 0) return;
    const [item] = queuedCommands.splice(idx, 1);
    renderQueue();
    if (!activeTask) {
      sendCopilot(item.text, { fromQueue: true, shot: item.shot });
      return;
    }
    const steerObj = { text: item.text, status: "sending" };
    activeTask.steers.push(steerObj);
    const histRec = historyItems.find((x) => x.req_id === activeTask.reqId);
    if (histRec) {
      histRec.steers = activeTask.steers.map((s) => s.text);
      renderHistorySidebar(false);
    }
    renderActiveSteers(activeTask);
    updateBadges();
    const targetTask = activeTask;
    try {
      const res = await api.aiHarnessSteer({ client_id: clientId, text: item.text, target_req_id: targetTask.reqId });
      if (res?.injected) {
        steerObj.status = "injected";
        if (targetTask) renderActiveSteers(targetTask);
        showToast("已实时注入当前任务", "ok");
      } else {
        // 原任务刚巧结束，作为新指令发出
        if (targetTask?.steers) targetTask.steers = targetTask.steers.filter((s) => s !== steerObj);
        sendCopilot(item.text, { fromQueue: true, shot: item.shot });
      }
    } catch {
      steerObj.status = "failed";
      if (targetTask) renderActiveSteers(targetTask);
    }
  };

  const renderActiveSteers = (task) => {
    if (!task?.steersBox) return;
    if (!task.steers.length) { task.steersBox.hidden = true; return; }
    task.steersBox.hidden = false;
    task.steersBox.innerHTML = task.steers
      .map((s) => {
        const cls = s.status === "sending" ? "sending" : (s.status === "failed" ? "failed" : "acked");
        const txt = s.status === "sending" ? "提交中" : (s.status === "done" ? "已落实" : (s.status === "failed" ? "失败" : "已注入"));
        return `<div class="ai-step-steer-row"><span>↳ ${_esc(s.text)}</span><span class="ai-ack-pill ${cls}">${txt}</span></div>`;
      })
      .join("");
  };

  const flushNextQueue = () => {
    if (activeTask || !queuedCommands.length) return;
    const next = queuedCommands.shift();
    renderQueue();
    if (next) setTimeout(() => sendCopilot(next.text, { fromQueue: true, shot: next.shot }), 100);
  };

  // ==================== 截图粘贴与上传 ====================
  let pendingShot = "";
  let pendingShotName = "";
  let pendingShotSize = 0;
  const shotPreviewEl = document.getElementById("aiFloatShotPreview");
  const shotBtnEl = document.getElementById("aiFloatShotBtn");
  const shotBtnTextEl = document.getElementById("aiFloatShotBtnText");
  const shotFileEl = document.getElementById("aiFloatShotFile");

  const renderShotPreview = () => {
    if (!shotPreviewEl) return;
    if (!pendingShot) {
      shotPreviewEl.hidden = true;
      shotPreviewEl.innerHTML = "";
      shotBtnEl?.classList.remove("has-shot");
      if (shotBtnTextEl) shotBtnTextEl.textContent = "插图";
      return;
    }
    const kb = pendingShotSize ? `${Math.max(1, Math.round(pendingShotSize / 1024))} KB` : "";
    shotPreviewEl.hidden = false;
    shotPreviewEl.innerHTML = `
      <div class="ai-shot-top">
        <img class="ai-shot-thumb" src="${pendingShot}" alt="截图" />
        <div class="ai-shot-meta">
          <span class="ai-shot-name">${_esc(pendingShotName || "照片.png")}</span>
          <span class="ai-shot-sub">${kb || "已就绪"}</span>
        </div>
        <button type="button" class="btn btn-xs btn-ghost" id="btnAiClearShot" title="移除图片">✕</button>
      </div>
      <div class="ai-shot-deconstruct-bar">
        <select class="ctrl-select" id="aiShotBgMode" title="底图解构模式">
          <option value="clean_blur" selected>柔化氛围底图</option>
          <option value="original">原图透底参照</option>
          <option value="skin_only">纯皮肤底纹</option>
        </select>
        <select class="ctrl-select" id="aiShotBindMode" title="数据关联模式">
          <option value="unbound" selected>留空待关联</option>
          <option value="auto_sample">预填样例数据</option>
        </select>
        <button type="button" class="btn btn-xs btn-primary" id="btnAiDeconstructScreen">🧩 解构大屏</button>
        <button type="button" class="btn btn-xs" id="btnAiShotToReport" title="识别表格截图结构并生成可编辑电子表格">📊 识图建表</button>
        <button type="button" class="btn btn-xs" id="btnAiShotToDoc" title="识别文档/红头文件版面并生成可编辑文档">📄 识图建文</button>
      </div>`;
    shotPreviewEl.querySelector("#btnAiClearShot")?.addEventListener("click", () => {
      pendingShot = ""; pendingShotName = ""; pendingShotSize = 0; renderShotPreview();
    });
    shotPreviewEl.querySelector("#btnAiDeconstructScreen")?.addEventListener("click", () => runPhotoDeconstruct());
    shotPreviewEl.querySelector("#btnAiShotToReport")?.addEventListener("click", () => runPhotoToTarget("report"));
    shotPreviewEl.querySelector("#btnAiShotToDoc")?.addEventListener("click", () => runPhotoToTarget("document"));
    shotBtnEl?.classList.add("has-shot");
    if (shotBtnTextEl) shotBtnTextEl.textContent = "已附(1)";
  };

  /** 一键将截图识别还原为可编辑电子表格（report）或文档（document） */
  const runPhotoToTarget = async (targetType) => {
    if (!pendingShot) return;
    const isDoc = targetType === "document";
    const label = isDoc ? "文档" : "表单";
    const promptTxt = (input.value || "").trim();
    const shotData = pendingShot;
    const shotName = pendingShotName || "截图.png";
    const ctxNow = collectContext();
    pendingShot = ""; pendingShotName = ""; pendingShotSize = 0;
    renderShotPreview();
    input.value = "";

    const nowTs = Date.now();
    appendMsg(
      "is-user",
      `${isDoc ? "📄 识图建文" : "📊 识图建表"}${promptTxt ? `<br/>${_esc(promptTxt)}` : ""}<img class="ai-msg-shot" src="${shotData}" alt="${_esc(shotName)}" />`
    );
    const botCard = appendMsg("is-bot", `
      <div class="ai-msg-meta mono">
        <span>${_fmtClock(nowTs)}</span>
        <span class="ai-ack-pill acked" data-role="ack">识图中</span>
      </div>
      <div class="ai-step-card">
        <div class="ai-step-row is-active" data-role="status"><span>⏳ 正在解析截图结构并生成可编辑${label}…</span></div>
      </div>
      <div class="ai-md-body" data-role="reply"></div>`);
    const ackEl = botCard.querySelector('[data-role="ack"]');
    const statusRow = botCard.querySelector('[data-role="status"]');
    const replyEl = botCard.querySelector('[data-role="reply"]');

    try {
      const t0 = performance.now();
      const res = await api.aiFromScreenshot({
        image_base64: shotData,
        prompt: promptTxt,
        target_type: targetType,
        scene_code: ctxNow.active_scene || "general",
      });
      const elapsed = Math.round(performance.now() - t0);
      const engLabel = res.engine_used === "vlm" ? "多模态 VLM" : "本地 CV v2";
      if (ackEl) { ackEl.className = "ai-ack-pill done"; ackEl.textContent = "完成"; }
      if (statusRow) {
        statusRow.className = "ai-step-row is-ok";
        statusRow.innerHTML = `<span>✓ 识图建${label}完成 · ${engLabel} · ${res.detected?.width || 0}×${res.detected?.height || 0}</span><span class="mono">${elapsed}ms</span>`;
      }
      const lines = [
        `已识别生成${label} **「${res.title}」**（#${res.id}），正在${label}设计器中打开：`,
        `- **识图引擎**：\`${engLabel}\`${res.vlm_fallback_reason ? `（${res.vlm_fallback_reason}）` : ""}`,
        `- **原图尺寸**：\`${res.detected?.width || 0}×${res.detected?.height || 0}\` (${res.detected?.format || "img"})`,
      ];
      if (replyEl) replyEl.innerHTML = _renderMd(lines.join("\n"));

      await loadAllMeta();
      if (isDoc) {
        await switchView("docDesigner");
        await docDesigner.populateSelector(res.id);
      } else {
        await switchView("sheetDesigner");
        await sheetDesigner.populateSelector(res.id);
      }
      showToast(`已识图生成${label}「${res.title}」（${engLabel}）`, "ok");
    } catch (err) {
      if (ackEl) { ackEl.className = "ai-ack-pill failed"; ackEl.textContent = "失败"; }
      if (statusRow) { statusRow.className = "ai-step-row is-err"; statusRow.innerHTML = `<span>✕ ${_esc(err?.message || "识图失败")}</span>`; }
      if (replyEl) replyEl.innerHTML = `<span style="color:var(--danger);">${_esc(err?.message || "识图失败")}</span>`;
    }
  };

  /** 一键将照片解构为「底图/背景样式 + 系列可视化组件」并自动加载至大屏编辑器 */
  const runPhotoDeconstruct = async () => {
    if (!pendingShot) return;
    const bgMode = document.getElementById("aiShotBgMode")?.value || "clean_blur";
    const bindMode = document.getElementById("aiShotBindMode")?.value || "unbound";
    const promptTxt = (input.value || "").trim();
    const shotData = pendingShot;
    const shotName = pendingShotName || "照片.png";
    const ctxNow = collectContext();
    pendingShot = ""; pendingShotName = ""; pendingShotSize = 0;
    renderShotPreview();
    input.value = "";

    const bgLabelMap = { clean_blur: "柔化氛围底图", original: "原图透底参照", skin_only: "纯皮肤底纹" };
    const bindLabelMap = { unbound: "留空待关联", auto_sample: "预填样例数据" };
    const nowTs = Date.now();
    appendMsg(
      "is-user",
      `🧩 解构照片为大屏模板 · ${bgLabelMap[bgMode] || bgMode} · ${bindLabelMap[bindMode] || bindMode}${promptTxt ? `<br/>${_esc(promptTxt)}` : ""}<img class="ai-msg-shot" src="${shotData}" alt="${_esc(shotName)}" />`
    );
    const botCard = appendMsg("is-bot", `
      <div class="ai-msg-meta mono">
        <span>${_fmtClock(nowTs)}</span>
        <span class="ai-ack-pill acked" data-role="ack">解构中</span>
      </div>
      <div class="ai-step-card">
        <div class="ai-step-row is-active" data-role="status"><span>⏳ 提取底图背景样式与空间组件区块…</span></div>
      </div>
      <div class="ai-md-body" data-role="reply"></div>`);
    const ackEl = botCard.querySelector('[data-role="ack"]');
    const statusRow = botCard.querySelector('[data-role="status"]');
    const replyEl = botCard.querySelector('[data-role="reply"]');

    try {
      const t0 = performance.now();
      const res = await api.aiDeconstructScreen({
        image_base64: shotData,
        prompt: promptTxt,
        bg_mode: bgMode,
        bind_mode: bindMode,
        scene_code: ctxNow.active_scene || "general",
      });
      const elapsed = Math.round(performance.now() - t0);
      if (ackEl) { ackEl.className = "ai-ack-pill done"; ackEl.textContent = "完成"; }
      if (statusRow) {
        statusRow.className = "ai-step-row is-ok";
        statusRow.innerHTML = `<span>✓ 解构完成 · ${Number(res.widget_count || 0)} 个组件 · ${_esc(res.skin_key || "")}</span><span class="mono">${elapsed}ms</span>`;
      }
      const engLabel = res.engine_used === "vlm" ? `多模态 VLM (${res.vlm_model || ""})` : "本地 CV v2";
      const comps = (res.widget_summary || []).map((it) => `<code>${_esc(it.title)}</code>`).join(" ");
      const md = [
        `已解构生成大屏模板 **「${res.title}」**（#${res.id}），正在大屏编辑器中加载：`,
        `- **识图引擎**：\`${engLabel}\`${res.vlm_fallback_reason ? `（${res.vlm_fallback_reason}）` : ""}`,
        `- **底图/皮肤**：${bgLabelMap[res.bg_mode] || res.bg_mode} · \`${res.skin_key}\` · \`${res.detected?.width || 1280}×${res.detected?.height || 740}\``,
        `- **拆解组件（${res.widget_count || 0}）**：${(res.widget_summary || []).map((it) => `${it.title}(${it.type})`).join("、")}`,
        res.bind_mode === "unbound"
          ? `- **数据关联**：${res.data_widget_count || 0} 个可视化组件已标示「待绑数据」，双击任意组件即可关联数据集与字段。`
          : `- **数据关联**：已预填样例数据，双击任意组件可替换为真实业务数据集。`,
      ].join("\n");
      if (replyEl) replyEl.innerHTML = `${_renderMd(md)}${comps ? `<div class="ai-dec-chips">${comps}</div>` : ""}`;

      // 快捷打开/重新加载按钮
      const foot = document.createElement("div");
      foot.className = "ai-msg-actions";
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn btn-xs btn-primary";
      openBtn.textContent = "打开大屏编辑器";
      openBtn.addEventListener("click", async () => {
        await switchView("screenDesigner");
        await screenDesigner.populateSelector(res.id);
      });
      foot.appendChild(openBtn);
      botCard.appendChild(foot);

      // 自动切换至大屏编辑器并加载新解构的模板
      await loadAllMeta();
      await switchView("screenDesigner");
      await screenDesigner.populateSelector(res.id);
      showToast(`照片已解构为大屏「${res.title}」（${res.widget_count} 组件），双击组件关联数据`, "ok");
    } catch (err) {
      if (ackEl) { ackEl.className = "ai-ack-pill failed"; ackEl.textContent = "失败"; }
      if (statusRow) { statusRow.className = "ai-step-row is-err"; statusRow.innerHTML = `<span>✕ ${_esc(err?.message || "照片解构失败")}</span>`; }
      if (replyEl) replyEl.innerHTML = `<span style="color:var(--danger);">${_esc(err?.message || "照片解构失败")}</span>`;
    }
  };

  const loadShotFile = (f) => {
    if (!f || !String(f.type || "").startsWith("image/")) { showToast("请选择 PNG/JPG/WebP 图片", "warn"); return; }
    const rd = new FileReader();
    rd.onload = () => {
      pendingShot = String(rd.result || "");
      pendingShotName = f.name || "剪贴板截图.png";
      pendingShotSize = Number(f.size || 0);
      renderShotPreview();
      input.focus();
    };
    rd.readAsDataURL(f);
  };
  shotFileEl?.addEventListener("change", (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) loadShotFile(f); });
  input.addEventListener("paste", (e) => {
    for (const it of (e.clipboardData?.items || [])) {
      if (it.kind === "file" && it.type.startsWith("image/")) {
        const f = it.getAsFile();
        if (f) { e.preventDefault(); loadShotFile(f); return; }
      }
    }
  });

  // ==================== 高危审批卡片 ====================
  const renderApprovalCard = (hostEl, apr) => {
    if (!apr?.approval_id) return;
    const card = document.createElement("div");
    card.className = "ai-approval-card";
    card.innerHTML = `
      <div style="font-weight:700;color:var(--danger);">⚠ ${_esc(apr.risk_tag || "[高危操作]")} · ${_esc(apr.tool_title || apr.tool_name)}</div>
      <div class="ai-approval-args mono">${_esc(JSON.stringify(apr.masked_arguments || {}))}</div>
      <div style="display:flex;gap:6px;justify-content:flex-end;">
        <button type="button" class="btn btn-xs" data-apr-act="deny">取消</button>
        <button type="button" class="btn btn-xs" data-apr-act="ok" style="background:var(--danger);border-color:var(--danger);color:#fff;">确认执行</button>
      </div>`;
    const denyBtn = card.querySelector('[data-apr-act="deny"]');
    const okBtn = card.querySelector('[data-apr-act="ok"]');
    const decide = async (approved) => {
      denyBtn.disabled = true;
      okBtn.disabled = true;
      try {
        const res = await api.aiHarnessApprove({
          approval_id: apr.approval_id,
          approved,
          session_id: harnessSessionId,
          client_id: clientId,
        });
        card.innerHTML = `<div style="color:${res.ok && approved ? "var(--ok)" : "var(--text-secondary)"};">${_renderMd(res.reply || (approved ? "已执行" : "已取消"))}</div>`;
        if (res.actions?.length) renderActionsBar(card, res.actions);
        if (approved && res.ok) {
          await loadAllMeta();
          if (state.activeView === "webDesigner") await webDesigner.reloadSites();
        }
      } catch (err) {
        card.innerHTML = `<div style="color:var(--danger);">审批执行失败：${_esc(err.message)}</div>`;
      }
    };
    denyBtn.addEventListener("click", () => decide(false));
    okBtn.addEventListener("click", () => decide(true));
    hostEl.appendChild(card);
    setTimeout(() => denyBtn.focus(), 20);
  };

  // ==================== 中止当前任务 ====================
  const cancelActive = async () => {
    if (!activeTask) return;
    const rid = activeTask.reqId;
    try { activeTask.abortCtrl?.abort(); } catch {}
    api.aiHarnessCancel({ client_id: clientId, target_req_id: rid }).catch(() => {});
  };
  document.getElementById("btnAiFloatStop")?.addEventListener("click", cancelActive);

  // ==================== 发送核心（含排队 / 流式渲染 / 结果直览 / 历史落盘） ====================
  const appendMsg = (cls, html) => {
    feed.querySelector(".ai-empty-chips")?.remove();
    const div = document.createElement("div");
    div.className = `ai-msg ${cls}`;
    div.innerHTML = html;
    feed.appendChild(div);
    feed.scrollTop = feed.scrollHeight;
    return div;
  };

  const sendCopilot = async (textOverride = null, opts = {}) => {
    const raw = (textOverride ?? input.value).trim();
    const shotToSend = opts.shot !== undefined ? opts.shot : pendingShot;
    if (!raw && !shotToSend) return;
    const sendText = raw || "根据上传截图还原为可编辑模板";

    if (textOverride === null) {
      input.value = "";
      histCursor = -1;
    }
    if (opts.shot === undefined && pendingShot) {
      pendingShot = ""; pendingShotName = ""; pendingShotSize = 0; renderShotPreview();
    }

    // 运行中再次发送 -> 自动进入等候队列
    if (!opts.fromQueue && activeTask) {
      queuedCommands.push({ id: _genId("q"), text: sendText, shot: shotToSend || "", createdAt: Date.now() });
      queueCollapsed = false;
      renderQueue();
      showToast(`已加入等候队列（当前 ${queuedCommands.length} 条）`, "ok");
      return;
    }

    refreshContextBadge();
    if (activeTab === "result") switchAiTab("log");

    const reqId = _genId("req");
    const nowTs = Date.now();
    const histRec = {
      req_id: reqId,
      prompt: sendText,
      steers: [],
      reply: "",
      reasoning: "",
      status: "working",
      model: "",
      mode: "",
      tool_trace: [],
      actions: [],
      data: {},
      elapsed_ms: 0,
      tsMs: nowTs,
      created_at: _fmtShortTime(nowTs),
    };
    historyItems.unshift(histRec);
    renderHistorySidebar(true);

    appendMsg("is-user", `${_esc(sendText).replace(/\n/g, "<br/>")}${shotToSend ? `<img class="ai-msg-shot" src="${shotToSend}" alt="已附截图" />` : ""}`);

    const botCard = appendMsg("is-bot", `
      <div class="ai-msg-meta mono">
        <span>${_fmtClock(nowTs)}</span>
        <span class="ai-ack-pill sending" data-role="ack">提交中</span>
      </div>
      <details class="ai-reasoning-box" hidden>
        <summary>💭 深度思考过程</summary>
        <div class="ai-reasoning-txt"></div>
      </details>
      <div class="ai-step-card" data-role="steps">
        <div class="ai-step-row is-active" data-role="status"><span>⏳ 正在分析意图…</span></div>
        <div class="ai-step-steers" data-role="steers" hidden></div>
      </div>
      <div class="ai-md-body" data-role="reply"></div>`);

    const ackEl = botCard.querySelector('[data-role="ack"]');
    const reasonBox = botCard.querySelector(".ai-reasoning-box");
    const reasonTxt = botCard.querySelector(".ai-reasoning-txt");
    const stepCard = botCard.querySelector('[data-role="steps"]');
    const statusRow = botCard.querySelector('[data-role="status"]');
    const steersBox = botCard.querySelector('[data-role="steers"]');
    const replyEl = botCard.querySelector('[data-role="reply"]');

    const abortCtrl = new AbortController();
    activeTask = { reqId, abortCtrl, cardEl: botCard, stepCard, steersBox, statusEl: statusRow, ackEl, replyEl, reasonBox, reasonTxt, steers: [] };
    updateBadges();

    let streamBuf = "";
    let reasonBuf = "";
    const toolRows = new Map();
    const t0 = performance.now();

    try {
      const ctxNow = collectContext();
      const res = await api.aiCopilotStream(
        {
          prompt: sendText,
          context: ctxNow,
          image_base64: shotToSend || null,
          history: copilotHistory.slice(-6),
          session_id: harnessSessionId,
          client_id: clientId,
          req_id: reqId,
        },
        {
          signal: abortCtrl.signal,
          onAck: (ev) => {
            if (ackEl) { ackEl.className = "ai-ack-pill acked"; ackEl.textContent = "✓ 已达服务器"; }
            if (ev?.req_id && ev.req_id !== reqId) {
              histRec.req_id = ev.req_id;
              if (activeTask && activeTask.reqId === reqId) activeTask.reqId = ev.req_id;
            }
          },
          onStatus: (st) => {
            if (statusRow && st?.message) statusRow.innerHTML = `<span>⏳ ${_esc(st.message)}</span>`;
          },
          onReasoning: (chunk) => {
            reasonBuf += chunk;
            if (reasonBox && reasonTxt) {
              reasonBox.hidden = false;
              reasonTxt.textContent = reasonBuf;
              feed.scrollTop = feed.scrollHeight;
            }
          },
          onToolStart: (ev) => {
            const row = document.createElement("div");
            row.className = "ai-step-row is-active";
            row.innerHTML = `<span>⏳ ${_esc(ev.title || ev.tool)}…</span>`;
            stepCard?.insertBefore(row, steersBox);
            toolRows.set(ev.tool, row);
            feed.scrollTop = feed.scrollHeight;
          },
          onToolResult: (ev) => {
            const ok = ev.status === "ok";
            const row = toolRows.get(ev.tool) || document.createElement("div");
            row.className = `ai-step-row ${ok ? "is-ok" : "is-err"}`;
            row.innerHTML = `<span>${ok ? "✓" : "✕"} ${_esc(ev.title || ev.tool)} · ${_esc(String(ev.summary || "").slice(0, 64))}</span><span class="mono">${ev.elapsed_ms ?? 0}ms</span>`;
            if (!row.parentNode) stepCard?.insertBefore(row, steersBox);
            feed.scrollTop = feed.scrollHeight;
          },
          onSteerApplied: (ev) => {
            if (activeTask) {
              activeTask.steers.forEach((s) => { if (s.text === ev.text) s.status = "done"; });
              renderActiveSteers(activeTask);
            }
          },
          onApproval: (apr) => {
            renderApprovalCard(botCard, apr);
            feed.scrollTop = feed.scrollHeight;
          },
          onDelta: (chunk) => {
            if (statusRow) statusRow.style.display = "none";
            streamBuf += chunk;
            if (replyEl) replyEl.innerHTML = _renderMd(streamBuf);
            feed.scrollTop = feed.scrollHeight;
          },
        },
      );

      const elapsed = Math.round(performance.now() - t0);
      if (statusRow) {
        statusRow.style.display = "flex";
        statusRow.className = `ai-step-row ${res?.cancelled ? "is-err" : "is-ok"}`;
        statusRow.innerHTML = `<span>${res?.cancelled ? "⏹ 已中止" : "✓ 执行完成"}</span><span class="mono">${elapsed}ms</span>`;
      }
      if (ackEl && ackEl.textContent === "提交中") {
        ackEl.className = "ai-ack-pill acked";
        ackEl.textContent = "✓ 已完成";
      }
      if (res?.session_id) {
        harnessSessionId = res.session_id;
        try { localStorage.setItem(LS_SESSION_ID, harnessSessionId); } catch {}
      }
      const finalReply = res?.reply || streamBuf || "已完成";
      if (replyEl) replyEl.innerHTML = _renderMd(finalReply);
      if (activeTask?.steers.length) {
        activeTask.steers.forEach((s) => { if (s.status !== "failed") s.status = "done"; });
        renderActiveSteers(activeTask);
      }

      // 更新历史条目并装填到独立「结果」页
      histRec.status = res?.cancelled ? "cancelled" : (res?.ok === false ? "error" : "done");
      histRec.reply = finalReply;
      histRec.reasoning = res?.reasoning || reasonBuf;
      histRec.model = res?.model || "";
      histRec.mode = res?.mode || "";
      histRec.tool_trace = Array.isArray(res?.tool_trace) ? res.tool_trace : [];
      histRec.actions = Array.isArray(res?.actions) ? res.actions : [];
      histRec.data = res?.data && typeof res.data === "object" ? res.data : {};
      histRec.steers = Array.isArray(res?.steers) && res.steers.length ? res.steers : (activeTask?.steers.map((s) => s.text) || []);
      histRec.elapsed_ms = elapsed;

      if (histRec.actions.length) renderActionsBar(botCard, histRec.actions);

      // 气泡底部快捷操作（在独立结果页查看 / 复制）
      const footActs = document.createElement("div");
      footActs.className = "ai-msg-actions";
      const viewBtn = document.createElement("button");
      viewBtn.type = "button";
      viewBtn.className = "btn btn-xs btn-primary";
      viewBtn.textContent = "独立页查看结果";
      viewBtn.addEventListener("click", () => openHistoryResult(histRec, true));
      const cpBtn = document.createElement("button");
      cpBtn.type = "button";
      cpBtn.className = "btn btn-xs btn-ghost";
      cpBtn.textContent = "复制";
      cpBtn.addEventListener("click", () => safeCopyText(finalReply).then(() => showToast("已复制回复", "ok")).catch(() => showToast("复制失败", "warn")));
      footActs.appendChild(cpBtn);
      footActs.appendChild(viewBtn);
      botCard.appendChild(footActs);

      // 处理兼容旧前端联动 action
      const act = res?.action || {};
      if (act.type === "switch_scene" && act.scene_code) {
        await loadAllMeta();
        syncGlobalActiveScene(act.scene_code);
        renderWorkspace();
      } else if (act.type === "open_template" && act.id) {
        await loadAllMeta();
        if (act.target_type === "report") { await switchView("sheetDesigner"); await sheetDesigner.populateSelector(act.id); }
        else if (act.target_type === "dashboard") { await switchView("screenDesigner"); await screenDesigner.populateSelector(act.id); }
        else if (act.target_type === "document") { await switchView("docDesigner"); await docDesigner.populateSelector(act.id); }
      } else if (act.type === "reload_current" && act.id) {
        await loadAllMeta();
        if (act.target_type === "report") await sheetDesigner.populateSelector(act.id);
        else if (act.target_type === "dashboard") await screenDesigner.populateSelector(act.id);
        else if (act.target_type === "document") await docDesigner.populateSelector(act.id);
      } else if (act.type === "show_chat2bi" && res?.data) {
        const ch = document.createElement("div");
        ch.style.cssText = "width:100%;height:165px;margin-top:6px;background:var(--bg-canvas);border:1px solid var(--border-color);border-radius:4px;";
        botCard.appendChild(ch);
        const rec = res.data.recommended_chart || {};
        renderBiWidget(
          ch,
          { type: rec.type || "bar", title: rec.title || sendText, style: { renderer: "echarts" }, dataConfig: { datasetCode: res.data.dataset_code, xField: rec.xField, yField: rec.yField, yFields: rec.yFields, columns: rec.columns } },
          { [res.data.dataset_code]: { fields: res.data.fields, rows: res.data.rows } },
        );
      }

      copilotHistory.push({ role: "user", content: sendText });
      copilotHistory.push({ role: "assistant", content: finalReply.slice(0, 600) });
      if (copilotHistory.length > 16) copilotHistory = copilotHistory.slice(-16);

      // 自动装载至「结果」页（分屏模式即时更新，单页模式点亮角标）
      openHistoryResult(histRec, false);
      refreshContextBadge();
      refreshHarnessModelBadge();
    } catch (err) {
      if (err?.name === "AbortError") {
        histRec.status = "cancelled";
        histRec.reply = streamBuf || "已中止当前指令。";
        if (statusRow) { statusRow.className = "ai-step-row is-err"; statusRow.innerHTML = "<span>⏹ 已中止</span>"; }
        if (ackEl) { ackEl.className = "ai-ack-pill failed"; ackEl.textContent = "已中止"; }
      } else {
        histRec.status = "error";
        histRec.reply = err?.message || "执行失败";
        if (ackEl) { ackEl.className = "ai-ack-pill failed"; ackEl.textContent = "失败"; }
        if (replyEl) replyEl.innerHTML = `<span style="color:var(--danger);">${_esc(histRec.reply)}</span>`;
      }
      renderHistorySidebar(true);
    } finally {
      activeTask = null;
      updateBadges();
      flushNextQueue();
    }
  };

  // ==================== 输入区上下拖拽分隔条 + 键盘历史遍历（↑/↓） ====================
  const splitter = document.getElementById("aiFloatSplitter");
  const foot = document.getElementById("aiFloatFoot");
  if (splitter && foot) {
    const savedFH = Number(localStorage.getItem(LS_FOOT_H) || 0);
    if (savedFH >= 74 && savedFH <= 280) foot.style.height = `${savedFH}px`;
    splitter.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      const startY = ev.clientY;
      const startH = foot.getBoundingClientRect().height;
      const maxH = Math.max(120, Math.round(win.getBoundingClientRect().height * 0.55));
      splitter.classList.add("dragging");
      try { splitter.setPointerCapture(ev.pointerId); } catch {}
      const onMove = (m) => {
        foot.style.height = `${Math.round(Math.max(74, Math.min(maxH, startH + (startY - m.clientY))))}px`;
      };
      const onUp = () => {
        splitter.classList.remove("dragging");
        try { localStorage.setItem(LS_FOOT_H, String(Math.round(foot.getBoundingClientRect().height))); } catch {}
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
  }

  let histCursor = -1;
  let histDraft = "";
  document.getElementById("btnAiFloatSend")?.addEventListener("click", () => sendCopilot());
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendCopilot();
      return;
    }
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.ctrlKey && !e.altKey) {
      const prompts = historyItems.map((x) => x.prompt).filter(Boolean);
      if (!prompts.length) return;
      if (e.key === "ArrowUp") {
        const pos = input.selectionStart ?? 0;
        if (histCursor === -1 && input.value.slice(0, pos).includes("\n")) return;
        e.preventDefault();
        if (histCursor === -1) histDraft = input.value;
        histCursor = Math.min(prompts.length - 1, histCursor + 1);
        input.value = prompts[histCursor];
      } else if (e.key === "ArrowDown" && histCursor >= 0) {
        e.preventDefault();
        histCursor -= 1;
        input.value = histCursor < 0 ? histDraft : prompts[histCursor];
      }
    }
  });
  document.getElementById("aiFloatQuickSel")?.addEventListener("change", (e) => {
    const v = e.target.value;
    if (v) { e.target.value = ""; sendCopilot(v); }
  });
  feed.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-ai-chip]");
    if (chip?.dataset.aiChip) sendCopilot(chip.dataset.aiChip);
  });

  updateSplitBtnState();
  syncServerHistory(false);
}

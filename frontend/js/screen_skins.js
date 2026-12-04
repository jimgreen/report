/**
 * v23.0 大屏精装皮肤与纯 SVG 科技装饰库（零位图依赖，任意缩放无损）
 * - 6 套成套商业级大屏皮肤预设（深海科技蓝 / 典雅黑金风 / 黄绿工业风 / 赛博电光青 / 碳黑琥珀金 / 极简商务白）
 * - 16 种纯 SVG 科技边框、一体化顶栏、双语小标题条、3D 全息底座与光圈底盘
 */

function _esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 6 套成套商业级大屏皮肤预设 */
export const SCREEN_SKIN_PRESETS = {
  deep_blue: {
    key: "deep_blue",
    label: "深海科技蓝",
    dark: true,
    bg: "#071226",
    bgPattern: "grid_blue",
    frame: "tech",
    color: "#38BDF8",
    accent: "#0EA5E9",
    textColor: "#E2E8F0",
    subTextColor: "#7DD3FC",
    cardBg: "rgba(9, 25, 54, 0.72)",
    borderColor: "rgba(56, 189, 248, 0.38)",
    colorScheme: "ocean_tech",
    palette: ["#38BDF8", "#0EA5E9", "#6366F1", "#22D3EE", "#F59E0B", "#10B981"],
    decoTitleKind: "title_bar_wing",
    decoSubKind: "sub_title_bar",
    navStyle: "capsule",
  },
  black_gold: {
    key: "black_gold",
    label: "典雅黑金风",
    dark: true,
    bg: "#0E0C0A",
    bgPattern: "dots_gold",
    frame: "gold",
    color: "#E8B86D",
    accent: "#C58B32",
    textColor: "#FDF6E9",
    subTextColor: "#C8A97E",
    cardBg: "rgba(24, 20, 16, 0.82)",
    borderColor: "rgba(232, 184, 109, 0.42)",
    colorScheme: "black_gold",
    palette: ["#F5C77E", "#D99B43", "#FDE68A", "#FB923C", "#B45309", "#A8A29E"],
    decoTitleKind: "title_bar_gold",
    decoSubKind: "sub_title_bar",
    navStyle: "gold_chamfer",
  },
  emerald_industrial: {
    key: "emerald_industrial",
    label: "黄绿工业风",
    dark: true,
    bg: "#071412",
    bgPattern: "grid_green",
    frame: "industrial",
    color: "#2DD4BF",
    accent: "#F59E0B",
    textColor: "#ECFDF5",
    subTextColor: "#6EE7B7",
    cardBg: "rgba(8, 28, 24, 0.8)",
    borderColor: "rgba(45, 212, 191, 0.36)",
    colorScheme: "emerald_gold",
    palette: ["#2DD4BF", "#F59E0B", "#10B981", "#38BDF8", "#FBBF24", "#34D399"],
    decoTitleKind: "title_bar_nav",
    decoSubKind: "sub_title_green",
    navStyle: "industrial_pill",
  },
  cyber_cyan: {
    key: "cyber_cyan",
    label: "赛博电光青",
    dark: true,
    bg: "#04121A",
    bgPattern: "scan_cyan",
    frame: "tech",
    color: "#22D3EE",
    accent: "#06B6D4",
    textColor: "#CFFAFE",
    subTextColor: "#67E8F9",
    cardBg: "rgba(6, 28, 40, 0.76)",
    borderColor: "rgba(34, 211, 238, 0.4)",
    colorScheme: "ocean_tech",
    palette: ["#22D3EE", "#06B6D4", "#818CF8", "#34D399", "#F472B6", "#FACC15"],
    decoTitleKind: "title_bar_wing",
    decoSubKind: "sub_title_bar",
    navStyle: "capsule",
  },
  carbon_amber: {
    key: "carbon_amber",
    label: "碳黑琥珀金",
    dark: true,
    bg: "#111318",
    bgPattern: "dots_gold",
    frame: "tech",
    color: "#F59E0B",
    accent: "#D97706",
    textColor: "#FEF3C7",
    subTextColor: "#FCD34D",
    cardBg: "rgba(24, 27, 36, 0.8)",
    borderColor: "rgba(245, 158, 11, 0.36)",
    colorScheme: "black_gold",
    palette: ["#F59E0B", "#FBBF24", "#38BDF8", "#FB7185", "#34D399", "#A78BFA"],
    decoTitleKind: "title_bar_gold",
    decoSubKind: "sub_title_bar",
    navStyle: "gold_chamfer",
  },
  clean_light: {
    key: "clean_light",
    label: "极简商务白",
    dark: false,
    bg: "#F1F5F9",
    bgPattern: "grid_light",
    frame: "glass_light",
    color: "#2563EB",
    accent: "#4F46E5",
    textColor: "#0F172A",
    subTextColor: "#64748B",
    cardBg: "rgba(255, 255, 255, 0.94)",
    borderColor: "rgba(148, 163, 184, 0.32)",
    colorScheme: "business_blue",
    palette: ["#2563EB", "#0EA5E9", "#10B981", "#F59E0B", "#8B5CF6", "#EC4899"],
    decoTitleKind: "title_bar_nav",
    decoSubKind: "sub_title_bar",
    navStyle: "light_pill",
  },
};

export function getScreenSkinPreset(key) {
  return SCREEN_SKIN_PRESETS[key] || null;
}

/** 16 种纯 SVG 科技装饰组件元数据清单 */
export const SCREEN_DECORATIONS = [
  {
    kind: "border_tech",
    title: "科技角框",
    w: 360,
    h: 220,
    color: "#0EA5E9",
    icon: '<path d="M4 9V5h4M16 5h4v4M20 15v4h-4M8 19H4v-4"/><rect x="7.5" y="7.5" width="9" height="9" rx="1" opacity="0.45"/>',
  },
  {
    kind: "border_glow",
    title: "发光边框",
    w: 360,
    h: 220,
    color: "#3B82F6",
    icon: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><rect x="6" y="8" width="12" height="8" rx="1" opacity="0.45"/>',
  },
  {
    kind: "border_chamfer",
    title: "切角科技框",
    w: 380,
    h: 230,
    color: "#22D3EE",
    icon: '<polygon points="6,4 18,4 21,7 21,17 18,20 6,20 3,17 3,7"/><path d="M8 4h8" stroke-width="2.6"/>',
  },
  {
    kind: "border_gold",
    title: "黑金典雅框",
    w: 380,
    h: 230,
    color: "#E8B86D",
    icon: '<rect x="3.5" y="5" width="17" height="14" rx="1"/><path d="M3.5 8.5L7 5M17 5l3.5 3.5M20.5 15.5L17 19M7 19l-3.5-3.5"/>',
  },
  {
    kind: "border_hud",
    title: "战术标尺框",
    w: 400,
    h: 230,
    color: "#38BDF8",
    icon: '<rect x="3" y="5" width="18" height="14" rx="1.5" opacity="0.65"/><path d="M7 5v2.5M12 5v3.5M17 5v2.5M3 12h2.5M18.5 12H21"/>',
  },
  {
    kind: "title_bar",
    title: "标题底座",
    w: 560,
    h: 54,
    color: "#6366F1",
    icon: '<path d="M3 10l3-4h12l3 4-3 4H6l-3-4z"/><path d="M8 10h8M6 17h12"/>',
  },
  {
    kind: "title_bar_wing",
    title: "飞翼流光顶栏",
    w: 960,
    h: 58,
    color: "#0EA5E9",
    icon: '<path d="M2 11h4l2-4h8l2 4h4"/><path d="M6 15h12" stroke-width="2.2"/><circle cx="12" cy="11" r="1.4" fill="currentColor"/>',
  },
  {
    kind: "title_bar_nav",
    title: "一体化时钟顶栏",
    w: 1240,
    h: 52,
    color: "#2DD4BF",
    icon: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M5 12h7"/><circle cx="17.5" cy="12" r="2.2"/>',
  },
  {
    kind: "title_bar_gold",
    title: "黑金尊享顶栏",
    w: 960,
    h: 58,
    color: "#E8B86D",
    icon: '<path d="M2 12l4-5h12l4 5-4 5H6l-4-5z"/><path d="M9 12h6"/><polygon points="12,5 13.5,7 12,9 10.5,7" fill="currentColor"/>',
  },
  {
    kind: "sub_title_bar",
    title: "双语小标题条",
    w: 380,
    h: 34,
    color: "#38BDF8",
    icon: '<rect x="3" y="7" width="2.8" height="10" rx="1" fill="currentColor"/><path d="M8 10h7M8 14h13" opacity="0.8"/>',
  },
  {
    kind: "sub_title_green",
    title: "黄绿工业标题",
    w: 380,
    h: 34,
    color: "#10B981",
    icon: '<rect x="3" y="7" width="2.4" height="10" fill="#F59E0B" stroke="none"/><rect x="6.5" y="7" width="2.4" height="10" fill="#2DD4BF" stroke="none"/><path d="M11 10h9M11 14.5h10"/>',
  },
  {
    kind: "divider_flow",
    title: "流光分割",
    w: 460,
    h: 26,
    color: "#06B6D4",
    icon: '<path d="M2 12h6M16 12h6"/><polygon points="12 8 16 12 12 16 8 12 12 8"/>',
  },
  {
    kind: "corner_pulse",
    title: "脉冲徽标",
    w: 180,
    h: 40,
    color: "#8B5CF6",
    icon: '<circle cx="12" cy="12" r="2.5"/><circle cx="12" cy="12" r="6" opacity="0.65"/><circle cx="12" cy="12" r="9.5" stroke-dasharray="3 3" opacity="0.5"/>',
  },
  {
    kind: "pedestal_3d",
    title: "3D全息底座",
    w: 280,
    h: 120,
    color: "#0EA5E9",
    icon: '<ellipse cx="12" cy="15" rx="9" ry="4"/><ellipse cx="12" cy="12" rx="6" ry="2.5" opacity="0.65"/><path d="M6 12v3M18 12v3"/>',
  },
  {
    kind: "halo_ring",
    title: "全息光圈底盘",
    w: 260,
    h: 260,
    color: "#22D3EE",
    icon: '<circle cx="12" cy="12" r="9" stroke-dasharray="4 2.5"/><circle cx="12" cy="12" r="5.5"/><circle cx="12" cy="12" r="2" fill="currentColor"/>',
  },
  {
    kind: "status_corner",
    title: "告警状态角标",
    w: 140,
    h: 36,
    color: "#F97316",
    icon: '<path d="M12 4L3.5 19h17L12 4z"/><path d="M12 10v4M12 16.8h.01"/>',
  },
];

const _DECO_MAP = new Map(SCREEN_DECORATIONS.map((d) => [d.kind, d]));

export function getScreenDecorationMeta(kind = "border_tech") {
  const m = _DECO_MAP.get(kind);
  return m ? { title: m.title, w: m.w, h: m.h, color: m.color } : { title: "科技装饰", w: 360, h: 220, color: "#38BDF8" };
}

/** 渲染左侧面板 16 项纯 SVG 装饰按钮网格 HTML */
export function renderDecoPaletteHtml() {
  return SCREEN_DECORATIONS.map(
    (d) => `<button type="button" class="wlib-icon-btn" draggable="true" data-bi-deco="${d.kind}" data-wlib-tip="${_esc(d.title)}" aria-label="${_esc(d.title)}" style="--wlib-c:${d.color};">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d.icon}</svg>
    </button>`
  ).join("");
}

/** 渲染全部 16 种纯 SVG 科技装饰组件 */
export function renderScreenDecoration(container, widget) {
  if (container._decoTimer) {
    clearInterval(container._decoTimer);
    container._decoTimer = null;
  }
  const st = widget.style || {};
  const kind = st.decoKind || "border_tech";
  const col = st.color || (kind.includes("gold") ? "#E8B86D" : kind === "sub_title_green" ? "#2DD4BF" : kind === "status_corner" ? "#F97316" : "#38BDF8");
  const glow = st.accentColor || (kind.includes("gold") ? "#B8863B" : kind === "sub_title_green" ? "#F59E0B" : "#0EA5E9");
  const label = _esc(st.text ?? widget.title ?? "智慧运营指挥中心");
  const subLabel = _esc(st.subText || (kind === "sub_title_bar" ? "OVERVIEW" : kind === "title_bar_wing" || kind === "title_bar_gold" ? "INTELLIGENT COMMAND CENTER" : ""));
  const fs = Number(st.fontSize || (kind.startsWith("sub_title") ? 14 : kind.startsWith("title_bar") ? 20 : 14));
  const uid = String(widget.id || "d").replace(/[^a-zA-Z0-9_]/g, "");

  switch (kind) {
    case "divider_flow":
      container.innerHTML = `<svg viewBox="0 0 400 24" preserveAspectRatio="none" style="width:100%;height:100%;display:block;">
        <defs><linearGradient id="df_${uid}" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="${col}" stop-opacity="0"/><stop offset="50%" stop-color="${col}" stop-opacity="1"/><stop offset="100%" stop-color="${glow}" stop-opacity="0"/></linearGradient></defs>
        <line x1="0" y1="12" x2="400" y2="12" stroke="url(#df_${uid})" stroke-width="2"/>
        <polygon points="188,7 212,7 206,17 194,17" fill="${col}"/>
        <circle cx="176" cy="12" r="2.2" fill="${glow}"/><circle cx="224" cy="12" r="2.2" fill="${glow}"/>
      </svg>`;
      return;

    case "title_bar":
      container.innerHTML = `<div style="position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;overflow:hidden;">
        <svg viewBox="0 0 600 54" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;">
          <path d="M10,48 L52,6 L548,6 L590,48 Z" fill="${col}" fill-opacity="0.12" stroke="${col}" stroke-width="1.5"/>
          <path d="M90,48 L120,42 L480,42 L510,48" fill="none" stroke="${glow}" stroke-width="2.5"/>
        </svg>
        <span style="position:relative;z-index:1;font-weight:700;font-size:${fs}px;letter-spacing:2px;color:${st.textColor || col};text-shadow:0 0 10px ${col}66;">${label}</span>
      </div>`;
      return;

    case "title_bar_wing":
      container.innerHTML = `<div style="position:relative;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;overflow:hidden;">
        <svg viewBox="0 0 1000 60" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;">
          <defs>
            <linearGradient id="tw_${uid}" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="${col}" stop-opacity="0"/><stop offset="28%" stop-color="${col}" stop-opacity="0.9"/><stop offset="50%" stop-color="#FFFFFF" stop-opacity="0.95"/><stop offset="72%" stop-color="${col}" stop-opacity="0.9"/><stop offset="100%" stop-color="${col}" stop-opacity="0"/>
            </linearGradient>
            <linearGradient id="twbg_${uid}" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stop-color="${col}" stop-opacity="0.22"/><stop offset="100%" stop-color="${glow}" stop-opacity="0.03"/>
            </linearGradient>
          </defs>
          <path d="M18,10 L265,10 L292,38 L708,38 L735,10 L982,10 L962,24 L744,24 L718,52 L282,52 L256,24 L38,24 Z" fill="url(#twbg_${uid})" stroke="${col}" stroke-opacity="0.55" stroke-width="1.2"/>
          <path d="M0,18 L240,18 L278,54 L722,54 L760,18 L1000,18" fill="none" stroke="url(#tw_${uid})" stroke-width="2.2"/>
          <polygon points="244,30 264,30 274,40 254,40" fill="${col}" fill-opacity="0.65"/>
          <polygon points="756,30 736,30 726,40 746,40" fill="${col}" fill-opacity="0.65"/>
          <rect x="430" y="53" width="140" height="3.5" rx="2" fill="${glow}"/>
        </svg>
        <div style="position:relative;z-index:1;font-weight:800;font-size:${fs}px;letter-spacing:3px;color:${st.textColor || "#F8FAFC"};text-shadow:0 0 14px ${col}88;">${label}</div>
        ${subLabel ? `<div style="position:relative;z-index:1;font-size:9px;letter-spacing:2.4px;color:${col};opacity:0.78;margin-top:1px;">${subLabel}</div>` : ""}
      </div>`;
      return;

    case "title_bar_gold":
      container.innerHTML = `<div style="position:relative;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;overflow:hidden;">
        <svg viewBox="0 0 1000 60" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;">
          <defs>
            <linearGradient id="tg_${uid}" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="${col}" stop-opacity="0"/><stop offset="22%" stop-color="${col}" stop-opacity="0.85"/><stop offset="50%" stop-color="#FFF4D6" stop-opacity="1"/><stop offset="78%" stop-color="${col}" stop-opacity="0.85"/><stop offset="100%" stop-color="${col}" stop-opacity="0"/>
            </linearGradient>
          </defs>
          <path d="M12,48 L280,48 L314,10 L686,10 L720,48 L988,48" fill="none" stroke="url(#tg_${uid})" stroke-width="1.8"/>
          <path d="M292,50 L322,16 L678,16 L708,50 Z" fill="${col}" fill-opacity="0.11" stroke="${col}" stroke-opacity="0.55" stroke-width="1"/>
          <polygon points="500,3 508,10 500,17 492,10" fill="${col}"/>
          <line x1="60" y1="53" x2="940" y2="53" stroke="url(#tg_${uid})" stroke-width="1" stroke-opacity="0.55"/>
        </svg>
        <div style="position:relative;z-index:1;font-weight:700;font-size:${fs}px;letter-spacing:4px;background:linear-gradient(180deg,#FFF7E0 0%,${col} 100%);-webkit-background-clip:text;-webkit-text-fill-color:transparent;filter:drop-shadow(0 0 8px ${col}55);">${label}</div>
      </div>`;
      return;

    case "title_bar_nav": {
      const fmtNow = () => {
        const d = new Date();
        const p = (n) => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      };
      container.innerHTML = `<div style="position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:space-between;padding:0 18px;overflow:hidden;">
        <svg viewBox="0 0 1200 54" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;">
          <defs>
            <linearGradient id="tn_${uid}" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="${col}" stop-opacity="0.28"/><stop offset="40%" stop-color="${col}" stop-opacity="0.06"/><stop offset="100%" stop-color="${glow}" stop-opacity="0.18"/>
            </linearGradient>
          </defs>
          <path d="M0,4 L1200,4 L1200,46 L940,46 L916,52 L284,52 L260,46 L0,46 Z" fill="url(#tn_${uid})" stroke="${col}" stroke-opacity="0.45" stroke-width="1"/>
          <rect x="0" y="6" width="6" height="38" fill="${col}"/>
          <line x1="0" y1="49" x2="1200" y2="49" stroke="${col}" stroke-opacity="0.35" stroke-width="1"/>
          <rect x="340" y="49" width="520" height="2.5" fill="${glow}" fill-opacity="0.8"/>
        </svg>
        <div style="position:relative;z-index:1;display:flex;align-items:center;gap:10px;">
          <span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${col};box-shadow:0 0 10px ${col};transform:rotate(45deg);"></span>
          <span style="font-weight:800;font-size:${fs}px;letter-spacing:2px;color:${st.textColor || "#F8FAFC"};text-shadow:0 0 10px ${col}55;">${label}</span>
          ${subLabel ? `<span style="font-size:10px;letter-spacing:1.4px;color:${col};opacity:0.75;">${subLabel}</span>` : ""}
        </div>
        <div style="position:relative;z-index:1;display:flex;align-items:center;gap:12px;font-family:var(--font-mono,monospace);font-size:12px;color:${st.textColor || col};">
          <span class="bi-deco-nav-clk">${fmtNow()}</span>
        </div>
      </div>`;
      const clkEl = container.querySelector(".bi-deco-nav-clk");
      container._decoTimer = setInterval(() => {
        if (!document.body.contains(container)) {
          clearInterval(container._decoTimer);
          return;
        }
        if (clkEl) clkEl.textContent = fmtNow();
      }, 1000);
      return;
    }

    case "sub_title_bar":
      container.innerHTML = `<div style="position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:space-between;padding:0 12px 0 14px;background:linear-gradient(90deg,${col}26 0%,${col}08 62%,transparent 100%);border-bottom:1px solid ${col}44;">
        <span style="position:absolute;left:0;top:4px;bottom:4px;width:4px;border-radius:2px;background:linear-gradient(180deg,${col},${glow});box-shadow:0 0 8px ${col};"></span>
        <span style="font-weight:700;font-size:${fs}px;letter-spacing:0.6px;color:${st.textColor || "#F1F5F9"};">${label}</span>
        <span style="font-size:10px;letter-spacing:1.6px;font-weight:600;color:${col};opacity:0.72;text-transform:uppercase;">${subLabel || "MONITOR"}</span>
      </div>`;
      return;

    case "sub_title_green":
      container.innerHTML = `<div style="position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:space-between;padding:0 10px 0 18px;border-bottom:1.5px solid ${col}55;background:linear-gradient(90deg,${col}18 0%,transparent 75%);">
        <span style="position:absolute;left:2px;top:6px;bottom:6px;width:3.5px;background:${glow};border-radius:1px;"></span>
        <span style="position:absolute;left:8px;top:6px;bottom:6px;width:3.5px;background:${col};border-radius:1px;box-shadow:0 0 6px ${col};"></span>
        <span style="font-weight:700;font-size:${fs}px;letter-spacing:0.5px;color:${st.textColor || "#ECFDF5"};">${label}</span>
        <span style="display:flex;gap:3px;align-items:center;"><i style="display:inline-block;width:16px;height:3px;background:${glow};"></i><i style="display:inline-block;width:8px;height:3px;background:${col};"></i><i style="display:inline-block;width:4px;height:3px;background:${col}88;"></i></span>
      </div>`;
      return;

    case "border_chamfer":
      container.innerHTML = `<svg viewBox="0 0 360 220" preserveAspectRatio="none" style="width:100%;height:100%;display:block;">
        <defs><linearGradient id="bc_${uid}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="${col}" stop-opacity="0.16"/><stop offset="100%" stop-color="${col}" stop-opacity="0.03"/></linearGradient></defs>
        <polygon points="16,4 116,4 128,12 232,12 244,4 344,4 356,16 356,204 344,216 16,216 4,204 4,16" fill="url(#bc_${uid})" stroke="${col}" stroke-opacity="0.55" stroke-width="1.4"/>
        <path d="M140,8 L220,8" stroke="${glow}" stroke-width="3" stroke-linecap="round"/>
        <path d="M4,34 L4,16 L16,4 L38,4 M322,4 L344,4 L356,16 L356,34 M356,186 L356,204 L344,216 L322,216 M38,216 L16,216 L4,204 L4,186" fill="none" stroke="${col}" stroke-width="2.6"/>
      </svg>`;
      return;

    case "border_gold":
      container.innerHTML = `<svg viewBox="0 0 360 220" preserveAspectRatio="none" style="width:100%;height:100%;display:block;">
        <rect x="4" y="4" width="352" height="212" rx="2" fill="${col}" fill-opacity="0.06" stroke="${col}" stroke-opacity="0.4" stroke-width="1"/>
        <rect x="9" y="9" width="342" height="202" rx="1" fill="none" stroke="${glow}" stroke-opacity="0.22" stroke-width="0.8"/>
        <path d="M4,22 L4,4 L22,4 M338,4 L356,4 L356,22 M356,198 L356,216 L338,216 M22,216 L4,216 L4,198" fill="none" stroke="${col}" stroke-width="2.4"/>
        <polygon points="4,4 11,4 4,11" fill="${col}"/><polygon points="356,4 349,4 356,11" fill="${col}"/>
        <polygon points="356,216 349,216 356,209" fill="${col}"/><polygon points="4,216 11,216 4,209" fill="${col}"/>
      </svg>`;
      return;

    case "border_hud":
      container.innerHTML = `<svg viewBox="0 0 360 220" preserveAspectRatio="none" style="width:100%;height:100%;display:block;">
        <rect x="6" y="10" width="348" height="204" fill="${col}" fill-opacity="0.05" stroke="${col}" stroke-opacity="0.4" stroke-width="1"/>
        <path d="M6,10 L354,10" stroke="${col}" stroke-width="1.8" stroke-dasharray="14 4 4 4"/>
        <path d="M18,4 L18,10 M48,6 L48,10 M78,6 L78,10 M108,4 L108,10 M252,4 L252,10 M282,6 L282,10 M312,6 L312,10 M342,4 L342,10" stroke="${glow}" stroke-width="1.4"/>
        <rect x="2" y="88" width="4" height="44" fill="${col}"/><rect x="354" y="88" width="4" height="44" fill="${col}"/>
        <path d="M6,192 L6,214 L34,214 M326,214 L354,214 L354,192" fill="none" stroke="${col}" stroke-width="2.5"/>
      </svg>`;
      return;

    case "pedestal_3d":
      container.innerHTML = `<svg viewBox="0 0 280 120" preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%;display:block;">
        <defs>
          <radialGradient id="p3_${uid}" cx="50%" cy="55%" r="50%"><stop offset="0%" stop-color="${col}" stop-opacity="0.6"/><stop offset="70%" stop-color="${glow}" stop-opacity="0.18"/><stop offset="100%" stop-color="${col}" stop-opacity="0"/></radialGradient>
        </defs>
        <ellipse cx="140" cy="84" rx="124" ry="28" fill="url(#p3_${uid})"/>
        <ellipse cx="140" cy="82" rx="108" ry="22" fill="${col}" fill-opacity="0.1" stroke="${col}" stroke-opacity="0.65" stroke-width="1.5"/>
        <ellipse cx="140" cy="74" rx="84" ry="16" fill="${glow}" fill-opacity="0.14" stroke="${glow}" stroke-width="1.8"/>
        <ellipse cx="140" cy="70" rx="58" ry="10" fill="none" stroke="#FFFFFF" stroke-opacity="0.55" stroke-width="1" stroke-dasharray="6 4"/>
        <path d="M56,74 L56,82 C56,92 224,92 224,82 L224,74" fill="${col}" fill-opacity="0.16" stroke="${col}" stroke-opacity="0.45"/>
        <line x1="94" y1="62" x2="94" y2="24" stroke="${col}" stroke-opacity="0.45" stroke-dasharray="3 3"/>
        <line x1="140" y1="58" x2="140" y2="14" stroke="${glow}" stroke-opacity="0.65" stroke-dasharray="4 3"/>
        <line x1="186" y1="62" x2="186" y2="26" stroke="${col}" stroke-opacity="0.45" stroke-dasharray="3 3"/>
      </svg>`;
      return;

    case "halo_ring":
      container.innerHTML = `<svg viewBox="0 0 240 240" preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%;display:block;">
        <defs><radialGradient id="hr_${uid}" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="${col}" stop-opacity="0.28"/><stop offset="68%" stop-color="${glow}" stop-opacity="0.08"/><stop offset="100%" stop-color="${col}" stop-opacity="0"/></radialGradient></defs>
        <circle cx="120" cy="120" r="110" fill="url(#hr_${uid})"/>
        <circle cx="120" cy="120" r="102" fill="none" stroke="${col}" stroke-opacity="0.5" stroke-width="1.5" stroke-dasharray="12 6 3 6"/>
        <circle cx="120" cy="120" r="82" fill="none" stroke="${glow}" stroke-opacity="0.75" stroke-width="2.2" stroke-dasharray="36 14"/>
        <circle cx="120" cy="120" r="60" fill="none" stroke="${col}" stroke-opacity="0.4" stroke-width="1" stroke-dasharray="4 4"/>
        <circle cx="120" cy="120" r="10" fill="${col}" fill-opacity="0.45" stroke="${col}" stroke-width="2"/>
      </svg>`;
      return;

    case "status_corner":
      container.innerHTML = `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;gap:6px;padding:0 10px;border:1.5px solid ${col};background:${col}22;color:${col};font-weight:700;font-size:${Math.max(11, Math.min(16, fs))}px;clip-path:polygon(8px 0,100% 0,100% calc(100% - 8px),calc(100% - 8px) 100%,0 100%,0 8px);box-shadow:inset 0 0 12px ${col}33;">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 3L2.5 20h19L12 3z"/><path d="M12 9v5M12 17h.01"/></svg>
        <span>${label}</span>
      </div>`;
      return;

    case "border_glow":
      container.innerHTML = `<div style="width:100%;height:100%;border-radius:8px;border:1.5px solid ${col};box-shadow:inset 0 0 18px ${col}33, 0 0 12px ${col}44;background:${col}0a;"></div>`;
      return;

    case "corner_pulse":
      container.innerHTML = `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;gap:8px;color:${col};font-weight:700;font-size:13px;">
        <span class="bi-pulse-dot" style="width:10px;height:10px;border-radius:50%;background:${col};"></span><span>${label}</span>
      </div>`;
      return;

    default:
      container.innerHTML = `<svg viewBox="0 0 300 200" preserveAspectRatio="none" style="width:100%;height:100%;display:block;">
        <rect x="3" y="3" width="294" height="194" rx="4" fill="${col}" fill-opacity="0.05" stroke="${col}" stroke-opacity="0.35" stroke-width="1"/>
        <path d="M3,24 L3,3 L24,3 M276,3 L297,3 L297,24 M297,176 L297,197 L276,197 M24,197 L3,197 L3,176" fill="none" stroke="${col}" stroke-width="3"/>
      </svg>`;
  }
}

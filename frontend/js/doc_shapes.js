/**
 * Report 文档 30 种标准矢量形状库 + 简繁互转工具（零依赖）
 * 与后端 document_export._render_shape_svg 1:1 几何对齐
 */

export const DOC_SHAPE_GROUPS = [
  {
    group: "线条",
    items: [
      { id: "line", name: "直线", lineOnly: true, defW: 180, defH: 24 },
      { id: "line_arrow", name: "箭头线", lineOnly: true, defW: 180, defH: 26 },
      { id: "line_arrow_both", name: "双向箭头线", lineOnly: true, defW: 180, defH: 26 },
      { id: "elbow_arrow", name: "肘形连接箭", lineOnly: true, defW: 160, defH: 80 },
      { id: "curve", name: "弧形曲线", lineOnly: true, defW: 160, defH: 64 },
    ],
  },
  {
    group: "基本形状",
    items: [
      { id: "rect", name: "矩形", defW: 180, defH: 84 },
      { id: "round_rect", name: "圆角矩形", defW: 180, defH: 84 },
      { id: "ellipse", name: "椭圆 / 圆形", defW: 150, defH: 96 },
      { id: "triangle", name: "等腰三角形", defW: 130, defH: 104 },
      { id: "right_triangle", name: "直角三角形", defW: 130, defH: 104 },
      { id: "diamond", name: "菱形", defW: 140, defH: 96 },
      { id: "parallelogram", name: "平行四边形", defW: 170, defH: 80 },
      { id: "trapezoid", name: "梯形", defW: 170, defH: 80 },
      { id: "hexagon", name: "六边形", defW: 150, defH: 92 },
    ],
  },
  {
    group: "箭头总汇",
    items: [
      { id: "arrow_right", name: "右箭头", defW: 180, defH: 68 },
      { id: "arrow_left", name: "左箭头", defW: 180, defH: 68 },
      { id: "arrow_up", name: "上箭头", defW: 84, defH: 130 },
      { id: "arrow_down", name: "下箭头", defW: 84, defH: 130 },
      { id: "arrow_both", name: "双向箭头", defW: 200, defH: 68 },
      { id: "chevron", name: "燕尾箭头", defW: 180, defH: 68 },
    ],
  },
  {
    group: "流程图与标注",
    items: [
      { id: "flow_terminator", name: "起止端", defW: 160, defH: 64 },
      { id: "flow_process", name: "子流程", defW: 170, defH: 76 },
      { id: "flow_decision", name: "判断菱形", defW: 148, defH: 96 },
      { id: "flow_data", name: "数据输入", defW: 170, defH: 76 },
      { id: "cylinder", name: "数据库圆柱", defW: 116, defH: 116 },
      { id: "callout_bubble", name: "对话标注框", defW: 186, defH: 96 },
    ],
  },
  {
    group: "星与徽章",
    items: [
      { id: "star5", name: "五角星", defW: 110, defH: 110 },
      { id: "star8", name: "八角星", defW: 110, defH: 110 },
      { id: "cross", name: "十字星", defW: 100, defH: 100 },
      { id: "ribbon", name: "双燕尾旗帜", defW: 180, defH: 68 },
    ],
  },
];

export const DOC_SHAPE_FLAT = DOC_SHAPE_GROUPS.flatMap((g) => g.items);

export function getShapeMeta(shapeType) {
  return DOC_SHAPE_FLAT.find((s) => s.id === shapeType) || DOC_SHAPE_FLAT[5];
}

function escSvgText(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 渲染 30 种矢量形状 SVG（支持任意宽高、描边样式、旋转角度与内嵌文字） */
export function renderDocShapeSvg(opts = {}) {
  const stp = String(opts.shapeType || "rect");
  const w = Math.max(20, Number(opts.w || 180));
  const h = Math.max(16, Number(opts.h || opts.height || 76));
  const rawBg = opts.bg === undefined ? "#EFF6FF" : String(opts.bg || "");
  const fill = !rawBg || rawBg === "none" || rawBg === "transparent" ? "none" : rawBg;
  const bStyle = String(opts.borderStyle || "solid");
  const noStroke = bStyle === "none" || Number(opts.borderWidth) === 0 || opts.borderColor === "none" || opts.borderColor === "transparent";
  const stroke = noStroke ? "none" : (opts.borderColor || "#2563EB");
  const sw = noStroke ? 0 : Math.max(1, Number(opts.borderWidth ?? 2));
  const dash = !noStroke && bStyle === "dashed" ? ' stroke-dasharray="6,4"' : !noStroke && bStyle === "dotted" ? ' stroke-dasharray="2,3"' : "";
  const col = opts.color || "#1E3A8A";
  const fsz = Number(opts.fontSize || 13);
  const rot = ((Number(opts.rotate || 0) % 360) + 360) % 360;
  const opacity = opts.opacity != null ? Math.max(0.1, Math.min(1, Number(opts.opacity))) : 1;
  const isThumb = Boolean(opts.thumb);
  const showText = !isThumb && opts.showText !== false;
  const lineOnly = ["line", "line_arrow", "line_arrow_both", "elbow_arrow", "curve"].includes(stp);

  // 在 SVG viewBox="0 0 w h" 内部完成旋转映射，保证任意角度下图形本体与外框/操作栏/缩放手柄严格对齐，绝不溢出
  const isRightAngle = rot === 90 || rot === 270;
  const dw = isRightAngle ? h : w;
  const dh = isRightAngle ? w : h;

  // 描边严格贴合外框边缘，避免内缩形成双重外边框
  const p = isThumb ? 2.5 : Math.max(0.5, sw / 2);
  const iw = Math.max(6, dw - p * 2);
  const ih = Math.max(6, dh - p * 2);
  const cx = dw / 2;
  const cy = dh / 2;
  const bw = dw;
  const bh = dh;

  const mid = `m_${stp}_${Math.round(bw)}_${Math.round(bh)}_${rot}_${String(stroke).replace(/[^a-zA-Z0-9]/g, "")}`;
  let defs = "";
  if (stp === "line_arrow" || stp === "line_arrow_both" || stp === "elbow_arrow") {
    const ms = isThumb ? 6 : 9;
    defs = `<defs>
      <marker id="${mid}" markerWidth="${ms}" markerHeight="${ms}" refX="${ms - 1}" refY="${ms / 2}" orient="auto" markerUnits="userSpaceOnUse">
        <path d="M0,0 L${ms},${ms / 2} L0,${ms} z" fill="${stroke}"/>
      </marker>
      <marker id="${mid}_s" markerWidth="${ms}" markerHeight="${ms}" refX="1" refY="${ms / 2}" orient="auto" markerUnits="userSpaceOnUse">
        <path d="M${ms},0 L0,${ms / 2} L${ms},${ms} z" fill="${stroke}"/>
      </marker>
    </defs>`;
  }

  let body = "";
  const lsw = isThumb ? 1.8 : Math.max(2, sw);
  if (stp === "line") {
    body = `<line x1="${p}" y1="${cy}" x2="${bw - p}" y2="${cy}" stroke="${stroke}" stroke-width="${lsw}"${dash}/>`;
  } else if (stp === "line_arrow") {
    body = `<line x1="${p}" y1="${cy}" x2="${bw - p - 3}" y2="${cy}" stroke="${stroke}" stroke-width="${lsw}"${dash} marker-end="url(#${mid})"/>`;
  } else if (stp === "line_arrow_both") {
    body = `<line x1="${p + 3}" y1="${cy}" x2="${bw - p - 3}" y2="${cy}" stroke="${stroke}" stroke-width="${lsw}"${dash} marker-start="url(#${mid}_s)" marker-end="url(#${mid})"/>`;
  } else if (stp === "elbow_arrow") {
    body = `<polyline points="${p},${p + 2} ${cx},${p + 2} ${cx},${bh - p - 2} ${bw - p - 3},${bh - p - 2}" fill="none" stroke="${stroke}" stroke-width="${lsw}"${dash} marker-end="url(#${mid})"/>`;
  } else if (stp === "curve") {
    body = `<path d="M${p},${bh - p} Q${cx},${p - ih * 0.35} ${bw - p},${p}" fill="none" stroke="${stroke}" stroke-width="${lsw}"${dash}/>`;
  } else if (stp === "round_rect") {
    body = `<rect x="${p}" y="${p}" width="${iw}" height="${ih}" rx="${Math.min(16, ih * 0.28).toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "ellipse") {
    body = `<ellipse cx="${cx}" cy="${cy}" rx="${iw / 2}" ry="${ih / 2}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "triangle") {
    body = `<polygon points="${cx},${p} ${bw - p},${bh - p} ${p},${bh - p}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "right_triangle") {
    body = `<polygon points="${p},${p} ${bw - p},${bh - p} ${p},${bh - p}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "diamond" || stp === "flow_decision") {
    body = `<polygon points="${cx},${p} ${bw - p},${cy} ${cx},${bh - p} ${p},${cy}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "parallelogram" || stp === "flow_data") {
    const off = iw * 0.18;
    body = `<polygon points="${p + off},${p} ${bw - p},${p} ${bw - p - off},${bh - p} ${p},${bh - p}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "trapezoid") {
    const off = iw * 0.16;
    body = `<polygon points="${p + off},${p} ${bw - p - off},${p} ${bw - p},${bh - p} ${p},${bh - p}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "hexagon") {
    const off = iw * 0.2;
    body = `<polygon points="${p + off},${p} ${bw - p - off},${p} ${bw - p},${cy} ${bw - p - off},${bh - p} ${p + off},${bh - p} ${p},${cy}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "arrow_right") {
    body = `<polygon points="${p},${bh * 0.28} ${bw * 0.68},${bh * 0.28} ${bw * 0.68},${p} ${bw - p},${cy} ${bw * 0.68},${bh - p} ${bw * 0.68},${bh * 0.72} ${p},${bh * 0.72}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "arrow_left") {
    body = `<polygon points="${bw - p},${bh * 0.28} ${bw * 0.32},${bh * 0.28} ${bw * 0.32},${p} ${p},${cy} ${bw * 0.32},${bh - p} ${bw * 0.32},${bh * 0.72} ${bw - p},${bh * 0.72}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "arrow_up") {
    body = `<polygon points="${cx},${p} ${bw - p},${bh * 0.38} ${bw * 0.68},${bh * 0.38} ${bw * 0.68},${bh - p} ${bw * 0.32},${bh - p} ${bw * 0.32},${bh * 0.38} ${p},${bh * 0.38}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "arrow_down") {
    body = `<polygon points="${bw * 0.32},${p} ${bw * 0.68},${p} ${bw * 0.68},${bh * 0.62} ${bw - p},${bh * 0.62} ${cx},${bh - p} ${p},${bh * 0.62} ${bw * 0.32},${bh * 0.62}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "arrow_both") {
    body = `<polygon points="${p},${cy} ${bw * 0.22},${p} ${bw * 0.22},${bh * 0.3} ${bw * 0.78},${bh * 0.3} ${bw * 0.78},${p} ${bw - p},${cy} ${bw * 0.78},${bh - p} ${bw * 0.78},${bh * 0.7} ${bw * 0.22},${bh * 0.7} ${bw * 0.22},${bh - p}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "chevron") {
    const off = iw * 0.22;
    body = `<polygon points="${p},${p} ${bw - p - off},${p} ${bw - p},${cy} ${bw - p - off},${bh - p} ${p},${bh - p} ${p + off},${cy}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "flow_terminator") {
    body = `<rect x="${p}" y="${p}" width="${iw}" height="${ih}" rx="${(ih / 2).toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "flow_process") {
    body = `<rect x="${p}" y="${p}" width="${iw}" height="${ih}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>
      <line x1="${p + iw * 0.14}" y1="${p}" x2="${p + iw * 0.14}" y2="${bh - p}" stroke="${stroke}" stroke-width="${sw}"/>
      <line x1="${bw - p - iw * 0.14}" y1="${p}" x2="${bw - p - iw * 0.14}" y2="${bh - p}" stroke="${stroke}" stroke-width="${sw}"/>`;
  } else if (stp === "cylinder") {
    const ry = Math.max(3, ih * 0.17);
    body = `<path d="M${p},${p + ry} A${iw / 2},${ry} 0 0,1 ${bw - p},${p + ry} L${bw - p},${bh - p - ry} A${iw / 2},${ry} 0 0,1 ${p},${bh - p - ry} Z" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>
      <ellipse cx="${cx}" cy="${p + ry}" rx="${iw / 2}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "callout_bubble") {
    const cbh = ih * 0.76;
    const r = Math.min(8, cbh * 0.22);
    body = `<path d="M${p + r},${p} H${bw - p - r} Q${bw - p},${p} ${bw - p},${p + r} V${p + cbh - r} Q${bw - p},${p + cbh} ${bw - p - r},${p + cbh} H${p + iw * 0.36} L${p + iw * 0.18},${bh - p} L${p + iw * 0.22},${p + cbh} H${p + r} Q${p},${p + cbh} ${p},${p + cbh - r} V${p + r} Q${p},${p} ${p + r},${p} Z" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "star5" || stp === "star8") {
    const nPts = stp === "star5" ? 5 : 8;
    const rxO = iw / 2;
    const ryO = ih / 2;
    const rxI = rxO * (nPts === 5 ? 0.42 : 0.56);
    const ryI = ryO * (nPts === 5 ? 0.42 : 0.56);
    const pts = [];
    for (let k = 0; k < nPts * 2; k++) {
      const ang = -Math.PI / 2 + (k * Math.PI) / nPts;
      const rx = k % 2 === 0 ? rxO : rxI;
      const ry = k % 2 === 0 ? ryO : ryI;
      pts.push(`${(cx + rx * Math.cos(ang)).toFixed(1)},${(cy + ry * Math.sin(ang)).toFixed(1)}`);
    }
    body = `<polygon points="${pts.join(" ")}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "cross") {
    const x1 = p + iw * 0.33, x2 = p + iw * 0.67;
    const y1 = p + ih * 0.33, y2 = p + ih * 0.67;
    body = `<polygon points="${x1},${p} ${x2},${p} ${x2},${y1} ${bw - p},${y1} ${bw - p},${y2} ${x2},${y2} ${x2},${bh - p} ${x1},${bh - p} ${x1},${y2} ${p},${y2} ${p},${y1} ${x1},${y1}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else if (stp === "ribbon") {
    body = `<polygon points="${p},${p} ${bw - p - iw * 0.08},${p} ${bw - p},${cy} ${bw - p - iw * 0.08},${bh - p} ${p},${bh - p} ${p + iw * 0.08},${cy}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  } else {
    body = `<rect x="${p}" y="${p}" width="${iw}" height="${ih}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}/>`;
  }

  // 在 viewBox 内通过 <g transform> 完成旋转（0/90/180/270 满铺无损，任意角度自动内切防出界）
  let shapeGroup = body;
  if (rot !== 0) {
    let sc = 1;
    if (rot % 90 !== 0) {
      const rad = (rot * Math.PI) / 180;
      const cos = Math.abs(Math.cos(rad));
      const sin = Math.abs(Math.sin(rad));
      sc = Math.min(w / (bw * cos + bh * sin), h / (bw * sin + bh * cos));
    }
    const scPart = sc < 0.999 ? ` scale(${sc.toFixed(4)})` : "";
    shapeGroup = `<g transform="translate(${(w / 2).toFixed(2)}, ${(h / 2).toFixed(2)}) rotate(${rot})${scPart} translate(${(-bw / 2).toFixed(2)}, ${(-bh / 2).toFixed(2)})">${body}</g>`;
  }

  const textSvg =
    showText && !lineOnly && opts.text
      ? `<text x="${w / 2}" y="${h / 2 + fsz * 0.35}" text-anchor="middle" font-size="${fsz}" font-weight="600" fill="${col}">${escSvgText(opts.text)}</text>`
      : "";
  const opStyle = opacity < 1 ? `opacity:${opacity};` : "";
  const sizeAttr = isThumb ? `width="${w}" height="${h}"` : `class="doc-shape-svg" width="100%" height="100%" preserveAspectRatio="none"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" ${sizeAttr} viewBox="0 0 ${w} ${h}" style="display:block;width:100%;height:100%;${opStyle}">${defs}${shapeGroup}${textSvg}</svg>`;
}

/** 生成 30 种形状分类可视化宫格 HTML（点击任意图标立即进入鼠标跟踪自由绘制模式） */
export function buildShapePickerHtml() {
  return DOC_SHAPE_GROUPS.map(
    (g) => `
      <div class="doc-shape-cat-title">${g.group}（${g.items.length}）</div>
      <div class="doc-shape-grid">
        ${g.items
          .map(
            (it) =>
              `<button type="button" class="doc-shape-tile" data-pop-draw-shape="${it.id}" title="${it.name}（点击后在页面拖动绘制）">${renderDocShapeSvg({
                shapeType: it.id,
                w: 34,
                h: 22,
                borderWidth: 1.4,
                bg: "#EFF6FF",
                borderColor: "#2563EB",
                thumb: true,
              })}</button>`
          )
          .join("")}
      </div>`
  ).join("");
}

// 高频文档简体 <-> 繁体互转映射（零外部依赖）
const _S = "万与专业丛东丝丢两严丧个丰临为丽举么义乌乐乔习乡书买乱争于亏云亚产亩亲亵亿仅从仑仓仪们价众优伙会伞伟传伤伦伪伯伴伸似但位低住体何余佛作你佣佩佳使例供依侠侣侦侧侨侬侮侯侵便促俄俊俏俐俗俘保信修俯俱俾倍倒候倚借倦债值倾假伟偏做停健偶偷偿储催傲傻像僚僧僵儒儿允元充兆先光克免兑党兰关兴兹养兽内冈册再写军农冠冬冰冲决况冷净凄准凉凌减凑凝几凡凤凭凯凳凶凸凹出击函凿刀分切刊刑划列刘则刚创初删判利别刮到制刷券刹刺刻剂削前剑剔剖剥剧剩剪副割剽劝办功加务动助努励劲劳势勃勇勉勋勒勤勾匀包匆化北匙匹区医匿十千升午半华协单卖南博占卡卢卫印危即却卷厂厅历厉压厌厕厢厦厨去县参又双反发叔取受变叙叠口古另只叫召叮可台史右叶号司叹叼叽吁吃各合吉吊同名后吐向吓吕吗君吝吞吟吠否吧吨吩含听启吴吸吹吻吼呀呆呈告呐员呜呢周味呵呼命和咀咏咆咋和咎咏咨咬咯咱咳咸咽哀品哄哆哇哈响哎哑哗哟哥哦哨哩哪哭哮哲哺哼唁唆唇唉唐唤唬售唯唱唾商啊问启啪啡啥啦啪喀喂善喇喉喊喘喜喝喧喻丧吃乔单嗅呛啬吗嗓嗔嗜嗡嗣嗤嗷呕啧嘛器噪噬严嚼囊回因团园困围固国图圆圈圣在场坏块坚坛坝坞坟坠坡坦坪垂型垒垫垦埋城域埠培基堂堆堕堡堤堪报场块塑塔涂塘塞填尘境墓墙增墨壁压坏垄壮声处备复夏夕外多夜够大天太夫央失头夷夸夹夺奖套奥女奶奸好如妇妈妖妙妥妨妮妹妻姆姊始姐姑姓委姿威娃娄娇娘娜娟娩娶婉婚婴婶媒嫁嫌嫩子孔孕字存孙孝孟季孤学孩孪宁宅宇守安宋完宏宗官宙定宛宜宝实宠审客宣室宪宫害宴宵家容宽宾宿寂寄密富寒寓察寡寝寥实宁审写宽宠宝将专尊寻对导小少尔尖尘尚尝尤尧就尸尺尼尽尾局层居屈届屋屏屑展属屠屡履山岁岂岗岛岩岭岳岸峡峰崇崎崖崩崭嵌巅川州巡工左巧巨巩巫差己已巴巷币市布帅师希帐帕帖帘帝带帧席帮常帽幅幕干平年并幸幻幼广庄庆床序库应底店庙府庞废度座庭庵康庸廉廊廓延廷建开异弃弄弊式引张弥弦弯弱弹强归当录形彩彬彭影彻彼往征径待很律徐徒得徘徙御复微德徽心必忆忌忍志忘忙忠忧快忱念忽态怀怒怕怖思怠急怨总怼恋恳恶恼悄悉悔悟悠患悦您悬悯悲悼情惊惑惜惠惩惫惭惯惰想惹愁愈愉意愚爱感愧慈态慎慕慢慧慨慰慷憋憎怜凭忆应怀态总恋恳恶恼悬悯惊惠惩惫惭惯愈愉意愚爱感愧慈慎慕慢慧慨慰慷憋憎怜凭成我戒战戏户房所扁扇手才扎扑扒打扔托扛扣执扩扫扬扭扮扯扰扳扶批找承技抄把抑抓投抖抗折抚抛抢护报披抬抱抵抹抽担拆拉拌拍拒拓拔拖拘招拜拟拢拣拥拦拧拨择括拭拯拱拳拴拷拼拾拿持挂指按挑挖挚挪振挺挽挟捆捉捕损捡换捣捧据捶捷捻掀掂授掉掌排掖掘掠探接控推掩措掷掸掺揉描提插揖扬换握揣揩揪揭援揽搀搁搂搅搏搜搞搬搭携摄摆摇摊摔摘摧摩摸撑撒撕撞撤撩撬播撮撰撵撼擂擅操擎擒担据挤擦拟搁掷扩摆扰攀拢拦攘搀携摄攒摊搅揽支收改攻放政故效敌敏救教敛敝敞敢散敦敬数敲整敷文斋斑斗料斜斤斥断斯新方施旁旅旋族旗无既日旦旧旨早旬旭时旺昂昆昌明昏易昔星映春昧昨昭是显晃晋晒晓晕晚晨普景晰晴晶智暂暑暖暗暮暴旷曦曲更书曼曾替最会月有朋服朗望朝期木未末本术朱朴机杀杂权杆李材村杖杜束条来杨杭杯杰松板极构析枕林果枝枪枫枯架枷柏某染柔柜查柬柯柱柳柴标栈栋栏树栖栗校株样核根格栽桂桃框案桌桐桑桓桥桶梁梅梓梗梢梦梧梨梭梯械梳检棉棋棍棒棕棘棚棠森棱棵棺椅植椎椒椭椰杨枫楚楞业极楷楼概榆榈槽模横樱橡橱欢欣欧欲欺款歉歌正此步武歧歪岁历归歹死歼殁残陨殇殊殉殖殴段殿毁母每毒比毕毛毫氏民气氢氧氮氯水永汁求汇汉汗汝江池污汤汪汽沃沈沉沐沙沟没沧沪沫沮河沸油治沼沾沿泄泉泊法泛泡波泣泥注泪泰泳泽泻洋洗洛洞津洪洲活洼洽派流浅浆浇测济浏浑浓浙浚浦浩浪浮浴海浸涂消涉涌涕涛涝涟涡涣涤润涧涨涩涯液涵涸淀淄渐渔渗渡渣温港渴游渺湃湖湘湛湾湿溃溅湾滚满滤滥滨滩滴漂漆漏演漠漫漱涨渐浆泼洁潘潜润潭潮溃澄澈澎澜澡泽澳激濒瀑灌火灭灯灰灵灶灸灾灿炉炊炎炒炕炫炭炮炸点炼炽烂烈烘烤烦烧热焦焰然煌煎煞煤照煮熄熊熏熔熙熟燃燕燥爆爬爱父爷爸爽片版牌牙牛牡牢牧物牲牵特牺犀犬犯状犹狂狐狗狠独狭狮狱狼猎猛猜猪猫献猴玄率玉王玛玩玫环现玲玻珊珍珠班现球理琉琐琢琳琴琼瑞瑟瑰瑶璃瓜瓢瓣瓦瓶瓷甘甚甜生甥产用田由甲申电男甸画畅界畏留畜略番疆疏疑疗疫疯疲疼疾症病痊痕痛痢痪痰痴痹瘟瘤瘦瘩瘪瘫瘾癌登白百的皆皇皮皱盆盈益盏盐监盒盔盖盘盛盟目盲直相盾省眉看真眠眼着睁睡督睛睦瞎瞒瞧瞪瞬瞳瞻矛矫矢知短矮石矿码砂砌砍研砖砚破砾础硕硅硝硫硬确硼碑碎碗碘碟碧碰碳碱磁磨磷礁示礼社祖祝神祥票祭禁禄禅祸福离秀私秋种科秒秘租秤秦秩积称移稀程稍税稚稳稻稿稼稽穆穴究穷空穿突窃窄窍窑窗窝立竖站竞竟章童竭端竹竿笔笋筑筒答策筛筝筹签简算管箭箱篇篮篱簿籍米类粉粒粗粘粮粹精糊糕糖糟系素索紧紫累繁纠红纤约级纪纬纯纱纲纳纵纷纸纹纺纽线练组绅细织终绊绍经结绕绘给绚络绝绞统绢绣继绩绪续绰绳维绵绷综绿缀缅缆缉缓缔缕编缘缚缝缠缩缴网罗罚罢罩罪置署羊美羞群羹羽翁翅翌习翘翻老考者耐耕耗耳耸耻耽聊聋职联聘聚聪肃肆肉肖肚肝肠股肢肤肥肩肯育肺肾肿胀胁胃胆背胎胖脉脊脏脑脓脚脱脸脾腊腐腕腥腮腰腹腾腿膏膜膝胶膨腻膳臂臣临自臭至致舍舒舞舟航般舰舱良艰色艳艺艾节芒芦芬芭花芳芹芽苇苍苏苑苔苗苛若苦英茂范茄茅茎茧茶草荒荣药荷莉莎莫莱莲获菜菠菲萌萍萎萝营萧萨落著葛葡董葬葱葵蒋蒙蒜蒸蓄蓉蓝蓬蔑蔓蔬蔽蕉蕊蕴蕾薄薪薯藏藤藻虎虑虚虫虹虽虾蚀蚁蚂蚊蚕蛋蛙蛛蛮蜂蜗蜡蝇蝉蟹蠢血行街衡衣补表衫衰衷袋袍袖袜被袭裁裂装裕裙裤裳西要覆见观规视览觉角解触言誉誓警计认讨让训议讯记讲讳讶许论讼讽设访诀证评诅识诈诉诊词译试诗诚话诞询该详语误说请诸诺读课谁调谅谈谊谋谍谎谐谓谚谜谢谣谦谨谬谭谱谷豆象豪貌贝贞负贡财责贤败账货质贩贪贫贬购贮贯贱贴贵贷贸费贺贼贾贿赁赂资赊赋赌赎赏赐赔赖赘赚赛赞赠赢赤赫走赵赶起超越趋趣足跃跋跌跑距跟跨跪路跳践踏踢踩踪蹄蹈躁身躯躲躺车轧轨轩转轮软轰轻载轿较辅辆辈辉辑输辐辨辩辫辰辱边辽达迁迅过迈迎运近返还这进远违连迟追退送适逃选逊透逐递途通逛逝速造逢连逮周进逸逻逼遇遍道遗遭遮遵避邀邓那邦邪邮邻郁郎郑部郭都配酒酌酥酪酬酵酷酸酿醉醒采释里重野量金针钉釜鉴针钓钟钢钦钩钮钱钳钻钾铁铃铅铆铜铝铡铣铭铬铲银铸铺链销锁锄锅锈锋锌锐错锚锡锣锤锦锭键锯锰错锻镀镇镜镰长门闪闭问闯闰闲间闷闸闹闻阀阁阅阉阎阐阔队防阳阴阵阶阻阿附际陆陈陋陌降限陕陛院除险陪陵陶陷隅隆随隐隔障难雄雅集雇雕雨雪雯雷雹雾需震霉霍露霸青靖静非靠面革靴鞋鞍鞭韦韧韩音韵页顶项顺须顽顾顿颁颂预颅领颇颈颊频颗题颜额风飘飙飞食饥饭饮饰饱饲饶饺饼饿馆馈馋馏馒首香马驱驳驴驶驻驼驾骂骄验骏骑骗骚骤骨高鬓斗闹郁鬼魁魂魔鱼鲁鲜鲤鲸鸟鸡鸣鸦鸭鸿鹅鹤鹰鹿麦麻黄黎黑默鼓鼠鼻齐齿龄龙龟";
const _T = "萬與專業叢東絲丟兩嚴喪個豐臨為麗舉麼義烏樂喬習鄉書買亂爭於虧雲亞產畝親褻億僅從侖倉儀們價眾優夥會傘偉傳傷倫偽伯伴伸似但位低住體何餘佛作你傭佩佳使例供依俠侶偵側僑儂侮侯侵便促俄俊俏俐俗俘保信修俯俱俾倍倒候倚借倦債值傾假偉偏做停健偶偷償儲催傲傻像僚僧僵儒兒允元充兆先光克免兌黨蘭關興茲養獸內岡冊再寫軍農冠冬冰沖決況冷淨淒準涼凌減湊凝幾凡鳳憑凱凳凶凸凹出擊函鑿刀分切刊刑劃列劉則剛創初刪判利別刮到制刷券剎刺刻劑削前劍剔剖剝劇剩剪副割剽勸辦功加務動助努勵勁勞勢勃勇勉勳勒勤勾勻包匆化北匙匹區醫匿十千升午半華協單賣南博占卡盧衛印危即卻卷廠廳歷厲壓厭廁廂廈廚去縣參又雙反發叔取受變敘疊口古另只叫召叮可臺史右葉號司歎叼嘰籲吃各合吉吊同名後吐向嚇呂嗎君吝吞吟吠否吧噸吩含聽啟吳吸吹吻吼呀呆呈告吶員嗚呢周味呵呼命和咀詠咆咋和咎詠咨咬咯咱咳咸咽哀品哄哆哇哈響哎啞嘩喲哥哦哨哩哪哭哮哲哺哼唁唆唇唉唐喚唬售唯唱唾商啊問啟啪啡啥啦啪喀喂善喇喉喊喘喜喝喧喻喪吃喬單嗅嗆嗇嗎嗓嗔嗜嗡嗣嗤嗷嘔嘖嘛器噪噬嚴嚼囊回因團園困圍固國圖圓圈聖在場壞塊堅壇壩塢墳墜坡坦坪垂型壘墊墾埋城域埠培基堂堆墮堡堤堪報場塊塑塔塗塘塞填塵境墓牆增墨壁壓壞壟壯聲處備復夏夕外多夜夠大天太夫央失頭夷誇夾奪獎套奧女奶奸好如婦媽妖妙妥妨妮妹妻姆姊始姐姑姓委姿威娃婁嬌娘娜娟娩娶婉婚嬰嬸媒嫁嫌嫩子孔孕字存孫孝孟季孤學孩孿寧宅宇守安宋完宏宗官宙定宛宜寶實寵審客宣室憲宮害宴宵家容寬賓宿寂寄密富寒寓察寡寢寥實寧審寫寬寵寶將專尊尋對導小少爾尖塵尚嘗尤堯就屍尺尼盡尾局層居屈屆屋屏屑展屬屠屢履山歲豈崗島岩嶺嶽岸峽峰崇崎崖崩嶄嵌巔川州巡工左巧巨鞏巫差己已巴巷幣市布帥師希帳帕帖簾帝帶幀席幫常帽幅幕干平年並幸幻幼廣莊慶床序庫應底店廟府龐廢度座庭庵康庸廉廊廓延廷建開異棄弄弊式引張彌弦彎弱彈強歸當錄形彩彬彭影徹彼往征徑待很律徐徒得徘徙禦復微德徽心必憶忌忍志忘忙忠憂快忱念忽態懷怒怕怖思怠急怨總懟戀懇惡惱悄悉悔悟悠患悅您懸憫悲悼情驚惑惜惠懲憊慚慣惰想惹愁愈愉意愚愛感愧慈態慎慕慢慧慨慰慷憋憎憐憑憶應懷態總戀懇惡惱懸憫驚惠懲憊慚慣愈愉意愚愛感愧慈慎慕慢慧慨慰慷憋憎憐憑成我戒戰戲戶房所扁扇手才扎撲扒打扔托扛扣執擴掃揚扭扮扯擾扳扶批找承技抄把抑抓投抖抗折撫拋搶護報披抬抱抵抹抽擔拆拉拌拍拒拓拔拖拘招拜擬攏揀擁攔擰撥擇括拭拯拱拳拴拷拼拾拿持掛指按挑挖摯挪振挺挽挾捆捉捕損撿換搗捧據捶捷捻掀掂授掉掌排掖掘掠探接控推掩措擲撣摻揉描提插揖揚換握揣揩揪揭援攬攙擱摟攪搏搜搞搬搭攜攝擺搖攤摔摘摧摩摸撐撒撕撞撤撩撬播撮撰攆撼擂擅操擎擒擔據擠擦擬擱擲擴擺擾攀攏攔攘攙攜攝攢攤攪攬支收改攻放政故效敵敏救教斂敞敢散敦敬數敲整敷文齋斑鬥料斜斤斥斷斯新方施旁旅旋族旗無既日旦舊旨早旬旭時旺昂昆昌明昏易昔星映春昧昨昭是顯晃晉曬曉暈晚晨普景晰晴晶智暫暑暖暗暮暴曠曦曲更書曼曾替最會月有朋服朗望朝期木未末本術朱朴機殺雜權杆李材村杖杜束條來楊杭杯傑松板極構析枕林果枝槍楓枯架枷柏某染柔櫃查柬柯柱柳柴標棧棟欄樹棲栗校株樣核根格栽桂桃框案桌桐桑桓橋桶梁梅梓梗梢夢梧梨梭梯械梳檢棉棋棍棒棕棘棚棠森棱棺椅植椎椒橢椰楊楓楚楞業極楷樓概榆櫚槽模橫櫻橡櫥歡欣歐欲欺款歉歌正此步武歧歪歲歷歸歹死殲歿殘隕殤殊殉殖毆段殿毀母每毒比畢毛毫氏民氣氫氧氮氯水永汁求匯漢汗汝江池污湯汪汽沃沈沉沐沙溝沒滄滬沫沮河沸油治沼沾沿泄泉泊法泛泡波泣泥注淚泰泳澤瀉洋洗洛洞津洪洲活窪洽派流淺漿澆測濟瀏渾濃浙浚浦浩浪浮浴海浸塗消涉湧涕濤澇漣渦渙滌潤澗漲澀涯液涵涸澱淄漸漁滲渡渣溫港渴遊渺湃湖湘湛灣濕潰濺灣滾滿濾濫濱灘滴漂漆漏演漠漫漱漲漸漿潑潔潘潛潤潭潮潰澄澈澎瀾澡澤澳激瀕瀑灌火滅燈灰靈灶灸災燦爐炊炎炒炕炫炭炮炸點煉熾爛烈烘烤煩燒熱焦焰然煌煎煞煤照煮熄熊熏熔熙熟燃燕燥爆爬愛父爺爸爽片版牌牙牛牡牢牧物牲牽特犧犀犬犯狀猶狂狐狗狠獨狹獅獄狼獵猛猜豬貓獻猴玄率玉王瑪玩玫環現玲玻珊珍珠班現球理琉瑣琢琳琴瓊瑞瑟瑰瑤璃瓜瓢瓣瓦瓶瓷甘甚甜生甥產用田由甲申電男甸畫暢界畏留畜略番疆疏疑療疫瘋疲疼疾症病痊痕痛痢瘓痰癡痺瘟瘤瘦瘩癟癱癮癌登白百的皆皇皮皺盆盈益盞鹽監盒盔蓋盤盛盟目盲直相盾省眉看真眠眼著睜睡督睛睦瞎瞞瞧瞪瞬瞳瞻矛矯矢知短矮石礦碼砂砌砍研磚硯破礫礎碩硅硝硫硬確硼碑碎碗碘碟碧碰碳鹼磁磨磷礁示禮社祖祝神祥票祭禁祿禪禍福離秀私秋種科秒秘租秤秦秩積稱移稀程稍稅稚穩稻稿稼稽穆穴究窮空穿突竊窄竅窯窗窩立豎站競竟章童竭端竹竿筆筍築筒答策篩箏籌簽簡算管箭箱篇籃籬簿籍米類粉粒粗粘糧粹精糊糕糖糟系素索緊紫累繁糾紅纖約級紀緯純紗綱納縱紛紙紋紡紐線練組紳細織終絆紹經結繞繪給絢絡絕絞統絹繡繼績緒續綽繩維綿繃綜綠綴緬纜緝緩締縷編緣縛縫纏縮繳網羅罰罷罩罪置署羊美羞群羹羽翁翅翌習翹翻老考者耐耕耗耳聳恥耽聊聾職聯聘聚聰肅肆肉肖肚肝腸股肢膚肥肩肯育肺腎腫脹脅胃膽背胎胖脈脊臟腦膿腳脫臉脾臘腐腕腥腮腰腹騰腿膏膜膝膠膨膩膳臂臣臨自臭至致舍舒舞舟航般艦艙良艱色豔藝艾節芒蘆芬芭花芳芹芽葦蒼蘇苑苔苗苛若苦英茂范茄茅莖繭茶草荒榮藥荷莉莎莫萊蓮獲菜菠菲萌萍萎蘿營蕭薩落著葛葡董葬蔥葵蔣蒙蒜蒸蓄蓉藍蓬蔑蔓蔬蔽蕉蕊蘊蕾薄薪薯藏藤藻虎慮虛蟲虹雖蝦蝕蟻螞蚊蠶蛋蛙蛛蠻蜂蝸蠟蠅蟬蟹蠢血行街衡衣補表衫衰衷袋袍袖襪被襲裁裂裝裕裙褲裳西要覆見觀規視覽覺角解觸言譽誓警計認討讓訓議訊記講諱訝許論訟諷設訪訣證評詛識詐訴診詞譯試詩誠話誕詢該詳語誤說請諸諾讀課誰調諒談誼謀諜謊諧謂諺謎謝謠謙謹謬譚譜谷豆象豪貌貝貞負貢財責賢敗賬貨質販貪貧貶購貯貫賤貼貴貸貿費賀賊賈賄賃賂資賒賦賭贖賞賜賠賴贅賺賽贊贈贏赤赫走趙趕起超越趨趣足躍跋跌跑距跟跨跪路跳踐踏踢踩蹤蹄蹈躁身軀躲躺車軋軌軒轉輪軟轟輕載轎較輔輛輩輝輯輸輻辨辯辮辰辱邊遼達遷迅過邁迎運近返還這進遠違連遲追退送適逃選遜透逐遞途通逛逝速造逢連逮周進逸邏逼遇遍道遺遭遮遵避邀鄧那邦邪郵鄰鬱郎鄭部郭都配酒酌酥酪酬酵酷酸釀醉醒采釋里重野量金針釘釜鑒針釣鐘鋼欽鉤鈕錢鉗鑽鉀鐵鈴鉛鉚銅鋁鍘銑銘鉻鏟銀鑄鋪鏈銷鎖鋤鍋鏽鋒鋅銳錯錨錫鑼錘錦錠鍵鋸錳錯鍛鍍鎮鏡鐮長門閃閉問闖閏閒間悶閘鬧聞閥閣閱閹閻闡闊隊防陽陰陣階阻阿附際陸陳陋陌降限陝陛院除險陪陵陶陷隅隆隨隱隔障難雄雅集雇雕雨雪雯雷雹霧需震黴霍露霸青靖靜非靠面革靴鞋鞍鞭韋韌韓音韻頁頂項順須頑顧頓頒頌預顱領頗頸頰頻顆題顏額風飄飆飛食飢飯飲飾飽飼饒餃餅餓館饋饞餾饅首香馬驅駁驢駛駐駝駕罵驕驗駿騎騙騷驟骨高鬢鬥鬧鬱鬼魁魂魔魚魯鮮鯉鯨鳥雞鳴鴉鴨鴻鵝鶴鷹鹿麥麻黃黎黑默鼓鼠鼻齊齒齡龍龜";

const _S2T = new Map();
const _T2S = new Map();
for (let i = 0; i < Math.min(_S.length, _T.length); i++) {
  if (_S[i] !== _T[i]) {
    if (!_S2T.has(_S[i])) _S2T.set(_S[i], _T[i]);
    if (!_T2S.has(_T[i])) _T2S.set(_T[i], _S[i]);
  }
}

export function convertChineseScript(text, toTraditional = true) {
  const mp = toTraditional ? _S2T : _T2S;
  let out = "";
  for (const ch of String(text || "")) out += mp.get(ch) || ch;
  return out;
}

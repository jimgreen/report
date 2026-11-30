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

// 高频办公/公文/财务/技术文档简体 <-> 繁体严格成对映射（每 2 字符为一对 [简,繁]，永绝错位偏移）
const _S2T_PAIRS =
  "万萬与與专專业業丛叢东東丝絲丢丟两兩严嚴丧喪个個丰豐临臨为為丽麗举舉么麼义義乌烏乐樂乔喬习習乡鄉书書买買乱亂争爭于於亏虧云雲亚亞产產亩畝亲親亿億仅僅从從仑侖仓倉仪儀们們价價众眾优優伙夥会會伞傘伟偉传傳伤傷伦倫伪偽体體余餘佣傭侠俠侣侶侦偵侧側侨僑俭儉债債倾傾偿償储儲儿兒兑兌党黨兰蘭关關兴興养養兽獸内內冈岡册冊写寫军軍农農冠冠冲沖决決况況净淨凄淒准準凉涼减減凑湊几幾凤鳳凭憑凯凱击擊函函凿鑿划劃列列刘劉则則刚剛创創删刪别別刮刮制製刹剎刺刺刻刻剂劑削削剑劍剥剝剧劇剩剩剪剪副副割割劝勸办辦功功加加务務动動助助努努励勵劲勁劳勞势勢勃勃勇勇勉勉勋勳勒勒勤勤匀勻区區医醫华華协協单單卖賣南南博博卢盧卫衛印印危危即即却卻卷卷厂廠厅廳历歷厉厲压壓厌厭厕廁厢廂厦廈厨廚县縣参參双雙发發变變叙敘叠疊只只叫叫台臺叶葉号號司司叹歎听聽启啟吴吳员員鸣鳴咏詠哑啞响響唤喚商商问問善善喜喜严嚴囊囊团團园園困困围圍固固国國图圖圆圓圈圈圣聖场場坏壞块塊坚堅坛壇坝壩坠墜坡坡垒壘垫墊垦墾埋埋城城域域培培基基堂堂堆堆堡堡堤堤报報塑塑塔塔涂塗塘塘塞塞填填尘塵境境墓墓墙牆增增墨墨壁壁壮壯声聲处處备備复復够夠头頭夸誇夹夾夺奪奖獎奥奧妇婦妈媽妖妖妙妙妥妥妻妻姐姐姑姑姓姓委委姿姿威威娇嬌娘娘婚婚婴嬰媒媒嫁嫁嫩嫩孕孕孙孫学學孩孩宁寧实實宠寵审審宪憲宫宮宽寬宾賓宿宿寄寄密密富富寒寒察察寝寢将將专專尊尊寻尋对對导導尔爾尘塵尝嘗尧堯尽盡层層居居屈屈届屆屋屋屏屏展展属屬履履岁歲岂豈岗崗岛島岩岩岭嶺岳嶽岸岸峡峽峰峰崇崇崖崖崩崩崭嶄巅巔川川州州巡巡巩鞏币幣帅帥师師帐帳帘簾带帶帧幀席席帮幫常常幅幅幕幕广廣庄莊庆慶床床序序库庫应應底底店店庙廟府府庞龐废廢度度座座庭庭康康廉廉廊廊延延建建开開异異弃棄弊弊张張弥彌弦弦弯彎弱弱弹彈强強归歸当當录錄影影彻徹征徵径徑待待律律徒徒得得复復微微德德忆憶忌忌忍忍志志忘忘忙忙忠忠忧憂快快念念态態怀懷怒怒怕怕思思急急怨怨总總恋戀恳懇恶惡恼惱悄悄悉悉悔悔悟悟悠悠患患悦悅悬懸悯憫悲悲悼悼情情惊驚惑惑惜惜惠惠惩懲惫憊惭慚惯慣惰惰想想惹惹愁愁愈愈愉愉意意愚愚爱愛感感愧愧慈慈慎慎慕慕慢慢慧慧慨慨慰慰慷慷憎憎怜憐凭憑戒戒战戰戏戲户戶房房所所扁扁扇扇扑撲扒扒托托扛扛扣扣执執扩擴扫掃扬揚扭扭扮扮扯扯扰擾扳扳扶扶批批找找承承技技抄抄把把抑抑抓抓投投抖抖抗抗折折抚撫抛拋抢搶护護报報披披抬抬抱抱抵抵抹抹抽抽担擔拆拆拉拉拌拌拍拍拒拒拓拓拔拔拖拖拘拘招招拜拜拟擬拢攏拣揀拥擁拦攔拧擰拨撥择擇括括拭拭拯拯拱拱拳拳拷拷拼拼拾拾拿拿持持挂挂指指按按挑挑挖挖挚摯挪挪振振挺挺挽挽挟挾捆捆捉捉捕捕损損捡撿换換捣搗捧捧据據捶捶捷捷授授掉掉掌掌排排掘掘掠掠探探接接控控推推掩掩措措掷擲揉揉描描提提插插握握揭揭援援揽攬搁擱搅攪搏搏搜搜搞搞搬搬搭搭携攜摄攝摆擺摇搖摊攤摔摔摘摘摧摧摩摩摸摸撑撐撒撒撕撕撞撞撤撤撬撬播播撰撰撼撼擅擅操操擎擎擒擒挤擠擦擦攀攀攘攘支支收收改改攻攻放放政政故故效效敌敵敏敏救救教教敛斂敞敞敢敢散散敦敦敬敬数數敲敲整整敷敷斋齋斑斑斗鬥料料斜斜斥斥断斷斯斯新新施施旁旁旅旅旋旋族族旗旗无無既既旧舊早早旬旬旭旭时時旺旺昂昂昌昌明明昏昏易易昔昔星星映映春春昨昨昭昭是是显顯晃晃晋晉晒曬晓曉晕暈晚晚晨晨普普景景晰晰晴晴晶晶智智暂暫暑暑暖暖暗暗暮暮暴暴旷曠曦曦书書曾曾替替最最会會朋朋服服朗朗望望朝朝期期术術机機杀殺杂雜权權杆杆李李材材村村杖杖杜杜束束条條来來杨楊杯杯杰傑松松板板极極构構析析林林果果枝枝枪槍枫楓枯枯架架柏柏染染柔柔柜櫃查查柱柱柳柳柴柴标標栈棧栋棟栏欄树樹栖棲栗栗校校株株样樣核核根根格格栽栽桂桂桃桃框框案案桌桌桐桐桥橋桶桶梁梁梅梅梢梢梦夢梧梧梨梨梯梯械械梳梳检檢棉棉棋棋棍棍棒棒棚棚森森棱棱椅椅植植椭橢楼樓概概槽槽模模横橫樱櫻橡橡橱櫥欢歡欣欣欧歐欲欲欺欺款款歉歉歌歌步步武武歧歧岁歲历歷归歸死死歼殲残殘陨隕殊殊殉殉殖殖殴毆段段殿殿毁毀毒毒毕畢毫毫气氣氢氫氧氧氮氮氯氯永永求求汇匯汉漢江江池池污污汤湯汽汽沈沈沉沉沐沐沙沙沟溝没沒沧滄沪滬沸沸油油治治沼沼沾沾沿沿泄泄泉泉泊泊法法泛泛泡泡波波泣泣泥泥注注泪淚泰泰泳泳泽澤泻瀉洋洋洗洗洛洛洞洞津津洪洪洲洲活活洼窪洽洽派派流流浅淺浆漿浇澆测測济濟浑渾浓濃浙浙浦浦浩浩浪浪浮浮浴浴海海浸浸涂塗消消涉涉涌湧涛濤涝澇涡渦涣渙涤滌润潤涧澗涨漲涩澀涯涯液液涵涵淀澱渐漸渔漁渗滲渡渡渣渣温溫港港渴渴游遊湖湖湘湘湛湛湾灣湿濕溃潰溅濺滚滾满滿滤濾滥濫滨濱滩灘滴滴漂漂漆漆漏漏演演漠漠漫漫洁潔潜潛潭潭潮潮澄澄澈澈澎澎澜瀾澡澡澳澳激激濒瀕瀑瀑灌灌灭滅灯燈灰灰灵靈灶灶灾災灿燦炉爐炊炊炎炎炒炒炭炭炮炮炸炸点點炼煉炽熾烂爛烈烈烘烘烤烤烦煩烧燒热熱焦焦焰焰然然煤煤照照煮煮熄熄熊熊熏熏熔熔熟熟燃燃燕燕燥燥爆爆爬爬爱愛父父爷爷爽爽版版牌牌牛牛牢牢牧牧物物牲牲牵牽特特牺犧犬犬犯犯状狀犹猶狂狂狐狐狗狗狠狠独獨狭狹狮獅狱獄狼狼猎獵猛猛猜猜猪豬猫貓献獻猴猴玄玄率率玛瑪玩玩玫玫环環现現玲玲玻玻珊珊珍珍珠珠班班球球理理琐瑣琢琢琳琳琴琴琼瓊瑞瑞瑰瑰瑶瑤璃璃瓜瓜瓣瓣瓦瓦瓶瓶瓷瓷甘甘甚甚甜甜产產用用由由甲甲申申电電男男画畫畅暢界界畏畏留留畜畜略略番番疆疆疏疏疑疑疗療疫疫疯瘋疲疲疼疼疾疾症症病病痊痊痕痕痛痛痴痴瘟瘟瘤瘤瘦瘦瘫癱瘾癮癌癌登登皇皇皮皮皱皺盆盆盈盈益益盐鹽监監盒盒盔盔盖蓋盘盤盛盛盟盟盲盲直直相相盾盾省省眉眉看看真真眠眠眼眼着着睁睜睡睡督督睛睛瞎瞎瞒瞞瞧瞧瞪瞪瞬瞬瞳瞳瞻瞻矫矯知知短短矮矮矿礦码碼砂砂砌砌砍砍研研砖磚砚硯破破砾礫础礎硕碩硅硅硝硝硫硫硬硬确確碑碑碎碎碗碗碟碟碧碧碰碰碳碳碱鹼磁磁磨磨磷磷礁礁礼禮社社祖祖祝祝神神祥祥票票祭祭禁禁禄祿禅禪祸禍福福离離秀秀私私秋秋种種科科秒秒秘秘租租秤秤秦秦秩秩积積称稱移移稀稀程程稍稍税稅稚稚稳穩稻稻稿稿稼稼稽稽究究穷窮空空穿穿突突窃竊窄窄窍竅窑窯窗窗窝窩立立竖豎站站竞競竟竟章章童童竭竭端端竿竿笔筆笋筍筑築筒筒答答策策筛篩筝箏筹籌签簽简簡算算管管箭箭箱箱篇篇篮籃篱籬簿簿籍籍类類粉粉粒粒粗粗粘粘粮糧粹粹精精糊糊糕糕糖糖糟糟系系素素索索紧紧紫紫累累繁繁纠糾红紅纤纖约約级級纪紀纬緯纯純纱紗纲綱纳納纵縱纷紛纸紙纹紋纺紡纽紐线線练練组組绅紳细細织織终終绊絆绍紹经經结結绕繞绘繪给給绚絢络絡绝絕绞絞统統绢絹绣繡继繼绩績绪緒续續绰綽绳繩维維绵綿绷繃综綜绿綠缀綴缅緬缆纜缉緝缓緩缔締缕縷编編缘緣缚縛缝縫缠纏缩縮缴繳网網罗羅罚罰罢罷罩罩罪罪置置署署美美羞羞群群羽羽翅翅翌翌习習翘翹翻翻考考者者耐耐耕耕耗耗耸聳耻恥聊聊聋聾职職联聯聘聘聚聚聪聰肃肅肆肆肝肝肠腸股股肢肢肤膚肥肥肩肩肯肯育育肺肺肾腎肿腫胀脹胁脅胃胃胆膽背背胎胎胖胖脉脈脊脊脏臟脑腦脓膿脚腳脱脫脸臉脾脾腊臘腐腐腕腕腰腰腹腹腾騰腿腿膏膏膜膜膝膝胶膠膨膨腻膩膳膳臂臂临臨自自臭臭至至致致舍舍舒舒舞舞航航般般舰艦舱艙良良艰艱色色艳豔艺藝节節芒芒芦蘆花花芳芳芽芽苇葦苍蒼苏蘇苑苑苔苔苗苗苛苛若若苦苦英英茂茂范范茄茄茎莖茧繭茶茶草草荒荒荣榮药藥荷荷莫莫莱萊莲蓮获獲菜菜菲菲萌萌萍萍萎萎萝蘿营營萧蕭萨薩落落著著葛葛葡葡董董葬葬葱蔥葵葵蒋蔣蒙蒙蒜蒜蒸蒸蓄蓄蓉蓉蓝藍蓬蓬蔑蔑蔓蔓蔬蔬蔽蔽蕉蕉蕊蕊蕴蘊蕾蕾薄薄薪薪薯薯藏藏藤藤藻藻虎虎虑慮虚虛虫蟲虹虹虽雖虾蝦蚀蝕蚁蟻蚂螞蚊蚊蚕蠶蛋蛋蛙蛙蛛蛛蛮蠻蜂蜂蜗蝸蜡蠟蝇蠅蝉蟬蟹蟹蠢蠢街街衡衡补補表表衫衫衰衰衷衷袋袋袍袍袖袖袜襪被被袭襲裁裁裂裂装裝裕裕裙裙裤褲裳裳要要覆覆见見观觀规規视視览覽觉覺角角解解触觸言言誉譽誓誓警警计計认認讨討让讓训訓议議讯訊记記讲講讳諱讶訝许許论論讼訟讽諷设設访訪诀訣证證评評诅詛识識诈詐诉訴诊診词詞译譯试試诗詩诚誠话話诞誕询詢该該详詳语語误誤说說请請诸諸诺諾读讀课課谁誰调調谅諒谈談谊誼谋謀谍諜谎謊谐諧谓謂谚諺谜謎谢謝谣謠谦謙谨謹谬謬谭譚谱譜谷谷豆豆象象豪豪貌貌贝貝贞貞负負贡貢财財责責贤賢败敗账賬货貨质質贩販贪貪贫貧贬貶购購贮貯贯貫贱賤贴貼贵貴贷貸贸貿费費贺賀贼賊贾賈贿賄赁賃赂賂资資赊賒赋賦赌賭赎贖赏賞赐賜赔賠赖賴赘贅赚賺赛賽赞贊赠贈赢贏赤赤赫赫走走赵趙赶趕起起超超越越趋趨趣趣足足跃躍跋跋跌跌跑跑距距跟跟跨跨跪跪路路跳跳践踐踏踏踢踢踩踩踪蹤蹄蹄蹈蹈躁躁身身躯軀躲躲躺躺车車轧軋轨軌轩軒转轉轮輪软軟轰轟轻輕载載轿轎较較辅輔辆輛辈輩辉輝辑輯输輸辐輻辨辨辩辯辫辮辰辰辱辱边邊辽遼达達迁遷迅迅过過迈邁迎迎运運近近返返还還这這进進远远违違连連迟遲追追退退送送适適逃逃选選逊遜透透逐逐递遞途途通通逛逛逝逝速速造造逢逢逮逮周周逸逸逻邏逼逼遇遇遍遍道道遗遺遭遭遮遮遵遵避避邀邀邓鄧那那邦邦邪邪邮郵邻鄰郁鬱郎郎郑鄭部部郭郭都都配配酒酒酌酌酥酥酪酪酬酬酵酵酷酷酸酸酿釀醉醉醒醒采采释釋里里重重野野量量金金针針钉釘釜釜鉴鑒钓釣钟鐘钢鋼钦欽钩鉤钮鈕钱錢钳鉗钻鑽钾鉀铁鐵铃鈴铅鉛铆鉚铜銅铝鋁铡鍘铣銑铭銘铬鉻铲鏟银銀铸鑄铺鋪链鏈销銷锁鎖锄鋤锅鍋锈鏽锋鋒锌鋅锐銳错錯锚錨锡錫锣鑼锤錘锦錦锭錠键鍵锯鋸锰錳锻鍛镀鍍镇鎮镜鏡镰鐮长長门門闪閃闭閉问問闯闖闰閏闲閒间間闷悶闸閘闹鬧闻聞阀閥阁閣阅閱阉閹阎閻阐闡阔闊队隊防防阳陽阴陰阵陣阶階阻阻阿阿附附际際陆陸陈陳陋陋陌陌降降限限陕陝陛陛院院除除险險陪陪陵陵陶陶陷陷隅隅隆隆随隨隐隱隔隔障障难難雄雄雅雅集集雇雇雕雕雨雨雪雪雷雷雹雹雾霧需需震震霉黴霍霍露露霸霸青青靖靖静靜非非靠靠面面革革靴靴鞋鞋鞍鞍鞭鞭韦韋韧韌韩韓音音韵韻页頁顶頂项項顺順须須顽頑顾顧顿頓颁頒颂頌预預颅顱领領颇頗颈頸颊頰频頻颗顆题題颜顏额額风風飘飄飙飆飞飛食食饥飢饭飯饮飲饰飾饱飽饲飼饶饒饺餃饼餅饿餓馆館馈饋馋饞馏餾馒饅首首香香马馬驱驅驳駁驴驢驶駛驻駐驼駝驾駕骂罵骄驕验驗骏駿骑騎骗騙骚騷骤驟骨骨高高鬓鬢斗鬥闹鬧郁鬱鬼鬼魁魁魂魂魔魔鱼魚鲁魯鲜鮮鲤鯉鲸鯨鸟鳥鸡雞鸣鳴鸦鴉鸭鴨鸿鴻鹅鵝鹤鶴鹰鷹鹿鹿麦麥麻麻黄黃黎黎黑黑默默鼓鼓鼠鼠鼻鼻齐齊齿齒龄齡龙龍龟龜";

const _S2T = new Map();
const _T2S = new Map();
for (let i = 0; i + 1 < _S2T_PAIRS.length; i += 2) {
  const s = _S2T_PAIRS[i];
  const t = _S2T_PAIRS[i + 1];
  if (s !== t) {
    if (!_S2T.has(s)) _S2T.set(s, t);
    if (!_T2S.has(t)) _T2S.set(t, s);
  }
}

export function convertChineseScript(text, toTraditional = true) {
  const mp = toTraditional ? _S2T : _T2S;
  let out = "";
  for (const ch of String(text || "")) out += mp.get(ch) || ch;
  return out;
}

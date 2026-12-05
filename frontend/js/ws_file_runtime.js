/**
 * v24.2 独立网站纯静态 file:// 离线兜底大屏渲染器（经典非 ES Module 脚本）。
 * 当用户未启动 Python 服务器、直接双击打开 index.html（file:// 协议）时，
 * 浏览器会因 CORS 阻止 <script type="module"> 加载，本脚本利用全局 window.echarts
 * 直接渲染核心大屏组件（标题/KPI/折线/柱状/饼图/仪表盘/进度条/表格/文本等），确保零白屏。
 */
(function () {
  if (typeof window === "undefined") return;

  function _esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function _safeImgUrl(u) {
    var s = String(u || "").trim();
    return /^(https?:\/\/|data:image\/(png|jpe?g|gif|webp);base64,|\/(?!\/)|\.\/)/i.test(s) ? s : "";
  }

  function _pickNumKey(rows, preferred) {
    if (preferred && rows.length && rows[0][preferred] !== undefined) return preferred;
    if (!rows.length) return "";
    var keys = Object.keys(rows[0]);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (/^id$|_id$/i.test(k)) continue;
      var v = rows[0][k];
      if (v !== null && v !== "" && isFinite(Number(v))) return k;
    }
    return keys[1] || keys[0] || "";
  }

  function _pickLabelKey(rows, preferred, numKey) {
    if (preferred && rows.length && rows[0][preferred] !== undefined) return preferred;
    if (!rows.length) return "";
    var keys = Object.keys(rows[0]);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i] !== numKey && !/^id$/i.test(keys[i])) return keys[i];
    }
    return keys[0] || "";
  }

  function _renderFallbackWidget(bodyEl, w, rows) {
    var wt = String(w.type || "");
    var st = w.style || {};
    var dc = w.dataConfig || {};
    var color = st.color || "#38BDF8";
    var ec = window.echarts;

    if (wt === "title" || wt === "decoration" || wt === "textbox") {
      var safeFs = Math.max(10, Math.min(72, Number(st.fontSize) || 18));
      bodyEl.innerHTML =
        '<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-size:' +
        safeFs +
        "px;font-weight:700;color:" +
        _esc(st.textColor || "#E2E8F0") +
        ';text-align:center;padding:4px 8px;">' +
        _esc(st.text ?? dc.text ?? w.title ?? "") +
        "</div>";
      return;
    }

    if (wt === "kpi" || wt === "quad_kpi") {
      var nk = _pickNumKey(rows, dc.valueField || dc.yField);
      var valNum = 0;
      if (rows.length && nk) {
        var agg = String(st.agg || "").toLowerCase();
        var isRateLike = /rate|pct|ratio|temp|hz|freq|soc|eff|score/i.test(nk);
        if (agg === "last") {
          valNum = Number(rows[rows.length - 1][nk] || 0);
        } else if (agg === "avg" || (!agg && isRateLike)) {
          var s = 0;
          for (var i = 0; i < rows.length; i++) s += Number(rows[i][nk] || 0);
          valNum = s / rows.length;
        } else {
          for (var j = 0; j < rows.length; j++) valNum += Number(rows[j][nk] || 0);
        }
      } else if (st.demoValue !== undefined) {
        valNum = Number(st.demoValue || 0);
      }
      var valTxt = Math.abs(valNum) >= 1000 ? valNum.toLocaleString("zh-CN", { maximumFractionDigits: 1 }) : valNum.toFixed(1);
      bodyEl.innerHTML =
        '<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;width:100%;height:100%;gap:4px;">' +
        '<div style="font-size:24px;font-weight:800;color:' + _esc(color) + ';font-family:monospace;">' + _esc(valTxt) +
        (st.unit ? '<span style="font-size:12px;margin-left:3px;opacity:.8;">' + _esc(st.unit) + "</span>" : "") +
        "</div>" +
        '<div style="font-size:11px;opacity:.75;">' + _esc(w.title || "") + "</div>" +
        "</div>";
      return;
    }

    if (wt === "table" || wt === "pivot_spark" || wt === "alert_feed" || wt === "device_lamp") {
      if (!rows.length) {
        bodyEl.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:12px;opacity:.65;">' + _esc(w.title || wt) + "（静态快照）</div>";
        return;
      }
      var rawCols = Array.isArray(dc.columns) && dc.columns.length ? dc.columns.slice(0, 6) : Object.keys(rows[0]).slice(0, 6);
      var cols = rawCols.map(function (c) {
        if (c && typeof c === "object") return { key: String(c.field || c.key || c.name || ""), label: String(c.label || c.title || c.field || c.key || "") };
        return { key: String(c), label: String(c) };
      });
      var html = '<div style="width:100%;height:100%;overflow:auto;"><table style="width:100%;border-collapse:collapse;font-size:11px;"><thead><tr>';
      for (var ci = 0; ci < cols.length; ci++) {
        html += '<th style="text-align:left;padding:4px 6px;border-bottom:1px solid rgba(148,163,184,.25);opacity:.85;">' + _esc(cols[ci].label) + "</th>";
      }
      html += "</tr></thead><tbody>";
      var maxR = Math.min(rows.length, 8);
      for (var ri = 0; ri < maxR; ri++) {
        html += "<tr>";
        for (var cj = 0; cj < cols.length; cj++) {
          var cellVal = rows[ri][cols[cj].key];
          html += '<td style="padding:3px 6px;border-bottom:1px solid rgba(148,163,184,.12);">' + _esc(cellVal === null || cellVal === undefined ? "" : cellVal) + "</td>";
        }
        html += "</tr>";
      }
      html += "</tbody></table></div>";
      bodyEl.innerHTML = html;
      return;
    }

    if (wt === "image" && (st.url || dc.url)) {
      var safeU = _safeImgUrl(st.url || dc.url);
      bodyEl.innerHTML = safeU ? '<img src="' + _esc(safeU) + '" style="width:100%;height:100%;object-fit:contain;" />' : "";
      return;
    }

    if (ec && rows.length) {
      var yk = _pickNumKey(rows, dc.yField || dc.valueField);
      var xk = _pickLabelKey(rows, dc.xField, yk);
      var xs = rows.slice(0, 200).map(function (r) { return String(r[xk] == null ? "" : r[xk]); });
      var ys = rows.slice(0, 200).map(function (r) { return Number(r[yk] || 0); });
      var host = document.createElement("div");
      host.style.cssText = "width:100%;height:100%;";
      bodyEl.innerHTML = "";
      bodyEl.appendChild(host);
      try {
        var ch = ec.init(host);
        if (wt === "pie" || wt === "ec_nested_pie" || wt === "ec_sunburst") {
          ch.setOption({
            tooltip: { trigger: "item" },
            series: [{ type: "pie", radius: ["42%", "72%"], label: { color: "#CBD5E1", fontSize: 10 }, data: xs.map(function (nm, idx) { return { name: nm, value: ys[idx] }; }) }],
          });
        } else if (wt === "gauge" || wt === "liquid" || wt === "multi_gauge") {
          var gv = ys[0] || Number(st.demoValue || 76);
          ch.setOption({
            series: [{ type: "gauge", progress: { show: true }, detail: { valueAnimation: true, fontSize: 16, color: "#E2E8F0" }, data: [{ value: Number(gv.toFixed(1)) }] }],
          });
        } else {
          var isLine = wt === "line" || wt === "ts_curve" || wt === "xy_curve" || wt === "viz_tv_chart" || wt === "ec_area_stack";
          ch.setOption({
            tooltip: { trigger: "axis" },
            grid: { left: 40, right: 14, top: 14, bottom: 24 },
            xAxis: { type: "category", data: xs, axisLabel: { color: "#94A3B8", fontSize: 10 } },
            yAxis: { type: "value", axisLabel: { color: "#94A3B8", fontSize: 10 }, splitLine: { lineStyle: { color: "rgba(148,163,184,.14)" } } },
            series: [{ type: isLine ? "line" : "bar", smooth: isLine, itemStyle: { color: color }, areaStyle: isLine ? { opacity: 0.18 } : undefined, data: ys }],
          });
        }
        return ch;
      } catch (_e) { /* fallback below */ }
    }

    bodyEl.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:12px;opacity:.75;">' + _esc(w.title || wt) + "</div>";
    return null;
  }

  window.__WS_FILE_FALLBACK_RUNTIME = {
    renderDashboard: function (canvas, widgets, datasets) {
      canvas.innerHTML = "";
      var charts = [];
      var byId = {};
      (widgets || []).forEach(function (w) { if (w && w.id) byId[w.id] = w; });
      (widgets || []).forEach(function (w) {
        if (!w || w.visible === false) return;
        var absX = Number(w.x || 0);
        var absY = Number(w.y || 0);
        var curP = w.parentId && byId[w.parentId];
        var guard = 0;
        while (curP && guard < 8) {
          absX += Number(curP.x || 0);
          absY += Number(curP.y || 0);
          curP = curP.parentId && byId[curP.parentId];
          guard++;
        }
        var card = document.createElement("div");
        card.className = "bi-widget";
        card.style.cssText =
          "position:absolute;left:" + absX + "px;top:" + absY + "px;width:" + (Number(w.w) || 300) + "px;height:" + (Number(w.h) || 200) +
          "px;z-index:" + (Number(w.zIndex) || 2) + ";border:1px solid rgba(56,189,248,.22);border-radius:8px;background:rgba(15,23,42,.62);display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box;";
        var showHd = (w.style || {}).showHeader !== false && w.type !== "decoration" && w.type !== "title" && w.type !== "page_nav";
        if (showHd) {
          var hd = document.createElement("div");
          hd.style.cssText = "padding:5px 10px;font-size:12px;font-weight:600;color:#E2E8F0;border-bottom:1px solid rgba(148,163,184,.12);flex-shrink:0;";
          hd.textContent = w.title || w.type;
          card.appendChild(hd);
        }
        var body = document.createElement("div");
        body.style.cssText = "flex:1;min-height:0;position:relative;overflow:hidden;";
        card.appendChild(body);
        canvas.appendChild(card);
        var dsCode = (w.dataConfig || {}).datasetCode || "";
        var rows = (datasets && dsCode && datasets[dsCode] && datasets[dsCode].rows) || [];
        var ch = _renderFallbackWidget(body, w, rows);
        if (ch) charts.push(ch);
      });
      return {
        dispose: function () {
          charts.forEach(function (c) { try { c.dispose(); } catch (_e) {} });
        },
      };
    },
  };
})();

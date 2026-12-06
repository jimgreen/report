/**
 * 数据中心模块 V2.0：
 * - 数据集（支持缓存 TTL 配置 + 一键上传本地 CSV/Excel 自动建表入库）
 * - 数据源（SQLite / API / JSON / CSV + 表结构反射）
 * - 数据字典（静态键值字典 + SQL 动态字典，供查询条件与报表字段翻译）
 */

import { api, showToast, safeCopyText, renderEditorSceneControls } from "./api.js";
import { t } from "./i18n.js";
import { renderTsdbPanel, renderNlModelingPanel } from "./v20_studio_ui.js";

const _escDc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&#39;");

const FALLBACK_SOURCE_TYPES = [
  { type: "polardb", label: "PolarDB (阿里云)", group: "domestic", default_port: 3306, compat_modes: ["mysql", "postgresql", "oracle"], default_ports: { mysql: 3306, postgresql: 5432, oracle: 1521 }, query_kind: "sql" },
  { type: "oceanbase", label: "OceanBase (蚂蚁集团)", group: "domestic", default_port: 2881, compat_modes: ["mysql", "oracle"], default_ports: { mysql: 2881, oracle: 2881 }, query_kind: "sql" },
  { type: "gaussdb", label: "GaussDB (华为云)", group: "domestic", default_port: 8000, compat_modes: [], query_kind: "sql" },
  { type: "tdsql", label: "TDSQL (腾讯云)", group: "domestic", default_port: 3306, compat_modes: ["mysql", "postgresql"], default_ports: { mysql: 3306, postgresql: 5432 }, query_kind: "sql" },
  { type: "dm", label: "达梦数据库 (DM)", group: "domestic", default_port: 5236, compat_modes: [], query_kind: "sql" },
  { type: "kingbase", label: "人大金仓 (KingbaseES)", group: "domestic", default_port: 54321, compat_modes: [], query_kind: "sql" },
  { type: "tidb", label: "TiDB", group: "domestic", default_port: 4000, compat_modes: [], query_kind: "sql" },
  { type: "mysql", label: "MySQL / MariaDB", group: "relational", default_port: 3306, compat_modes: [], query_kind: "sql" },
  { type: "postgresql", label: "PostgreSQL", group: "relational", default_port: 5432, compat_modes: [], query_kind: "sql" },
  { type: "oracle", label: "Oracle Database", group: "relational", default_port: 1521, compat_modes: [], query_kind: "sql" },
  { type: "mssql", label: "SQL Server (MSSQL)", group: "relational", default_port: 1433, compat_modes: [], query_kind: "sql" },
  { type: "clickhouse", label: "ClickHouse", group: "relational", default_port: 8123, compat_modes: [], available: true, driver_note: "HTTP API", query_kind: "sql" },
  { type: "mongodb", label: "MongoDB", group: "nosql", default_port: 27017, compat_modes: [], query_kind: "mongodb" },
  { type: "redis", label: "Redis", group: "nosql", default_port: 6379, compat_modes: [], query_kind: "redis" },
  { type: "milvus", label: "Milvus (向量数据库)", group: "nosql", default_port: 19530, compat_modes: [], available: true, driver_note: "REST v2", query_kind: "milvus" },
  { type: "sqlite", label: "SQLite3", group: "local", default_port: 0, compat_modes: [], available: true, query_kind: "sql" },
  { type: "duckdb", label: "DuckDB", group: "local", default_port: 0, compat_modes: [], query_kind: "sql" },
  { type: "api", label: "REST API", group: "local", default_port: 0, compat_modes: [], available: true, query_kind: "api" },
  { type: "json", label: "JSON", group: "local", default_port: 0, compat_modes: [], available: true, query_kind: "json" },
  { type: "csv", label: "CSV", group: "local", default_port: 0, compat_modes: [], available: true, query_kind: "csv" },
  { type: "efile", label: "E 文件 (.e / .qs / .dt)", group: "local", default_port: 0, compat_modes: [], available: true, driver_note: "内置解析", query_kind: "efile" },
  { type: "excel", label: "Excel 文件 (.xlsx / .xls)", group: "local", default_port: 0, compat_modes: [], available: true, driver_note: "openpyxl", query_kind: "excel" },
  { type: "tdengine", label: "TDengine 时序库", group: "timeseries", default_port: 6041, compat_modes: [], available: true, driver_note: "REST /rest/sql", query_kind: "timeseries" },
  { type: "influxdb", label: "InfluxDB v2 时序库", group: "timeseries", default_port: 8086, compat_modes: [], available: true, driver_note: "Flux REST", query_kind: "timeseries" },
  { type: "websocket", label: "WebSocket 实时流", group: "realtime", default_port: 80, compat_modes: [], available: true, driver_note: "WS 快照", query_kind: "realtime" },
  { type: "mqtt", label: "MQTT 物联网主题", group: "realtime", default_port: 1883, compat_modes: [], available: true, driver_note: "paho-mqtt", query_kind: "realtime" },
];

const QUERY_TEMPLATES = {
  sql: "SELECT * FROM sales_orders LIMIT 50",
  mongodb: '{\n  "collection": "orders",\n  "filter": {},\n  "sort": {"created_at": -1},\n  "limit": 100\n}',
  redis: "SCAN * 100",
  milvus: '{\n  "collection": "documents",\n  "action": "query",\n  "filter": "",\n  "output_fields": ["id", "title", "score"],\n  "limit": 50\n}',
  api: "https://api.example.com/v1/metrics",
  json: '[{"name": "A", "value": 100}, {"name": "B", "value": 200}]',
  csv: "name,value\nA,100\nB,200",
  efile: "SELECT s.name, s.region, b.active_mw, b.voltage_pu FROM Substation_Area s JOIN BusLoad b ON s.id = b.station_id",
  excel: "Sheet1",
  tdengine: "SELECT ts, current, voltage FROM meters LIMIT 50",
  influxdb: 'from(bucket:"energy") |> range(start: -1h) |> limit(n:50)',
  websocket: "ws://127.0.0.1:9001/stream",
  mqtt: "energy/station/+/telemetry",
};

export class DataCenterUI {
  constructor(ctx) {
    this.ctx = ctx; // { getSources, getDatasets, getDictionaries, refreshAll, confirmDanger }
    this.tab = "datasets";
    this.selectedId = null;
    this.draft = null;
    this.previewResult = null;
    this.schemaTables = [];
    this._tsdbState = {};
    this._nlState = {};
    this.sourceTypes = FALLBACK_SOURCE_TYPES;
    this.envVarsConfig = { active_profile: "default", profiles: ["default", "test", "prod"], vars: [] };
    this._bound = false;
  }

  init() {
    if (this._bound) return;
    this._bound = true;

    api.listDatasourceTypes().then((list) => {
      if (Array.isArray(list) && list.length) {
        this.sourceTypes = list;
        if (this.tab === "sources" && this.draft) this.renderEditor();
      }
    }).catch(() => { /* keep fallback */ });

    this._refreshEnvVars().then(() => {
      if (this.tab === "sources" && this.draft) this.renderEditor();
    });

    document.getElementById("btnDcEnvVars")?.addEventListener("click", () => this._openEnvVarsModal());
    document.getElementById("btnDcBatchMigrate")?.addEventListener("click", () => this._openBatchMigrateModal());

    document.getElementById("dcTabGroup").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-dc-tab]");
      if (!btn) return;
      this.tab = btn.dataset.dcTab;
      document.querySelectorAll("#dcTabGroup .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      this.selectedId = null;
      this.draft = null;
      this.previewResult = null;
      this.schemaTables = [];
      this.render();
    });

    document.getElementById("btnDcNew").addEventListener("click", () => this.createDraft());

    // 本地 CSV / Excel 文件上传直接生成 SQLite 数据集
    const fileInput = document.getElementById("dcFileUploadInput");
    document.getElementById("btnDcUpload").addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", async () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      fileInput.value = "";
      try {
        const res = await api.uploadDatasetFile(f);
        showToast(`${res.name} (${res.imported_rows} rows)`, "ok");
        await this.ctx.refreshAll();
        this.tab = "datasets";
        document.querySelectorAll("#dcTabGroup .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.dcTab === "datasets"));
        this.draft = res;
        this.selectedId = res.id;
        this.render();
      } catch (err) {
        showToast(err.message, "danger");
      }
    });
  }

  createDraft() {
    this.selectedId = null;
    this.previewResult = null;
    this.schemaTables = [];
    if (this.tab === "sources") {
      this.draft = { id: null, name: "新 SQLite 数据源", type: "sqlite", config: { path: "" }, description: "" };
    } else if (this.tab === "dicts") {
      this.draft = {
        id: null,
        name: "新数据字典",
        code: `dict_${Date.now().toString(36).slice(-4)}`,
        type: "static",
        datasource_id: null,
        items: [{ value: "1", label: "正常", color: "#047857" }],
        sql_text: "",
        description: "",
      };
    } else {
      const sources = this.ctx.getSources();
      this.draft = {
        id: null,
        datasource_id: sources[0] ? sources[0].id : null,
        name: "新查询数据集",
        code: `ds_${Date.now().toString(36).slice(-4)}`,
        scene_code: this.ctx.getActiveScene?.() || "general",
        type: "sql",
        query_text: "SELECT * FROM sales_orders LIMIT 20",
        params: [],
        fields: [],
        config: { cacheTtl: 30 },
      };
    }
    this.render();
  }

  render() {
    const sidePanel = document.getElementById("dcSidePanel");
    const gridWrap = document.getElementById("dcGridWrap");
    const topActions = document.getElementById("dcTopActions");
    const isSpecial = this.tab === "tsdb" || this.tab === "nl";
    if (this.tab !== "tsdb" && this._tsdbState && this._tsdbState.timerId) {
      clearInterval(this._tsdbState.timerId);
      this._tsdbState.timerId = null;
      this._tsdbState.autoRefresh = false;
    }
    if (sidePanel) sidePanel.style.display = isSpecial ? "none" : "";
    if (topActions) topActions.style.display = isSpecial ? "none" : "";
    if (gridWrap) gridWrap.style.gridTemplateColumns = isSpecial ? "1fr" : "";
    if (!isSpecial) {
      this.renderList();
    }
    this.renderEditor();
  }

  renderList() {
    const box = document.getElementById("dcListContainer");
    const allDatasets = this.ctx.getDatasets() || [];
    const activeScene = this.ctx.getActiveScene?.() || "general";
    renderEditorSceneControls({
      sceneSelectEl: document.getElementById("dcSceneSelect"),
      treeEl: null,
      scenes: this.ctx.getScenes?.() || [],
      activeScene,
      items: allDatasets,
      onSceneChange: (nextCode) => {
        this.ctx.setActiveScene?.(nextCode);
        if (this.tab === "datasets") {
          this.selectedId = null;
          this.draft = null;
          this.previewResult = null;
        }
        this.render();
      },
    });

    const items =
      this.tab === "sources"
        ? this.ctx.getSources()
        : this.tab === "dicts"
        ? this.ctx.getDictionaries()
        : allDatasets.filter((d) => (d.scene_code || "general") === activeScene);

    if (this.tab === "datasets" && this.draft && this.draft.id && !items.some((x) => x.id === this.draft.id)) {
      this.draft = null;
      this.selectedId = null;
    }
    if (!this.draft && !this.selectedId && items.length) {
      this.selectItem(items[0]);
    }
    if (!items.length) {
      box.innerHTML = `<div class="empty-cell">${t("msg.noData")}</div>`;
      return;
    }

    box.innerHTML = items
      .map((item) => {
        const active = this.draft && this.draft.id === item.id;
        const sub = this.tab === "sources" ? item.type.toUpperCase() : item.code;
        return `
          <div class="layer-item ${active ? "active" : ""}" data-item-id="${item.id}" style="padding:6px 8px;">
            <div style="min-width:0;overflow:hidden;">
              <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${_escDc(item.name)}">${_escDc(item.name)}</div>
              <div class="mono" style="font-size:11px;color:var(--text-secondary);">${_escDc(sub)}</div>
            </div>
            <span class="badge badge-accent">${_escDc((item.type || "").toUpperCase())}</span>
          </div>
        `;
      })
      .join("");

    box.querySelectorAll("[data-item-id]").forEach((row) => {
      row.addEventListener("click", () => {
        const found = items.find((x) => x.id === Number(row.dataset.itemId));
        if (found) {
          this.selectItem(found);
          this.render();
        }
      });
      row.addEventListener("contextmenu", (ev) => {
        const found = items.find((x) => x.id === Number(row.dataset.itemId));
        if (!found || typeof window.__openGlobalCtxMenu !== "function") return;
        ev.preventDefault();
        this.selectItem(found);
        this.render();
        const menuItems = [
          {
            label: "复制编码 / 名称",
            onClick: () => safeCopyText(found.code || found.name || "").then(() => showToast(`已复制 ${found.code || found.name}`, "ok")).catch(() => showToast("复制失败", "warn")),
          },
        ];
        if (this.tab === "datasets") {
          menuItems.unshift({
            label: "▶ 试跑预览数据",
            onClick: () => document.getElementById("btnDsRun")?.click(),
          });
        }
        menuItems.push({ sep: true });
        const delBtnId = this.tab === "sources" ? "btnSrcDel" : this.tab === "dicts" ? "btnDictDel" : "btnDsDel";
        menuItems.push({
          label: "删除该项",
          danger: true,
          onClick: () => document.getElementById(delBtnId)?.click(),
        });
        window.__openGlobalCtxMenu(ev.clientX, ev.clientY, menuItems);
      });
    });
  }

  selectItem(item) {
    this.selectedId = item.id;
    this.draft = JSON.parse(JSON.stringify(item));
    this.previewResult = null;
    this.schemaTables = [];
    if (this.tab === "sources" && item.id) this.loadSchema(item.id);
  }

  async loadSchema(dsId) {
    try {
      const res = await api.datasourceSchema(dsId);
      this.schemaTables = res.tables || [];
      if (this.tab === "sources" && this.draft && this.draft.id === dsId) this.renderEditor();
    } catch {
      this.schemaTables = [];
    }
  }

  renderEditor() {
    const panel = document.getElementById("dcEditorPanel");
    if (this.tab === "tsdb") {
      renderTsdbPanel(panel, this.ctx, this._tsdbState);
      return;
    }
    if (this.tab === "nl") {
      renderNlModelingPanel(panel, this.ctx, this._nlState);
      return;
    }
    if (!this.draft) {
      panel.innerHTML = `<div class="empty-cell">${t("msg.noData")}</div>`;
      return;
    }
    if (this.tab === "sources") this._renderSourceEditor(panel);
    else if (this.tab === "dicts") this._renderDictEditor(panel);
    else this._renderDatasetEditor(panel);
  }

  _getSourceMeta(type) {
    return this.sourceTypes.find((x) => x.type === type) || FALLBACK_SOURCE_TYPES.find((x) => x.type === type) || { type, label: type, default_port: 3306, compat_modes: [] };
  }

  _buildSourceTypeOptions(currentType) {
    const groups = [
      { key: "domestic", label: t("dc.grpDomestic") },
      { key: "relational", label: t("dc.grpRelational") },
      { key: "nosql", label: t("dc.grpNosql") },
      { key: "local", label: t("dc.grpLocal") },
      { key: "timeseries", label: "工业时序库" },
      { key: "realtime", label: "实时数据流" },
    ];
    return groups
      .map((g) => {
        const items = this.sourceTypes.filter((x) => x.group === g.key);
        if (!items.length) return "";
        return `<optgroup label="${g.label}">${items
          .map((x) => `<option value="${x.type}" ${x.type === currentType ? "selected" : ""}>${x.label}</option>`)
          .join("")}</optgroup>`;
      })
      .join("");
  }

  _renderSourceEditor(panel) {
    const d = this.draft;
    const cfg = (d.config = d.config || {});
    const meta = this._getSourceMeta(d.type);
    const compatModes = meta.compat_modes || [];
    const activeCompat = (compatModes.includes(cfg.compatMode) ? cfg.compatMode : compatModes[0]) || "";
    const defPort = (meta.default_ports && activeCompat ? meta.default_ports[activeCompat] : meta.default_port) || 0;
    const esc = (v) => String(v ?? "").replace(/"/g, "&quot;");

    const driverBadge = meta.available === false
      ? `<span class="badge badge-warn" title="${esc(meta.install_hint || meta.driver_note || "")}">${t("dc.driverMissing")}</span>`
      : `<span class="badge badge-ok" title="${esc(meta.driver_note || "")}">${meta.driver_note || t("dc.driverReady")}</span>`;

    const dirAliases = this._getDirAliases();
    const hostVars = (this.envVarsConfig?.vars || []).filter((v) => v.kind === "db_host" || v.kind === "general");
    const apiVars = (this.envVarsConfig?.vars || []).filter((v) => v.kind === "api_base" || v.kind === "general");
    const varDataListsHtml = `
      <datalist id="dcVarHostList">${hostVars.map((v) => `<option value="\${${esc(v.name)}}">${esc(v.effective_value || v.name)}</option>`).join("")}</datalist>
      <datalist id="dcVarApiList">${apiVars.map((v) => `<option value="\${${esc(v.name)}}">${esc(v.effective_value || v.name)}</option>`).join("")}</datalist>
    `;
    const renderPathRowWithAlias = (inputId, rawPath, extraCols = "", extraHtml = "") => {
      const split = this._splitPathByDirAlias(rawPath);
      const aliasOpts = `<option value="">绝对路径</option>` + dirAliases.map((v) =>
        `<option value="${esc(v.name)}" ${split.alias === v.name ? "selected" : ""}>${esc(v.name)}</option>`
      ).join("");
      const resolvedPrev = this._resolvePreviewValue(rawPath);
      const showPrev = String(rawPath || "").includes("${");
      return `
        <div class="prop-grid" style="grid-template-columns:76px 124px 1fr auto${extraCols};">
          <label>${t("dc.path")}</label>
          <select class="ctrl-select mono" id="srcDirAlias" title="选择目录挂载点">${aliasOpts}</select>
          <input class="ctrl-input mono" id="${inputId}" value="${esc(split.alias ? split.sub : rawPath)}" placeholder="${split.alias ? "子路径 (如 biz/sales.db)" : t("dc.pathPlaceholder")}" />
          <button type="button" class="btn btn-primary" id="btnBrowseDbTree">${t("act.browseFile")}</button>
          ${extraHtml}
        </div>
        <div class="dc-var-preview mono" id="srcPathResolvedPreview" style="${showPrev ? "" : "display:none;"}">→ ${esc(resolvedPrev)}</div>
      `;
    };

    let cfgFieldHtml = "";
    if (d.type === "sqlite" || d.type === "duckdb") {
      cfgFieldHtml = renderPathRowWithAlias("srcSqlitePath", cfg.path || "");
    } else if (d.type === "mongodb") {
      cfgFieldHtml = `
        <div class="prop-grid" style="grid-template-columns:76px 1fr 52px 86px 76px 1fr;">
          <label>Host</label><input class="ctrl-input mono" id="srcHost" list="dcVarHostList" value="${esc(cfg.host || "127.0.0.1")}" />
          <label>Port</label><input type="number" class="ctrl-input mono" id="srcPort" value="${cfg.port || 27017}" />
          <label>DB</label><input class="ctrl-input mono" id="srcDb" value="${esc(cfg.database)}" />
          <label>User</label><input class="ctrl-input mono" id="srcUser" value="${esc(cfg.user)}" />
          <label>Pass</label><input type="password" class="ctrl-input" id="srcPass" value="${esc(cfg.password)}" />
          <label>AuthDB</label><input class="ctrl-input mono" id="srcAuthSource" value="${esc(cfg.authSource || "admin")}" />
        </div>
        <div class="prop-grid" style="grid-template-columns:76px 1fr;margin-top:6px;">
          <label>URI</label><input class="ctrl-input mono" id="srcUri" value="${esc(cfg.uri)}" placeholder="mongodb://user:pass@host:27017/db?authSource=admin" />
        </div>
      `;
    } else if (d.type === "redis") {
      cfgFieldHtml = `
        <div class="prop-grid" style="grid-template-columns:76px 1fr 52px 86px 56px 72px;">
          <label>Host</label><input class="ctrl-input mono" id="srcHost" list="dcVarHostList" value="${esc(cfg.host || "127.0.0.1")}" />
          <label>Port</label><input type="number" class="ctrl-input mono" id="srcPort" value="${cfg.port || 6379}" />
          <label>DB</label><input type="number" class="ctrl-input mono" id="srcRedisDb" min="0" max="15" value="${cfg.db ?? 0}" />
          <label>Pass</label><input type="password" class="ctrl-input" id="srcPass" value="${esc(cfg.password)}" />
          <label>TLS</label><select class="ctrl-select" id="srcSsl"><option value="0" ${!cfg.ssl ? "selected" : ""}>OFF</option><option value="1" ${cfg.ssl ? "selected" : ""}>ON</option></select>
        </div>
      `;
    } else if (d.type === "milvus") {
      cfgFieldHtml = `
        <div class="prop-grid" style="grid-template-columns:76px 1fr 52px 86px 76px 1fr;">
          <label>Host</label><input class="ctrl-input mono" id="srcHost" list="dcVarHostList" value="${esc(cfg.host || "127.0.0.1")}" />
          <label>Port</label><input type="number" class="ctrl-input mono" id="srcPort" value="${cfg.port || 19530}" />
          <label>DB</label><input class="ctrl-input mono" id="srcDb" value="${esc(cfg.database || "default")}" />
          <label>Token</label><input type="password" class="ctrl-input mono" id="srcToken" value="${esc(cfg.token)}" placeholder="root:Milvus / API Key" />
          <label>Mode</label>
          <select class="ctrl-select" id="srcMilvusRest">
            <option value="0" ${!cfg.useRestApi ? "selected" : ""}>Auto</option>
            <option value="1" ${cfg.useRestApi ? "selected" : ""}>REST v2</option>
          </select>
          <label>URI</label><input class="ctrl-input mono" id="srcUri" list="dcVarApiList" value="${esc(cfg.uri)}" placeholder="http://127.0.0.1:19530" />
        </div>
      `;
    } else if (d.type === "tdengine") {
      cfgFieldHtml = `
        <div class="prop-grid" style="grid-template-columns:76px 1fr 52px 86px 76px 1fr;">
          <label>Host</label><input class="ctrl-input mono" id="srcHost" list="dcVarHostList" value="${esc(cfg.host || "127.0.0.1")}" />
          <label>Port</label><input type="number" class="ctrl-input mono" id="srcPort" value="${cfg.port || 6041}" />
          <label>DB</label><input class="ctrl-input mono" id="srcDb" value="${esc(cfg.database || "")}" />
          <label>User</label><input class="ctrl-input mono" id="srcUser" value="${esc(cfg.user || "root")}" />
          <label>Password</label><input type="password" class="ctrl-input mono" id="srcPass" value="${esc(cfg.password || "")}" />
        </div>
      `;
    } else if (d.type === "influxdb") {
      cfgFieldHtml = `
        <div class="prop-grid" style="grid-template-columns:76px 1fr 64px 1fr;">
          <label>URL</label><input class="ctrl-input mono" id="srcApiUrl" list="dcVarApiList" value="${esc(cfg.url || "http://127.0.0.1:8086")}" />
          <label>Org</label><input class="ctrl-input mono" id="srcDb" value="${esc(cfg.org || cfg.database || "")}" />
          <label>Token</label><input type="password" class="ctrl-input mono" id="srcToken" value="${esc(cfg.token || "")}" />
        </div>
      `;
    } else if (d.type === "websocket") {
      cfgFieldHtml = `<div class="prop-grid" style="grid-template-columns:76px 1fr;"><label>WS URL</label><input class="ctrl-input mono" id="srcApiUrl" list="dcVarApiList" value="${esc(cfg.url || "ws://127.0.0.1:9001/stream")}" /></div>`;
    } else if (d.type === "mqtt") {
      cfgFieldHtml = `
        <div class="prop-grid" style="grid-template-columns:76px 1fr 52px 86px 76px 1fr;">
          <label>Host</label><input class="ctrl-input mono" id="srcHost" list="dcVarHostList" value="${esc(cfg.host || "127.0.0.1")}" />
          <label>Port</label><input type="number" class="ctrl-input mono" id="srcPort" value="${cfg.port || 1883}" />
          <label>Topic</label><input class="ctrl-input mono" id="srcDb" value="${esc(cfg.topic || "energy/#")}" />
        </div>
      `;
    } else if (d.type === "api") {
      cfgFieldHtml = `<div class="prop-grid" style="grid-template-columns:76px 1fr 64px 100px;"><label>URL</label><input class="ctrl-input mono" id="srcApiUrl" list="dcVarApiList" value="${esc(cfg.url)}" /><label>Method</label><select class="ctrl-select" id="srcApiMethod"><option value="GET" ${cfg.method !== "POST" ? "selected" : ""}>GET</option><option value="POST" ${cfg.method === "POST" ? "selected" : ""}>POST</option></select></div>`;
    } else if (d.type === "json") {
      const rawJson = typeof cfg.data === "string" ? cfg.data : JSON.stringify(cfg.data || [], null, 2);
      cfgFieldHtml = `<textarea class="ctrl-textarea mono" id="srcJsonData" rows="5">${rawJson}</textarea>`;
    } else if (d.type === "csv") {
      cfgFieldHtml = `<textarea class="ctrl-textarea mono" id="srcCsvText" rows="5">${cfg.csvText || ""}</textarea>`;
    } else if (d.type === "efile") {
      cfgFieldHtml = `
        ${renderPathRowWithAlias("srcFilePath", cfg.path || "", " 58px 116px", `<label>Table</label><input class="ctrl-input mono" id="srcFileTable" value="${esc(cfg.table)}" placeholder="默认首表" />`)}
        <textarea class="ctrl-textarea mono" id="srcEText" rows="4" style="margin-top:6px;" placeholder="<! System=EMS !>&#10;&lt;Substation&gt;&#10;@ id name mw&#10;# 1 华东站 1240.5&#10;&lt;/Substation&gt;">${cfg.eText || ""}</textarea>
      `;
    } else if (d.type === "excel") {
      cfgFieldHtml = `
        ${renderPathRowWithAlias("srcFilePath", cfg.path || "")}
        <div class="prop-grid" style="grid-template-columns:76px 1fr 80px 80px;margin-top:6px;">
          <label>Sheet</label><input class="ctrl-input mono" id="srcExcelSheet" value="${esc(cfg.sheet)}" placeholder="默认首工作表" />
          <label>HeaderRow</label><input type="number" min="1" max="50" class="ctrl-input mono" id="srcExcelHeaderRow" value="${cfg.headerRow || 1}" />
        </div>
      `;
    } else {
      // 全部主流 SQL / 国产云 / 信创关系型与分析型数据库
      const compatHtml = compatModes.length
        ? `<label>${t("dc.compatMode")}</label><select class="ctrl-select" id="srcCompatMode">${compatModes.map((m) => `<option value="${m}" ${m === activeCompat ? "selected" : ""}>${m.toUpperCase()}</option>`).join("")}</select>`
        : "";
      const extraCells = [];
      if (d.type === "oceanbase") {
        extraCells.push(`<label>Tenant</label><input class="ctrl-input mono" id="srcTenant" value="${esc(cfg.tenant)}" placeholder="sys / mysql" />`);
        extraCells.push(`<label>Cluster</label><input class="ctrl-input mono" id="srcCluster" value="${esc(cfg.cluster)}" placeholder="obcluster" />`);
      }
      if (["postgresql", "gaussdb", "dm", "kingbase"].includes(d.type) || activeCompat === "postgresql") {
        extraCells.push(`<label>Schema</label><input class="ctrl-input mono" id="srcSchema" value="${esc(cfg.schema)}" placeholder="${d.type === "dm" ? "SYSDBA" : "public"}" />`);
      }
      if (d.type === "oracle" || activeCompat === "oracle") {
        extraCells.push(`<label>Service</label><input class="ctrl-input mono" id="srcServiceName" value="${esc(cfg.serviceName || cfg.database || "ORCL")}" placeholder="ORCL / XEPDB1" />`);
      }
      if (["oracle", "mssql"].includes(d.type)) {
        extraCells.push(`<label>DSN</label><input class="ctrl-input mono" id="srcDsn" value="${esc(cfg.dsn)}" placeholder="Optional DSN" />`);
      }
      if (["clickhouse", "polardb", "tdsql", "mysql", "tidb"].includes(d.type)) {
        extraCells.push(`<label>SSL</label><select class="ctrl-select" id="srcSsl"><option value="0" ${!cfg.ssl ? "selected" : ""}>OFF</option><option value="1" ${cfg.ssl ? "selected" : ""}>ON</option></select>`);
      }
      const dbLabel = d.type === "oracle" ? "SID" : "DB";
      cfgFieldHtml = `
        <div class="prop-grid" style="grid-template-columns:72px 1fr 52px 86px 68px 1fr;">
          <label>Host</label><input class="ctrl-input mono" id="srcHost" list="dcVarHostList" value="${esc(cfg.host || "127.0.0.1")}" />
          <label>Port</label><input type="number" class="ctrl-input mono" id="srcPort" value="${cfg.port || defPort}" />
          <label>${dbLabel}</label><input class="ctrl-input mono" id="srcDb" value="${esc(cfg.database)}" />
          <label>User</label><input class="ctrl-input mono" id="srcUser" value="${esc(cfg.user)}" />
          <label>Pass</label><input type="password" class="ctrl-input" id="srcPass" value="${esc(cfg.password)}" />
          ${compatHtml}
          ${extraCells.join("")}
        </div>
      `;
    }
    cfgFieldHtml = `${varDataListsHtml}${cfgFieldHtml}`;

    const schemaRows = this.schemaTables
      .map((tbl) => `<tr>
        <td style="text-align:center;"><input type="checkbox" class="sch-tbl-chk" value="${esc(tbl.name)}" /></td>
        <td class="mono" style="font-weight:600;">${esc(tbl.name)}</td>
        <td><span class="badge badge-accent">${esc(tbl.type)}</span></td>
        <td class="mono" style="white-space:normal;">${(tbl.columns || []).map((c) => `${c.name}(${c.type})`).join(", ")}</td>
      </tr>`)
      .join("");

    panel.innerHTML = `
      <div class="panel-head">
        <div class="toolbar-inline" style="flex:1;min-width:0;">
          <input class="ctrl-input" id="srcName" value="${esc(d.name)}" style="width:160px;" />
          <select class="ctrl-select" id="srcType" style="width:175px;">
            ${this._buildSourceTypeOptions(d.type)}
          </select>
          ${driverBadge}
          <input class="ctrl-input" id="srcDesc" value="${esc(d.description)}" style="flex:1;min-width:80px;" placeholder="${t("col.desc")}" />
        </div>
        <div class="toolbar-inline">
          ${d.id ? `<button class="btn" id="btnSrcClone" title="克隆此数据源">克隆</button>` : ""}
          <button class="btn" id="btnSrcTest">${t("act.test")}</button>
          <button class="btn btn-primary" id="btnSrcSave">${t("act.save")}</button>
          ${d.id ? `<button class="btn btn-danger" id="btnSrcDel">${t("act.delete")}</button>` : ""}
        </div>
      </div>
      <div class="ds-editor-split">
        <div class="ds-dropzone" id="dsFileDropzone" title="拖拽或点击上传文件一步建源建集">
          <span>拖入 .xlsx / .csv / .db / .sqlite / .e 文件一步建源建集</span>
          <input type="file" id="dsFileDropInput" accept=".xlsx,.xlsm,.csv,.db,.sqlite,.sqlite3,.e,.txt" style="display:none;" />
          <button type="button" class="btn btn-xs" id="btnDsDropPick">选择文件</button>
        </div>
        <div class="prop-grid" style="grid-template-columns:76px 1fr auto;align-items:center;margin:6px 0;">
          <label>URI速填</label>
          <input class="ctrl-input mono" id="srcUriQuickInp" placeholder="mysql://user:\${DB_PWD}@host:3306/db · postgresql://... · 本地 .db/.xlsx 路径" />
          <button type="button" class="btn btn-xs" id="btnSrcParseUri">解析回填</button>
        </div>
        <div>${cfgFieldHtml}</div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin:6px 0 2px;">
          <span class="prop-title" style="margin:0;">${t("dc.schema")} (${this.schemaTables.length})</span>
          ${d.id && this.schemaTables.length ? `<button type="button" class="btn btn-xs btn-primary" id="btnBatchCreateDs">勾选表一键转为数据集</button>` : ""}
        </div>
        <div class="table-wrap" style="border:1px solid var(--border-subtle);border-radius:4px;">
          <table class="data-table">
            <thead><tr><th style="width:32px;text-align:center;"><input type="checkbox" id="chkSchAll" title="全选" /></th><th style="width:180px;">Table / Collection</th><th style="width:90px;">${t("col.type")}</th><th>${t("col.field")}</th></tr></thead>
            <tbody>${schemaRows || `<tr><td colspan="4" class="empty-cell">${t("msg.noData")}</td></tr>`}</tbody>
          </table>
        </div>
      </div>
    `;

    const readComposedPath = (inputId) => {
      const alias = document.getElementById("srcDirAlias")?.value || "";
      const rawInput = document.getElementById(inputId)?.value ?? "";
      return this._composePathWithAlias(alias, rawInput);
    };
    const syncSourceDraft = () => {
      d.name = document.getElementById("srcName").value.trim();
      d.type = document.getElementById("srcType").value;
      d.description = document.getElementById("srcDesc").value.trim();
      const elVal = (id) => document.getElementById(id)?.value;
      if (d.type === "sqlite" || d.type === "duckdb") {
        cfg.path = readComposedPath("srcSqlitePath") ?? cfg.path ?? "";
      } else if (d.type === "tdengine") {
        cfg.host = elVal("srcHost") ?? cfg.host ?? "127.0.0.1";
        cfg.port = Number(elVal("srcPort") ?? cfg.port ?? 6041);
        cfg.database = elVal("srcDb") ?? cfg.database ?? "";
        cfg.user = elVal("srcUser") ?? cfg.user ?? "root";
        cfg.password = elVal("srcPass") ?? cfg.password ?? "";
      } else if (d.type === "influxdb") {
        cfg.url = elVal("srcApiUrl") ?? cfg.url ?? "http://127.0.0.1:8086";
        cfg.org = elVal("srcDb") ?? cfg.org ?? "";
        cfg.token = elVal("srcToken") ?? cfg.token ?? "";
      } else if (d.type === "websocket") {
        cfg.url = elVal("srcApiUrl") ?? cfg.url ?? "";
      } else if (d.type === "mqtt") {
        cfg.host = elVal("srcHost") ?? cfg.host ?? "127.0.0.1";
        cfg.port = Number(elVal("srcPort") ?? cfg.port ?? 1883);
        cfg.topic = elVal("srcDb") ?? cfg.topic ?? "energy/#";
      } else if (d.type === "api") {
        cfg.url = elVal("srcApiUrl") ?? "";
        cfg.method = elVal("srcApiMethod") || "GET";
      } else if (d.type === "json") {
        const txt = elVal("srcJsonData") ?? "[]";
        try { cfg.data = JSON.parse(txt); } catch { cfg.data = txt; }
      } else if (d.type === "csv") {
        cfg.csvText = elVal("srcCsvText") ?? "";
      } else if (d.type === "efile") {
        cfg.path = readComposedPath("srcFilePath") ?? cfg.path ?? "";
        cfg.table = elVal("srcFileTable") ?? "";
        cfg.eText = elVal("srcEText") ?? "";
      } else if (d.type === "excel") {
        cfg.path = readComposedPath("srcFilePath") ?? cfg.path ?? "";
        cfg.sheet = elVal("srcExcelSheet") ?? "";
        cfg.headerRow = Number(elVal("srcExcelHeaderRow")) || 1;
      } else {
        const m = this._getSourceMeta(d.type);
        if (document.getElementById("srcHost")) cfg.host = elVal("srcHost") || "127.0.0.1";
        if (document.getElementById("srcPort")) cfg.port = Number(elVal("srcPort")) || m.default_port || 0;
        if (document.getElementById("srcDb")) cfg.database = elVal("srcDb") || "";
        if (document.getElementById("srcUser")) cfg.user = elVal("srcUser") || "";
        if (document.getElementById("srcPass")) cfg.password = elVal("srcPass") || "";
        if (document.getElementById("srcCompatMode")) cfg.compatMode = elVal("srcCompatMode") || "";
        if (document.getElementById("srcTenant")) cfg.tenant = elVal("srcTenant") || "";
        if (document.getElementById("srcCluster")) cfg.cluster = elVal("srcCluster") || "";
        if (document.getElementById("srcSchema")) cfg.schema = elVal("srcSchema") || "";
        if (document.getElementById("srcServiceName")) cfg.serviceName = elVal("srcServiceName") || "";
        if (document.getElementById("srcDsn")) cfg.dsn = elVal("srcDsn") || "";
        if (document.getElementById("srcUri")) cfg.uri = elVal("srcUri") || "";
        if (document.getElementById("srcAuthSource")) cfg.authSource = elVal("srcAuthSource") || "admin";
        if (document.getElementById("srcRedisDb")) cfg.db = Number(elVal("srcRedisDb")) || 0;
        if (document.getElementById("srcToken")) cfg.token = elVal("srcToken") || "";
        if (document.getElementById("srcMilvusRest")) cfg.useRestApi = elVal("srcMilvusRest") === "1";
        if (document.getElementById("srcSsl")) cfg.ssl = elVal("srcSsl") === "1";
      }
    };

    const dz = document.getElementById("dsFileDropzone");
    const dzInput = document.getElementById("dsFileDropInput");
    const handleQuickUpload = async (file) => {
      if (!file) return;
      try {
        const res = await api.quickUploadFileDatasource(file);
        showToast(`已导入：${res.dataset?.name || res.datasource?.name || file.name}`, "ok");
        await this.ctx.refreshAll();
        if (res.dataset?.id) {
          this.tab = "datasets";
          this.selectedId = res.dataset.id;
          this.draft = JSON.parse(JSON.stringify(res.dataset));
        } else if (res.datasource?.id) {
          this.selectedId = res.datasource.id;
          this.draft = JSON.parse(JSON.stringify(res.datasource));
        }
        this.render();
      } catch (err) { showToast(err.message, "danger"); }
    };
    document.getElementById("btnDsDropPick")?.addEventListener("click", (e) => { e.stopPropagation(); dzInput?.click(); });
    dz?.addEventListener("click", () => dzInput?.click());
    dz?.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("is-dragover"); });
    dz?.addEventListener("dragleave", () => dz.classList.remove("is-dragover"));
    dz?.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("is-dragover");
      const file = e.dataTransfer?.files?.[0];
      if (file) handleQuickUpload(file);
    });
    dzInput?.addEventListener("change", () => {
      const file = dzInput.files?.[0];
      dzInput.value = "";
      if (file) handleQuickUpload(file);
    });

    document.getElementById("srcType").addEventListener("change", (e) => {
      const nextType = e.target.value;
      const nextMeta = this._getSourceMeta(nextType);
      d.name = document.getElementById("srcName").value.trim();
      d.description = document.getElementById("srcDesc").value.trim();
      d.type = nextType;
      cfg.port = nextMeta.default_port || 0;
      cfg.compatMode = (nextMeta.compat_modes || [])[0] || "";
      if (nextType === "milvus" && !cfg.database) cfg.database = "default";
      this.renderEditor();
    });
    document.getElementById("srcCompatMode")?.addEventListener("change", (e) => {
      syncSourceDraft();
      const nextCompat = e.target.value;
      cfg.compatMode = nextCompat;
      if (meta.default_ports && meta.default_ports[nextCompat]) {
        cfg.port = meta.default_ports[nextCompat];
      }
      this.renderEditor();
    });
    const updatePathPreview = () => {
      const inp = document.getElementById("srcSqlitePath") || document.getElementById("srcFilePath");
      const aliasSel = document.getElementById("srcDirAlias");
      const prevEl = document.getElementById("srcPathResolvedPreview");
      if (!inp) return;
      const composed = this._composePathWithAlias(aliasSel?.value || "", inp.value);
      cfg.path = composed;
      if (prevEl) {
        if (composed.includes("${")) {
          prevEl.textContent = `→ ${this._resolvePreviewValue(composed)}`;
          prevEl.style.display = "";
        } else {
          prevEl.style.display = "none";
        }
      }
    };
    document.getElementById("srcDirAlias")?.addEventListener("change", (e) => {
      const nextAlias = e.target.value;
      const inp = document.getElementById("srcSqlitePath") || document.getElementById("srcFilePath");
      if (inp) {
        if (nextAlias) {
          // 从当前已存路径提取相对子路径（或文件名），无缝挂载至新别名
          const resolved = this._resolvePreviewValue(cfg.path || inp.value);
          const autoAliased = this._autoAliasAbsolutePath(resolved, nextAlias);
          const sp = this._splitPathByDirAlias(autoAliased);
          inp.value = sp.alias === nextAlias ? sp.sub : inp.value.replace(/^\$\{[^}]+\}[\\/]?/, "");
          inp.placeholder = "子路径 (如 biz/sales.db)";
        } else {
          inp.value = this._resolvePreviewValue(cfg.path || inp.value);
          inp.placeholder = t("dc.pathPlaceholder");
        }
      }
      updatePathPreview();
    });
    document.getElementById("srcSqlitePath")?.addEventListener("input", updatePathPreview);
    document.getElementById("srcFilePath")?.addEventListener("input", updatePathPreview);

    const openPicker = () => {
      const extMap = {
        duckdb: ".duckdb,.db",
        sqlite: ".db,.sqlite,.sqlite3",
        efile: ".e,.qs,.dt,.dat,.txt",
        excel: ".xlsx,.xls,.xlsm",
      };
      const ext = extMap[d.type] || "";
      const initResolved = this._resolvePreviewValue(cfg.path || "");
      this._openServerFileTreeModal(initResolved, ext, (chosenPath) => {
        // 若所选文件落在已注册目录别名下，自动切换为 `${ALIAS}/相对路径`，实现零手工维护
        const aliased = this._autoAliasAbsolutePath(chosenPath);
        const sp = this._splitPathByDirAlias(aliased);
        cfg.path = aliased;
        const aliasSel = document.getElementById("srcDirAlias");
        const inp = document.getElementById("srcSqlitePath") || document.getElementById("srcFilePath");
        if (aliasSel) aliasSel.value = sp.alias || "";
        if (inp) inp.value = sp.alias ? sp.sub : aliased;
        updatePathPreview();
        if (sp.alias) showToast(`已自动关联目录别名 \${${sp.alias}}`, "ok");
      });
    };
    document.getElementById("btnBrowseDbTree")?.addEventListener("click", openPicker);
    document.getElementById("btnSrcParseUri")?.addEventListener("click", async () => {
      const rawUri = document.getElementById("srcUriQuickInp")?.value.trim();
      if (!rawUri) { showToast("请先输入连接串或文件路径", "info"); return; }
      try {
        const parsed = await api.parseDatasourceUri(rawUri);
        d.type = parsed.type;
        if (!d.id && (!d.name || d.name.startsWith("New"))) d.name = parsed.name || d.name;
        d.config = { ...(parsed.config || {}) };
        showToast(`已解析为 ${parsed.type.toUpperCase()}`, "ok");
        this.renderEditor();
      } catch (err) {
        showToast(err.message || "连接串解析失败", "danger");
      }
    });
    document.getElementById("btnSrcClone")?.addEventListener("click", () => {
      syncSourceDraft();
      this.draft = {
        type: d.type,
        name: `${d.name}_副本`,
        description: d.description || "",
        config: JSON.parse(JSON.stringify(d.config || {})),
      };
      this.selectedId = null;
      this.schemaTables = [];
      this.renderEditor();
      showToast("已复制连接配置，修改后保存为新数据源", "info");
    });
    document.getElementById("chkSchAll")?.addEventListener("change", (e) => {
      const checked = e.target.checked;
      document.querySelectorAll(".sch-tbl-chk").forEach((c) => { c.checked = checked; });
    });
    document.getElementById("btnBatchCreateDs")?.addEventListener("click", async () => {
      const tables = [...document.querySelectorAll(".sch-tbl-chk:checked")].map((c) => c.value);
      if (!tables.length) { showToast("请先勾选要转为数据集的表", "info"); return; }
      try {
        const res = await api.batchCreateDatasets(d.id, tables, "", 0);
        showToast(`已一键生成 ${res.count || tables.length} 个数据集`, "ok");
        await this.ctx.refreshAll();
        this.render();
      } catch (err) {
        showToast(err.message || "批量生成失败", "danger");
      }
    });
    document.getElementById("btnSrcTest").addEventListener("click", async () => {
      syncSourceDraft();
      try {
        const res = await api.testDatasource({ type: d.type, config: d.config });
        showToast(res.message, res.ok ? "ok" : "danger");
        if (res.ok && d.id) await this.loadSchema(d.id);
      } catch (err) { showToast(err.message, "danger"); }
    });
    document.getElementById("btnSrcSave").addEventListener("click", async () => {
      syncSourceDraft();
      try {
        const payload = { name: d.name, type: d.type, config: d.config, description: d.description };
        const saved = d.id ? await api.updateDatasource(d.id, payload) : await api.createDatasource(payload);
        this.draft = saved; this.selectedId = saved.id;
        showToast(t("msg.saved"), "ok");
        await this.ctx.refreshAll();
        await this.loadSchema(saved.id);
        this.render();
      } catch (err) { showToast(err.message, "danger"); }
    });
    document.getElementById("btnSrcDel")?.addEventListener("click", async () => {
      let impactMsg = t("modal.deleteTarget", { name: d.name });
      try {
        const usage = await api.getDatasourceUsage(d.id);
        if (usage && usage.total_refs > 0) {
          const dsNames = (usage.datasets || []).slice(0, 6).map((x) => x.name || x.code).join("、");
          const tplNames = (usage.templates || []).slice(0, 6).map((x) => x.name).join("、");
          impactMsg = `⚠ 血缘影响提醒：数据源「${d.name}」正被 ${(usage.datasets || []).length} 个数据集${dsNames ? `（${dsNames}）` : ""} 与 ${(usage.templates || []).length} 个模板${tplNames ? `（${tplNames}）` : ""} 引用。确定强制删除吗？`;
        }
      } catch { /* ignore */ }
      this.ctx.confirmDanger(t("modal.confirmDelete"), impactMsg, async () => {
        await api.deleteDatasource(d.id);
        this.draft = null; this.selectedId = null;
        showToast(t("msg.deleted"), "ok");
        await this.ctx.refreshAll();
        this.render();
      });
    });
  }

  _renderDictEditor(panel) {
    const d = this.draft;
    const sources = this.ctx.getSources();
    const items = (d.items = d.items || []);

    const itemsRows = items
      .map(
        (it, idx) => `
      <tr>
        <td class="cell-edit"><input class="mono" data-didx="${idx}" data-dk="value" value="${it.value || ""}" /></td>
        <td class="cell-edit"><input data-didx="${idx}" data-dk="label" value="${it.label || ""}" /></td>
        <td class="cell-edit"><input class="mono" data-didx="${idx}" data-dk="color" value="${it.color || ""}" placeholder="#047857" /></td>
        <td style="text-align:center;"><button class="btn btn-xs btn-ghost" data-ddel="${idx}">✕</button></td>
      </tr>
    `
      )
      .join("");

    panel.innerHTML = `
      <div class="panel-head">
        <div class="toolbar-inline" style="flex:1;min-width:0;">
          <input class="ctrl-input" id="dictName" value="${d.name || ""}" style="width:160px;" />
          <input class="ctrl-input mono" id="dictCode" value="${d.code || ""}" style="width:130px;" />
          <select class="ctrl-select" id="dictType" style="width:90px;">
            <option value="static" ${d.type !== "sql" && d.type !== "api" ? "selected" : ""}>STATIC</option>
            <option value="sql" ${d.type === "sql" ? "selected" : ""}>SQL</option>
            <option value="api" ${d.type === "api" ? "selected" : ""}>API</option>
          </select>
        </div>
        <div class="toolbar-inline">
          <button class="btn btn-primary" id="btnDictSave">${t("act.save")}</button>
          ${d.id ? `<button class="btn btn-danger" id="btnDictDel">${t("act.delete")}</button>` : ""}
        </div>
      </div>

      <div class="ds-editor-split">
        ${
          d.type === "sql"
            ? `
          <div class="prop-grid" style="grid-template-columns:90px 1fr;">
            <label>${t("dc.sources")}</label>
            <select class="ctrl-select" id="dictSourceId">
              <option value="">—</option>
              ${sources.map((s) => `<option value="${s.id}" ${s.id === d.datasource_id ? "selected" : ""}>${s.name}</option>`).join("")}
            </select>
          </div>
          <textarea class="ctrl-textarea mono" id="dictSqlText" rows="5" placeholder="SELECT col AS value, col AS label FROM table">${d.sql_text || ""}</textarea>
        `
            : d.type === "api"
            ? `
          <div class="prop-grid" style="grid-template-columns:90px 1fr;">
            <label>API 配置</label>
            <textarea class="ctrl-textarea mono" id="dictSqlText" rows="5" placeholder='https://api.example.com/dict 或 {"url":"https://...","valueField":"code","labelField":"name","dataPath":"data"}'>${d.sql_text || ""}</textarea>
          </div>
        `
            : `
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span class="prop-title" style="margin:0;">${t("dc.dictItems")}</span>
            <button class="btn btn-xs" id="btnAddDictItem">+${t("act.add")}</button>
          </div>
          <div class="table-wrap" style="border:1px solid var(--border-subtle);border-radius:4px;">
            <table class="data-table">
              <thead><tr><th style="width:150px;">value</th><th>label</th><th style="width:120px;">color</th><th style="width:36px;"></th></tr></thead>
              <tbody>${itemsRows || `<tr><td colspan="4" class="empty-cell">${t("msg.noData")}</td></tr>`}</tbody>
            </table>
          </div>
        `
        }
      </div>
    `;

    const syncDict = () => {
      d.name = document.getElementById("dictName").value.trim();
      d.code = document.getElementById("dictCode").value.trim();
      d.type = document.getElementById("dictType").value;
      if (d.type === "sql") {
        const sid = document.getElementById("dictSourceId")?.value;
        d.datasource_id = sid ? Number(sid) : null;
        d.sql_text = document.getElementById("dictSqlText")?.value || "";
      } else if (d.type === "api") {
        d.datasource_id = null;
        d.sql_text = document.getElementById("dictSqlText")?.value || "";
      }
    };

    document.getElementById("dictType").addEventListener("change", () => { syncDict(); this.renderEditor(); });
    panel.querySelectorAll("[data-didx]").forEach((el) => {
      el.addEventListener("change", () => { items[Number(el.dataset.didx)][el.dataset.dk] = el.value; });
    });
    panel.querySelectorAll("[data-ddel]").forEach((btn) => {
      btn.addEventListener("click", () => { syncDict(); items.splice(Number(btn.dataset.ddel), 1); this.renderEditor(); });
    });
    document.getElementById("btnAddDictItem")?.addEventListener("click", () => {
      syncDict();
      items.push({ value: "", label: "", color: "" });
      this.renderEditor();
    });
    document.getElementById("btnDictSave").addEventListener("click", async () => {
      syncDict();
      try {
        const payload = { name: d.name, code: d.code, type: d.type, datasource_id: d.datasource_id, items: d.items, sql_text: d.sql_text || "", description: d.description || "" };
        const saved = d.id ? await api.updateDictionary(d.id, payload) : await api.createDictionary(payload);
        this.draft = saved; this.selectedId = saved.id;
        showToast(t("msg.saved"), "ok");
        await this.ctx.refreshAll();
        this.render();
      } catch (err) { showToast(err.message, "danger"); }
    });
    document.getElementById("btnDictDel")?.addEventListener("click", () => {
      this.ctx.confirmDanger(t("modal.confirmDelete"), t("modal.deleteTarget", { name: d.name }), async () => {
        await api.deleteDictionary(d.id);
        this.draft = null; this.selectedId = null;
        showToast(t("msg.deleted"), "ok");
        await this.ctx.refreshAll();
        this.render();
      });
    });
  }

  _renderDatasetEditor(panel) {
    const d = this.draft;
    const sources = this.ctx.getSources();
    const params = (d.params = d.params || []);
    const cfg = (d.config = d.config || {});

    const paramRowsHtml = params
      .map(
        (p, idx) => `
        <tr>
          <td class="cell-edit"><input class="mono" data-pidx="${idx}" data-pk="name" value="${p.name || ""}" /></td>
          <td class="cell-edit"><input data-pidx="${idx}" data-pk="label" value="${p.label || ""}" /></td>
          <td class="cell-edit">
            <select data-pidx="${idx}" data-pk="type">
              <option value="text" ${p.type === "text" ? "selected" : ""}>text</option>
              <option value="select" ${p.type === "select" ? "selected" : ""}>select</option>
              <option value="date" ${p.type === "date" ? "selected" : ""}>date</option>
            </select>
          </td>
          <td class="cell-edit"><input data-pidx="${idx}" data-pk="default" value="${p.default ?? ""}" /></td>
          <td class="cell-edit"><input data-pidx="${idx}" data-pk="options" value="${Array.isArray(p.options) ? p.options.join(",") : ""}" /></td>
          <td style="text-align:center;"><button class="btn btn-xs btn-ghost" data-pdel="${idx}">✕</button></td>
        </tr>
      `
      )
      .join("");

    let previewHtml = `<tr><td class="empty-cell">${t("msg.noData")}</td></tr>`;
    let previewHead = "";
    if (this.previewResult && this.previewResult.fields && this.previewResult.fields.length) {
      previewHead = `<tr>${this.previewResult.fields.map((f) => `<th class="mono">${_escDc(f)}</th>`).join("")}</tr>`;
      previewHtml = this.previewResult.rows
        .slice(0, 50)
        .map((r) => `<tr>${this.previewResult.fields.map((f) => {
          const val = _escDc(r[f] ?? "");
          return `<td class="${typeof r[f] === "number" ? "num mono" : ""}" title="${val}">${val}</td>`;
        }).join("")}</tr>`)
        .join("");
    }

    const rt = (d.realtime = d.realtime || { enabled: true, mode: "event", interval_sec: 5, watermark_sql: "", source_tables: [] });
    const rtMode = rt.mode || "event";

    panel.innerHTML = `
      <div class="panel-head">
        <div class="toolbar-inline" style="flex:1;min-width:0;">
          <input class="ctrl-input" id="dsName" value="${d.name || ""}" style="width:140px;" />
          <input class="ctrl-input mono" id="dsCode" value="${d.code || ""}" style="width:108px;" placeholder="code" />
          <select class="ctrl-select" id="dsType" style="width:94px;">
            <option value="sql" ${d.type === "sql" ? "selected" : ""}>SQL</option>
            <option value="procedure" ${d.type === "procedure" ? "selected" : ""}>存储过程</option>
            <option value="mongodb" ${d.type === "mongodb" ? "selected" : ""}>MongoDB</option>
            <option value="redis" ${d.type === "redis" ? "selected" : ""}>Redis</option>
            <option value="milvus" ${d.type === "milvus" ? "selected" : ""}>Milvus</option>
            <option value="efile" ${d.type === "efile" ? "selected" : ""}>E 文件</option>
            <option value="excel" ${d.type === "excel" ? "selected" : ""}>Excel</option>
            <option value="api" ${d.type === "api" ? "selected" : ""}>API</option>
            <option value="json" ${d.type === "json" ? "selected" : ""}>JSON</option>
            <option value="csv" ${d.type === "csv" ? "selected" : ""}>CSV</option>
            <option value="federated" ${d.type === "federated" ? "selected" : ""}>联邦关联</option>
          </select>
          <select class="ctrl-select" id="dsSourceId" style="max-width:170px;">
            <option value="">—</option>
            ${sources.map((s) => `<option value="${s.id}" ${s.id === d.datasource_id ? "selected" : ""}>${s.name} (${s.type})</option>`).join("")}
          </select>
          <select class="ctrl-select" id="dsCacheTtl" style="width:78px;" title="${t("dc.cacheTtl")}">
            ${[0, 15, 30, 60, 300].map((s) => `<option value="${s}" ${(cfg.cacheTtl || 0) === s ? "selected" : ""}>${s === 0 ? "0s" : `${s}s`}</option>`).join("")}
          </select>
        </div>
        <div class="toolbar-inline">
          <button class="btn btn-xs" id="btnDsSample">${t("dc.sampleQuery")}</button>
          <button class="btn btn-xs" id="btnDsFedWizard" title="零 SQL 跨源联邦哈希 Join 配置向导">联邦向导</button>
          <button class="btn btn-xs" id="btnDsAiSql">${t("act.aiSql")}</button>
          <button class="btn btn-xs" id="btnDsVisualSql">${t("act.visualSql")}</button>
          <button class="btn btn-xs" id="btnDsErBuilder">多表ER</button>
          <button class="btn btn-xs" id="btnDsDriftCheck">断链体检</button>
          ${d.id ? `<button class="btn btn-xs" id="btnDsSmartRpt">${t("act.smartReport")}</button><button class="btn btn-xs" id="btnDsSmartBi">${t("act.smartBi")}</button><button class="btn btn-xs" id="btnDsSmartDoc">智能文档</button>` : ""}
          <label style="display:inline-flex;align-items:center;gap:3px;font-size:11px;color:var(--text-secondary);cursor:pointer;white-space:nowrap;" title="按普通用户角色预览脱敏效果"><input type="checkbox" id="chkDsForceMask" ${this._forceMaskPreview ? "checked" : ""} />脱敏预览</label>
          <button class="btn btn-xs" id="btnDsRun">${t("act.run")}</button>
          <button class="btn btn-xs btn-primary" id="btnDsSave">${t("act.save")}</button>
          ${d.id ? `<button class="btn btn-xs btn-danger" id="btnDsDel">${t("act.delete")}</button>` : ""}
        </div>
      </div>

      <div class="ds-editor-split">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <div id="dsQuickTablesBar" style="display:none;flex-wrap:wrap;gap:4px;align-items:center;"></div>
          <span style="margin-left:auto;display:inline-flex;gap:4px;align-items:center;font-size:11px;color:var(--text-tertiary);">
            系统变量:
            <button type="button" class="mini-tag mono" data-ds-sysvar=":sys_user" title="插入当前登录用户名变量">:sys_user</button>
            <button type="button" class="mini-tag mono" data-ds-sysvar=":sys_tenant" title="插入当前租户编码变量">:sys_tenant</button>
          </span>
        </div>
        <textarea class="ctrl-textarea mono" id="dsQueryText" rows="4" placeholder="${QUERY_TEMPLATES[d.type] || t("dc.sqlPlaceholder")}">${d.query_text || ""}</textarea>

        <div class="toolbar-inline" style="gap:6px;flex-wrap:wrap;padding:5px 8px;border:1px solid var(--border-subtle);border-radius:4px;background:var(--bg-subtle);">
          <span style="font-size:11px;font-weight:600;color:var(--text-secondary);">实时同步</span>
          <select class="ctrl-select" id="dsRtMode" style="height:24px;width:160px;">
            <option value="event" ${rtMode === "event" ? "selected" : ""}>仅写回 / Webhook</option>
            <option value="poll_hash" ${rtMode === "poll_hash" ? "selected" : ""}>按需指纹轮询</option>
            <option value="poll_watermark" ${rtMode === "poll_watermark" ? "selected" : ""}>按需水线SQL轮询</option>
            <option value="off" ${rtMode === "off" ? "selected" : ""}>关闭</option>
          </select>
          <input type="number" class="ctrl-input mono" id="dsRtInterval" value="${rt.interval_sec || 5}" min="2" max="3600" style="width:58px;height:24px;${rtMode.startsWith("poll_") ? "" : "display:none;"}" title="轮询周期(秒)" />
          <input class="ctrl-input mono" id="dsRtWatermark" value="${String(rt.watermark_sql || "").replace(/"/g, "&quot;")}" placeholder="水线SQL: SELECT MAX(id), COUNT(1) FROM tbl" style="flex:1;min-width:180px;height:24px;${rtMode === "poll_watermark" ? "" : "display:none;"}" />
          <button type="button" class="btn btn-xs" id="btnDsCopyWebhook" title="复制 Webhook 推送示例">Webhook</button>
          <span id="dsUsageBar" style="margin-left:auto;font-size:11px;color:var(--text-secondary);"></span>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span class="prop-title" style="margin:0;">${t("dc.params")}</span>
          <button class="btn btn-xs" id="btnAddParam">+${t("act.add")}</button>
        </div>
        <div style="max-height:108px;overflow:auto;border:1px solid var(--border-subtle);border-radius:4px;flex-shrink:0;">
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:104px;">${t("dc.paramName")}</th>
                <th style="width:104px;">${t("dc.paramLabel")}</th>
                <th style="width:86px;">${t("dc.paramType")}</th>
                <th style="width:94px;">${t("dc.paramDefault")}</th>
                <th>${t("dc.paramOptions")}</th>
                <th style="width:36px;"></th>
              </tr>
            </thead>
            <tbody>${paramRowsHtml || `<tr><td colspan="6" class="empty-cell">${t("msg.noData")}</td></tr>`}</tbody>
          </table>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span class="prop-title" style="margin:0;">字段语义 (${(d.fields || []).length})</span>
          <button type="button" class="btn btn-xs" id="btnDsInferMeta">自动推导</button>
        </div>
        <div style="max-height:132px;overflow:auto;border:1px solid var(--border-subtle);border-radius:4px;flex-shrink:0;">
          <table class="data-table meta-inline-table">
            <thead>
              <tr>
                <th style="width:110px;">物理列</th>
                <th style="width:100px;">中文名</th>
                <th style="width:74px;">角色</th>
                <th style="width:72px;">聚合</th>
                <th style="width:82px;">格式</th>
                <th style="width:56px;">单位</th>
                <th style="width:78px;">脱敏</th>
              </tr>
            </thead>
            <tbody id="dsFieldMetaBody">
              ${(() => {
                const flds = d.fields || [];
                const fm = (d.field_meta = d.field_meta || {});
                if (!flds.length) return `<tr><td colspan="7" class="empty-cell">—</td></tr>`;
                const escA = (s) => String(s ?? "").replace(/"/g, "&quot;");
                return flds.map((fn) => {
                  const m = fm[fn] || { label: fn, role: "dim", agg: "sum", format: "text", unit: "", maskRule: "none" };
                  return `<tr data-fm-field="${escA(fn)}">
                    <td class="mono" style="font-size:11.5px;">${escA(fn)}</td>
                    <td class="meta-cell-edit"><input data-fm-k="label" value="${escA(m.label || fn)}" /></td>
                    <td class="meta-cell-edit"><select data-fm-k="role">${[["dim","维度"],["time","时间"],["metric","指标"],["geo","地理"],["key","主键"]].map(([v,l]) => `<option value="${v}" ${(m.role||"dim")===v?"selected":""}>${l}</option>`).join("")}</select></td>
                    <td class="meta-cell-edit"><select data-fm-k="agg">${[["sum","SUM"],["avg","AVG"],["count","COUNT"],["max","MAX"],["min","MIN"]].map(([v,l]) => `<option value="${v}" ${(m.agg||"sum")===v?"selected":""}>${l}</option>`).join("")}</select></td>
                    <td class="meta-cell-edit"><select data-fm-k="format">${[["text","文本"],["number0","整数"],["number1","1位小数"],["number2","2位小数"],["currency","金额"],["percent","百分比"]].map(([v,l]) => `<option value="${v}" ${(m.format||"text")===v?"selected":""}>${l}</option>`).join("")}</select></td>
                    <td class="meta-cell-edit"><input data-fm-k="unit" value="${escA(m.unit || "")}" placeholder="—" /></td>
                    <td class="meta-cell-edit"><select data-fm-k="maskRule">${[["none","无"],["phone","手机"],["idcard","身份证"],["name","姓名"],["email","邮箱"],["bankcard","银行卡"]].map(([v,l]) => `<option value="${v}" ${(m.maskRule||"none")===v?"selected":""}>${l}</option>`).join("")}</select></td>
                  </tr>`;
                }).join("");
              })()}
            </tbody>
          </table>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <span class="prop-title" style="margin:0;">计算列 / 窗口算子 (${(cfg.computedColumns || []).length})</span>
          <div class="toolbar-inline">
            <select class="ctrl-select" id="selDsWinPreset" style="height:22px;width:152px;font-size:11px;">
              <option value="">+ 窗口算子模板...</option>
              <option value="RUNNING_SUM">RUNNING_SUM (累计求和)</option>
              <option value="PCT_TOTAL">PCT_TOTAL (占比 %)</option>
              <option value="RANK">RANK (降序排名)</option>
              <option value="MOM">MOM (环比 %)</option>
              <option value="YOY">YOY (同比 %)</option>
            </select>
            <button type="button" class="btn btn-xs" id="btnAddComputedCol">+计算列</button>
          </div>
        </div>
        <div style="max-height:96px;overflow:auto;border:1px solid var(--border-subtle);border-radius:4px;flex-shrink:0;">
          <table class="data-table meta-inline-table">
            <thead>
              <tr><th style="width:120px;">新列名</th><th>计算表达式 (如 RUNNING_SUM(revenue) / a * b)</th><th style="width:36px;"></th></tr>
            </thead>
            <tbody id="dsComputedBody">
              ${(() => {
                const ccols = (cfg.computedColumns = Array.isArray(cfg.computedColumns) ? cfg.computedColumns : []);
                if (!ccols.length) return `<tr><td colspan="3" class="empty-cell">—</td></tr>`;
                const escA = (s) => String(s ?? "").replace(/"/g, "&quot;");
                return ccols.map((c, idx) => `<tr data-cc-idx="${idx}">
                  <td class="meta-cell-edit"><input class="mono" data-cck="name" value="${escA(c.name || "")}" placeholder="cum_val" /></td>
                  <td class="meta-cell-edit"><input class="mono" data-cck="expr" value="${escA(c.expr || "")}" placeholder="RUNNING_SUM(amount)" /></td>
                  <td style="text-align:center;"><button type="button" class="btn btn-xs btn-ghost" data-cc-del="${idx}">✕</button></td>
                </tr>`).join("");
              })()}
            </tbody>
          </table>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span class="prop-title" style="margin:0;">${t("dc.previewData")}</span>
          <span class="mono" style="font-size:11.5px;color:var(--text-secondary);">
            ${this.previewResult ? `${t("msg.rowsCount", { n: this.previewResult.total })} · ${this.previewResult.elapsed_ms ?? 0}ms` : `${(d.fields || []).length} fields`}
          </span>
        </div>
        <div class="table-wrap" style="border:1px solid var(--border-subtle);border-radius:4px;">
          <table class="data-table">
            <thead>${previewHead}</thead>
            <tbody>${previewHtml}</tbody>
          </table>
        </div>
      </div>
    `;

    const syncDs = () => {
      d.name = document.getElementById("dsName").value.trim();
      d.code = document.getElementById("dsCode").value.trim();
      d.type = document.getElementById("dsType").value;
      const sid = document.getElementById("dsSourceId").value;
      d.datasource_id = sid ? Number(sid) : null;
      d.query_text = document.getElementById("dsQueryText").value;
      cfg.cacheTtl = Number(document.getElementById("dsCacheTtl").value) || 0;
      const m = document.getElementById("dsRtMode")?.value || "event";
      d.realtime = {
        enabled: m !== "off",
        mode: m,
        interval_sec: Math.max(2, Number(document.getElementById("dsRtInterval")?.value) || 5),
        watermark_sql: (document.getElementById("dsRtWatermark")?.value || "").trim(),
        source_tables: Array.isArray(rt.source_tables) ? rt.source_tables : [],
      };
    };

    document.getElementById("dsRtMode")?.addEventListener("change", (e) => {
      const m = e.target.value;
      const iv = document.getElementById("dsRtInterval");
      const wm = document.getElementById("dsRtWatermark");
      if (iv) iv.style.display = m.startsWith("poll_") ? "" : "none";
      if (wm) wm.style.display = m === "poll_watermark" ? "" : "none";
      syncDs();
    });
    document.getElementById("btnDsCopyWebhook")?.addEventListener("click", async () => {
      syncDs();
      const cmd = `curl -X POST "${window.location.origin}/api/realtime/notify" -H "Content-Type: application/json" -d '{"dataset_codes":["${d.code || "ds_code"}"]}'`;
      await safeCopyText(cmd).catch(() => {});
      showToast("已复制 Webhook 实时通知命令", "ok");
    });
    if (d.id && d.code) {
      api.getDatasetUsage(d.code).then((u) => {
        const box = document.getElementById("dsUsageBar");
        if (!box) return;
        const rN = (u.reports || []).length;
        const bN = (u.dashboards || []).length;
        const dN = (u.documents || []).length;
        const names = [...(u.reports || []), ...(u.dashboards || []), ...(u.documents || [])].map((x) => x.name).join("、");
        box.textContent = u.total ? `引用: 表单${rN} · 大屏${bN} · 文档${dN}` : "未绑定模板";
        box.title = names || "尚未被表单/大屏/文档引用";
      }).catch(() => {});
    }

    const loadQuickTables = async () => {
      const bar = document.getElementById("dsQuickTablesBar");
      if (!bar || !d.datasource_id) return;
      const src = sources.find((s) => s.id === d.datasource_id);
      if (!src || !["efile", "excel", "sqlite"].includes(src.type)) {
        bar.style.display = "none";
        return;
      }
      try {
        const res = await api.datasourceSchema(src.id);
        const tbls = res.tables || [];
        if (!tbls.length) { bar.style.display = "none"; return; }
        bar.style.display = "flex";
        bar.innerHTML = `<span style="font-size:11px;color:var(--text-secondary);">表块/Sheet:</span>` +
          tbls.slice(0, 10).map((tb) => `<button type="button" class="mini-tag" data-qtbl="${tb.name.replace(/"/g, "&quot;")}">${tb.name}</button>`).join("");
        bar.querySelectorAll("[data-qtbl]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const tname = btn.dataset.qtbl;
            const ta = document.getElementById("dsQueryText");
            const safeT = tname.replace(/[^a-zA-Z0-9_\u4e00-\u9fff]+/g, "_");
            const nextQ = d.type === "sql" ? `SELECT * FROM "${safeT}" LIMIT 50` : tname;
            d.query_text = nextQ;
            if (ta) ta.value = nextQ;
          });
        });
      } catch {
        bar.style.display = "none";
      }
    };
    loadQuickTables();

    document.getElementById("dsSourceId")?.addEventListener("change", () => {
      syncDs();
      const src = sources.find((s) => s.id === d.datasource_id);
      if (src) {
        const qk = this._getSourceMeta(src.type).query_kind || "sql";
        if (["mongodb", "redis", "milvus", "efile", "excel"].includes(qk) && d.type !== qk) {
          d.type = qk;
          if (!d.query_text.trim() || d.query_text.trim().toUpperCase().startsWith("SELECT")) {
            d.query_text = QUERY_TEMPLATES[qk] || "";
          }
          this.renderEditor();
        }
      }
    });
    document.getElementById("dsType")?.addEventListener("change", () => {
      syncDs();
      this.renderEditor();
    });
    document.getElementById("btnDsSample")?.addEventListener("click", () => {
      syncDs();
      const tpl = d.type === "federated"
        ? JSON.stringify({ left: "sales", right: "region_summary", joinType: "left", leftKey: "region", rightKey: "region", rightPrefix: "rs_" }, null, 2)
        : (QUERY_TEMPLATES[d.type] || QUERY_TEMPLATES.sql);
      d.query_text = tpl;
      const ta = document.getElementById("dsQueryText");
      if (ta) ta.value = tpl;
    });
    document.getElementById("btnDsFedWizard")?.addEventListener("click", () => {
      const allDs = (this.ctx.getDatasets() || []).filter((x) => x.code !== d.code);
      if (allDs.length < 2) { showToast("至少需要 2 个已有数据集才能配置联邦关联", "warn"); return; }
      let curSpec = {};
      try { curSpec = JSON.parse(document.getElementById("dsQueryText")?.value || "{}"); } catch { curSpec = {}; }
      const dsOpts = (sel) => allDs.map((x) => `<option value="${_escDc(x.code)}" ${x.code === sel ? "selected" : ""}>${_escDc(x.name)} (${_escDc(x.code)})</option>`).join("");
      this.ctx.openModal(
        "跨源联邦数据集向导（零 SQL 哈希 Join）",
        `<div class="prop-grid" style="grid-template-columns:96px 1fr;">
          <label>左数据集</label><select class="ctrl-select" id="fedLeftDs">${dsOpts(curSpec.left || allDs[0]?.code)}</select>
          <label>右数据集</label><select class="ctrl-select" id="fedRightDs">${dsOpts(curSpec.right || allDs[1]?.code)}</select>
          <label>Join 方式</label>
          <select class="ctrl-select" id="fedJoinType">
            <option value="left" ${(curSpec.joinType || "left") === "left" ? "selected" : ""}>LEFT JOIN（保留左表全部行）</option>
            <option value="inner" ${curSpec.joinType === "inner" ? "selected" : ""}>INNER JOIN（仅保留匹配行）</option>
            <option value="right" ${curSpec.joinType === "right" ? "selected" : ""}>RIGHT JOIN（保留右表全部行）</option>
          </select>
          <label>左关联字段</label>
          <div style="display:flex;gap:4px;">
            <select class="ctrl-select mono" id="fedLeftKeySel" style="flex:1;"></select>
            <input class="ctrl-input mono" id="fedLeftKey" value="${_escDc(curSpec.leftKey || "")}" placeholder="或手填字段" style="width:110px;display:none;" />
          </div>
          <label>右关联字段</label>
          <div style="display:flex;gap:4px;">
            <select class="ctrl-select mono" id="fedRightKeySel" style="flex:1;"></select>
            <input class="ctrl-input mono" id="fedRightKey" value="${_escDc(curSpec.rightKey || "")}" placeholder="或手填字段" style="width:110px;display:none;" />
          </div>
          <label>右表冲突前缀</label><input class="ctrl-input mono" id="fedPrefix" value="${_escDc(curSpec.rightPrefix ?? "r_")}" placeholder="r_" />
        </div>`,
        `<button class="btn" id="mdlFedCancel">${t("act.cancel")}</button>
         <button class="btn btn-primary" id="mdlFedApply">生成并试运行</button>`
      );
      const syncKeySelect = (dsCode, selId, inpId, preferred) => {
        const dsObj = allDs.find((x) => x.code === dsCode);
        const flds = Array.isArray(dsObj?.fields) ? dsObj.fields : [];
        const sel = document.getElementById(selId);
        const inp = document.getElementById(inpId);
        if (!sel || !inp) return;
        sel.innerHTML = flds.map((f) => `<option value="${_escDc(f)}">${_escDc(f)}</option>`).join("") + `<option value="__custom__">自定义输入...</option>`;
        if (preferred && flds.includes(preferred)) {
          sel.value = preferred;
          inp.style.display = "none";
          inp.value = preferred;
        } else if (flds.length && !preferred) {
          sel.value = flds[0];
          inp.style.display = "none";
          inp.value = flds[0];
        } else {
          sel.value = "__custom__";
          inp.style.display = "";
          inp.value = preferred || "";
        }
      };
      const leftDsEl = document.getElementById("fedLeftDs");
      const rightDsEl = document.getElementById("fedRightDs");
      const bindKeyToggle = (selId, inpId) => {
        const sel = document.getElementById(selId);
        const inp = document.getElementById(inpId);
        sel?.addEventListener("change", () => {
          if (sel.value === "__custom__") { inp.style.display = ""; inp.focus(); }
          else { inp.style.display = "none"; inp.value = sel.value; }
        });
      };
      bindKeyToggle("fedLeftKeySel", "fedLeftKey");
      bindKeyToggle("fedRightKeySel", "fedRightKey");
      const refreshKeys = () => {
        const lDs = allDs.find((x) => x.code === leftDsEl.value);
        const rDs = allDs.find((x) => x.code === rightDsEl.value);
        const lFlds = Array.isArray(lDs?.fields) ? lDs.fields : [];
        const rFlds = Array.isArray(rDs?.fields) ? rDs.fields : [];
        const common = lFlds.find((f) => rFlds.includes(f) && f !== "id") || lFlds[0] || "";
        syncKeySelect(leftDsEl.value, "fedLeftKeySel", "fedLeftKey", curSpec.leftKey || common);
        syncKeySelect(rightDsEl.value, "fedRightKeySel", "fedRightKey", curSpec.rightKey || common);
      };
      refreshKeys();
      leftDsEl?.addEventListener("change", () => { curSpec.leftKey = ""; refreshKeys(); });
      rightDsEl?.addEventListener("change", () => { curSpec.rightKey = ""; refreshKeys(); });

      document.getElementById("mdlFedCancel")?.addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlFedApply")?.addEventListener("click", () => {
        const left = leftDsEl.value;
        const right = rightDsEl.value;
        const joinType = document.getElementById("fedJoinType").value;
        const lSel = document.getElementById("fedLeftKeySel")?.value;
        const rSel = document.getElementById("fedRightKeySel")?.value;
        const leftKey = (lSel === "__custom__" ? document.getElementById("fedLeftKey").value : lSel || "").trim();
        const rightKey = (rSel === "__custom__" ? document.getElementById("fedRightKey").value : rSel || "").trim() || leftKey;
        const rightPrefix = document.getElementById("fedPrefix").value;
        if (!leftKey) { showToast("请选择或填写左关联字段", "warn"); return; }
        const specJson = JSON.stringify({ left, right, joinType, leftKey, rightKey, rightPrefix }, null, 2);
        d.type = "federated";
        d.datasource_id = null;
        d.query_text = specJson;
        const typeEl = document.getElementById("dsType");
        if (typeEl) typeEl.value = "federated";
        const srcEl = document.getElementById("dsSourceId");
        if (srcEl) srcEl.value = "";
        const qEl = document.getElementById("dsQueryText");
        if (qEl) qEl.value = specJson;
        this.ctx.closeModal();
        showToast("已生成联邦关联配置", "ok");
        document.getElementById("btnDsRun")?.click();
      });
    });

    panel.querySelectorAll("[data-pidx]").forEach((el) => {
      el.addEventListener("change", () => {
        const idx = Number(el.dataset.pidx);
        const k = el.dataset.pk;
        params[idx][k] = k === "options" ? (el.value ? el.value.split(",").map((s) => s.trim()) : []) : el.value;
      });
    });
    panel.querySelectorAll("[data-pdel]").forEach((btn) => {
      btn.addEventListener("click", () => { syncDs(); params.splice(Number(btn.dataset.pdel), 1); this.renderEditor(); });
    });
    document.getElementById("btnAddParam").addEventListener("click", () => {
      syncDs();
      params.push({ name: `p${params.length + 1}`, label: "参数", type: "text", default: "", options: [] });
      this.renderEditor();
    });
    document.getElementById("btnDsAiSql")?.addEventListener("click", () => {
      this.ctx.openModal(
        t("act.aiSql"),
        `<input class="ctrl-input" id="aiPromptInp" placeholder="例：按区域汇总销售额排行 / 设备温度巡检" />`,
        `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
         <button class="btn btn-primary" id="mdlAiGo">${t("act.confirm")}</button>`
      );
      document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlAiGo").addEventListener("click", async () => {
        const prompt = document.getElementById("aiPromptInp").value.trim();
        if (!prompt) return;
        try {
          const res = await api.aiSql(prompt, d.datasource_id);
          d.query_text = res.sql;
          this.ctx.closeModal();
          showToast(`SQL (${res.mode})`, "ok");
          this.renderEditor();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });

    document.getElementById("btnDsVisualSql")?.addEventListener("click", async () => {
      syncDs();
      let tables = [];
      if (d.datasource_id) {
        try { tables = (await api.datasourceSchema(d.datasource_id)).tables || []; } catch { tables = []; }
      }
      if (!tables.length) { showToast("当前数据源无可用表", "warn"); return; }
      const firstTbl = tables[0];
      this.ctx.openModal(
        t("act.visualSql"),
        `
          <div class="prop-grid" style="grid-template-columns:76px 1fr;">
            <label>Table</label>
            <select class="ctrl-select" id="qbTbl">${tables.map((tb) => `<option value="${_escDc(tb.name)}">${_escDc(tb.name)}</option>`).join("")}</select>
            <label>Group Col</label>
            <select class="ctrl-select" id="qbDim"><option value="">—</option>${firstTbl.columns.map((c) => `<option value="${_escDc(c.name)}">${_escDc(c.name)}</option>`).join("")}</select>
            <label>Agg Col</label>
            <div class="prop-row2">
              <select class="ctrl-select" id="qbAggOp"><option value="">None</option><option value="SUM">SUM</option><option value="AVG">AVG</option><option value="COUNT">COUNT</option></select>
              <select class="ctrl-select" id="qbAggCol">${firstTbl.columns.map((c) => `<option value="${_escDc(c.name)}">${_escDc(c.name)}</option>`).join("")}</select>
            </div>
            <label>Limit</label>
            <input type="number" class="ctrl-input mono" id="qbLim" value="100" />
          </div>
        `,
        `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
         <button class="btn btn-primary" id="mdlQbOk">${t("act.confirm")}</button>`
      );
      document.getElementById("qbTbl").addEventListener("change", (e) => {
        const tb = tables.find((x) => x.name === e.target.value) || firstTbl;
        const opts = tb.columns.map((c) => `<option value="${_escDc(c.name)}">${_escDc(c.name)}</option>`).join("");
        document.getElementById("qbDim").innerHTML = `<option value="">—</option>${opts}`;
        document.getElementById("qbAggCol").innerHTML = opts;
      });
      document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlQbOk").addEventListener("click", async () => {
        const tbl = document.getElementById("qbTbl").value;
        const dim = document.getElementById("qbDim").value;
        const aggOp = document.getElementById("qbAggOp").value;
        const aggCol = document.getElementById("qbAggCol").value;
        try {
          const res = await api.buildVisualSql({
            table: tbl,
            columns: dim ? [dim] : [],
            aggregations: aggOp ? [{ column: aggCol, op: aggOp, alias: `${aggOp.toLowerCase()}_${aggCol}` }] : [],
            limit: Number(document.getElementById("qbLim").value) || 100,
          });
          d.query_text = res.sql;
          this.ctx.closeModal();
          this.renderEditor();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });

    const syncFieldMetaFromDom = () => {
      const fm = (d.field_meta = d.field_meta || {});
      document.querySelectorAll("#dsFieldMetaBody tr[data-fm-field]").forEach((tr) => {
        const fn = tr.dataset.fmField;
        const cur = fm[fn] || { label: fn, role: "dim", agg: "sum", format: "text", unit: "", dictCode: "", filterType: "select" };
        tr.querySelectorAll("[data-fm-k]").forEach((el) => { cur[el.dataset.fmK] = el.value.trim(); });
        fm[fn] = cur;
      });
    };
    document.getElementById("dsFieldMetaBody")?.addEventListener("change", syncFieldMetaFromDom);
    document.getElementById("btnDsInferMeta")?.addEventListener("click", async () => {
      syncDs();
      if (!d.code || !d.id) { showToast("请先保存数据集后再自动推导", "warn"); return; }
      try {
        const res = await api.inferDatasetMeta(d.code);
        d.fields = res.fields || d.fields;
        d.field_meta = res.field_meta || {};
        showToast("字段语义已推导并保存", "ok");
        await this.ctx.refreshAll();
        this.renderEditor();
      } catch (err) { showToast(err.message, "danger"); }
    });

    document.getElementById("btnDsErBuilder")?.addEventListener("click", async () => {
      syncDs();
      let tables = [];
      if (d.datasource_id) {
        try { tables = (await api.datasourceSchema(d.datasource_id)).tables || []; } catch { tables = []; }
      }
      if (!tables.length) { showToast("当前数据源无可用表", "warn"); return; }
      const tblOpts = tables.map((tb) => `<option value="${tb.name}">${tb.name}</option>`).join("");
      const colOpts = (tname) => ((tables.find((x) => x.name === tname) || tables[0]).columns || []).map((c) => `<option value="${c.name}">${c.name}</option>`).join("");
      const t0 = tables[0].name;
      const t1 = (tables[1] || tables[0]).name;
      this.ctx.openModal(
        "可视化多表关联建模 (ER JOIN)",
        `
          <div class="prop-grid" style="grid-template-columns:80px 1fr;">
            <label>主表 (t0)</label>
            <select class="ctrl-select" id="erBaseTbl">${tblOpts}</select>
            <label>关联方式</label>
            <div style="display:grid;grid-template-columns:86px 1fr;gap:6px;">
              <select class="ctrl-select" id="erJoinType"><option value="LEFT">LEFT JOIN</option><option value="INNER">INNER JOIN</option><option value="RIGHT">RIGHT JOIN</option></select>
              <select class="ctrl-select" id="erJoinTbl">${tables.map((tb, i) => `<option value="${tb.name}" ${i === 1 ? "selected" : ""}>${tb.name}</option>`).join("")}</select>
            </div>
            <label>关联条件</label>
            <div style="display:grid;grid-template-columns:1fr 22px 1fr;gap:4px;align-items:center;">
              <select class="ctrl-select mono" id="erLeftCol">${colOpts(t0)}</select>
              <span style="text-align:center;">=</span>
              <select class="ctrl-select mono" id="erRightCol">${colOpts(t1)}</select>
            </div>
            <label>返回行数</label>
            <input type="number" class="ctrl-input mono" id="erLimit" value="500" min="1" max="5000" />
          </div>
        `,
        `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
         <button class="btn btn-primary" id="mdlErCompile">编译生成 SQL</button>`
      );
      document.getElementById("erBaseTbl").addEventListener("change", (e) => {
        document.getElementById("erLeftCol").innerHTML = colOpts(e.target.value);
      });
      document.getElementById("erJoinTbl").addEventListener("change", (e) => {
        document.getElementById("erRightCol").innerHTML = colOpts(e.target.value);
      });
      document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlErCompile").addEventListener("click", async () => {
        const baseTable = document.getElementById("erBaseTbl").value;
        const joinTable = document.getElementById("erJoinTbl").value;
        const joinType = document.getElementById("erJoinType").value;
        const leftCol = document.getElementById("erLeftCol").value;
        const rightCol = document.getElementById("erRightCol").value;
        const limit = Number(document.getElementById("erLimit").value) || 500;
        const t0Cols = ((tables.find((x) => x.name === baseTable) || {}).columns || []).slice(0, 6).map((c) => ({ tableAlias: "t0", column: c.name }));
        const t1Cols = ((tables.find((x) => x.name === joinTable) || {}).columns || []).slice(0, 3).map((c) => ({ tableAlias: "t1", column: c.name, alias: `${joinTable}_${c.name}` }));
        const spec = {
          baseTable, baseAlias: "t0",
          joins: joinTable && leftCol && rightCol ? [{ table: joinTable, alias: "t1", joinType, leftAlias: "t0", leftCol, rightCol }] : [],
          columns: [...t0Cols, ...t1Cols],
          limit,
        };
        try {
          const res = await api.buildJoinSql(spec);
          d.query_text = res.sql;
          d.model_spec = spec;
          this.ctx.closeModal();
          showToast("已生成多表关联 SQL", "ok");
          this.renderEditor();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });

    document.getElementById("btnDsDriftCheck")?.addEventListener("click", async () => {
      try {
        const res = await api.getSchemaDrift(d.code || "");
        const rows = res.templates || [];
        const bodyHtml = !rows.length
          ? `<div class="empty-cell">所有模板字段绑定完整，未发现断链或未映射列</div>`
          : `<div style="max-height:320px;overflow:auto;border:1px solid var(--border-subtle);border-radius:4px;">
              <table class="data-table">
                <thead><tr><th>模板</th><th>数据集</th><th>断链字段</th><th>新增未用列</th><th style="width:92px;">操作</th></tr></thead>
                <tbody>
                  ${rows.map((r, idx) => `<tr>
                    <td><span class="badge">${r.target_type}</span> ${r.target_name}</td>
                    <td class="mono">${r.dataset_code}</td>
                    <td class="mono" style="color:${r.missing_fields.length ? "var(--danger)" : "var(--text-tertiary)"};">${r.missing_fields.join(", ") || "—"}</td>
                    <td class="mono" style="font-size:11px;">${r.new_fields.slice(0, 4).join(", ") || "—"}</td>
                    <td>${r.new_fields.length ? `<button class="btn btn-xs btn-primary" data-sync-idx="${idx}">追加新列</button>` : "—"}</td>
                  </tr>`).join("")}
                </tbody>
              </table>
            </div>`;
        this.ctx.openModal(
          `Schema 断链体检 (${res.broken_count} 处断链)`,
          bodyHtml,
          `<button class="btn" id="mdlCancel">关闭</button>`
        );
        document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
        document.querySelectorAll("[data-sync-idx]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const item = rows[Number(btn.dataset.syncIdx)];
            if (!item) return;
            try {
              const sres = await api.applySchemaSync({
                target_type: item.target_type,
                target_id: item.target_id,
                dataset_code: item.dataset_code,
                renames: {},
                append_fields: item.new_fields.slice(0, 3),
              });
              showToast(`已同步 ${sres.changed} 处字段（已自动备份版本）`, "ok");
              this.ctx.closeModal();
            } catch (err) { showToast(err.message, "danger"); }
          });
        });
      } catch (err) { showToast(err.message, "danger"); }
    });

    document.getElementById("btnDsSmartRpt")?.addEventListener("click", () => {
      if (this.ctx.onSmartGenerate) this.ctx.onSmartGenerate("report", d.code, `${d.name}表单`);
    });
    document.getElementById("btnDsSmartBi")?.addEventListener("click", () => {
      if (this.ctx.onSmartGenerate) this.ctx.onSmartGenerate("dashboard", d.code, `${d.name}大屏`);
    });
    document.getElementById("btnDsSmartDoc")?.addEventListener("click", () => {
      if (this.ctx.onSmartGenerate) this.ctx.onSmartGenerate("document", d.code, `${d.name}分析报告`);
    });

    const syncComputedFromDom = () => {
      const next = [];
      document.querySelectorAll("#dsComputedBody tr[data-cc-idx]").forEach((tr) => {
        const name = tr.querySelector('[data-cck="name"]')?.value.trim() || "";
        const expr = tr.querySelector('[data-cck="expr"]')?.value.trim() || "";
        if (name || expr) next.push({ name, expr });
      });
      cfg.computedColumns = next;
    };
    document.getElementById("dsComputedBody")?.addEventListener("change", syncComputedFromDom);
    document.querySelectorAll("[data-cc-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        syncDs();
        syncFieldMetaFromDom();
        syncComputedFromDom();
        cfg.computedColumns.splice(Number(btn.dataset.ccDel), 1);
        this.renderEditor();
      });
    });
    document.getElementById("btnAddComputedCol")?.addEventListener("click", () => {
      syncDs();
      syncFieldMetaFromDom();
      syncComputedFromDom();
      cfg.computedColumns = cfg.computedColumns || [];
      cfg.computedColumns.push({ name: `calc_${cfg.computedColumns.length + 1}`, expr: "" });
      this.renderEditor();
    });
    document.getElementById("selDsWinPreset")?.addEventListener("change", (e) => {
      const fn = e.target.value;
      if (!fn) return;
      syncDs();
      syncFieldMetaFromDom();
      syncComputedFromDom();
      const numCol = (d.fields || []).find((f) => (d.field_meta?.[f]?.role === "metric") || /(amount|revenue|val|qty|total|count|price|mw|load)/i.test(f)) || (d.fields || [])[1] || (d.fields || [])[0] || "amount";
      cfg.computedColumns = cfg.computedColumns || [];
      cfg.computedColumns.push({ name: `${fn.toLowerCase()}_${numCol}`, expr: `${fn}(${numCol})` });
      this.renderEditor();
    });
    document.querySelectorAll("[data-ds-sysvar]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ta = document.getElementById("dsQueryText");
        if (!ta) return;
        const tok = btn.dataset.dsSysvar;
        const s = ta.selectionStart ?? ta.value.length;
        const ePos = ta.selectionEnd ?? ta.value.length;
        ta.value = ta.value.slice(0, s) + tok + ta.value.slice(ePos);
        ta.focus();
        ta.selectionStart = ta.selectionEnd = s + tok.length;
      });
    });
    document.getElementById("chkDsForceMask")?.addEventListener("change", (e) => {
      this._forceMaskPreview = e.target.checked;
    });

    document.getElementById("btnDsRun").addEventListener("click", async () => {
      syncDs();
      syncFieldMetaFromDom();
      syncComputedFromDom();
      const forceMask = Boolean(document.getElementById("chkDsForceMask")?.checked);
      this._forceMaskPreview = forceMask;
      try {
        const res = await api.previewDataset({
          datasource_id: d.datasource_id, type: d.type, query_text: d.query_text,
          params_def: d.params, runtime_params: forceMask ? { __force_mask: 1 } : {},
          config: cfg, field_meta: d.field_meta || {}, limit: 100,
        });
        this.previewResult = res;
        if (res.fields && res.fields.length) d.fields = res.fields;
        showToast(`${t("msg.rowsCount", { n: res.total })} (${res.elapsed_ms ?? 0}ms)`, "ok");
        this.renderEditor();
      } catch (err) { showToast(err.message, "danger"); }
    });
    document.getElementById("btnDsSave").addEventListener("click", async () => {
      syncDs();
      syncFieldMetaFromDom();
      syncComputedFromDom();
      try {
        const payload = {
          datasource_id: d.datasource_id, name: d.name, code: d.code,
          scene_code: d.scene_code || this.ctx.getActiveScene?.() || "general",
          type: d.type, query_text: d.query_text,
          params: d.params || [], fields: d.fields || [], config: cfg, realtime: d.realtime,
          field_meta: d.field_meta || {}, model_spec: d.model_spec || {},
        };
        const saved = d.id ? await api.updateDataset(d.id, payload) : await api.createDataset(payload);
        this.draft = saved; this.selectedId = saved.id;
        showToast(t("msg.saved"), "ok");
        await this.ctx.refreshAll();
        this.render();
      } catch (err) { showToast(err.message, "danger"); }
    });
    document.getElementById("btnDsDel")?.addEventListener("click", async () => {
      let impactMsg = t("modal.deleteTarget", { name: d.name });
      try {
        const usage = await api.getDatasetUsage(d.code);
        const refs = [
          ...(usage?.reports || []).map((x) => `表单:${x.name}`),
          ...(usage?.dashboards || []).map((x) => `大屏:${x.name}`),
          ...(usage?.documents || []).map((x) => `文档:${x.name}`),
        ];
        if (refs.length) {
          impactMsg = `⚠ 血缘影响提醒：数据集「${d.name} (${d.code})」正被 ${refs.length} 个模板引用（${refs.slice(0, 6).join("、")}${refs.length > 6 ? "..." : ""}）。确定强制删除吗？`;
        }
      } catch { /* ignore */ }
      this.ctx.confirmDanger(t("modal.confirmDelete"), impactMsg, async () => {
        await api.deleteDataset(d.id);
        this.draft = null; this.selectedId = null;
        showToast(t("msg.deleted"), "ok");
        await this.ctx.refreshAll();
        this.render();
      });
    });
  }

  /** 拉取并缓存全局多目录挂载点与多数据库连接变量配置 */
  async _refreshEnvVars() {
    try {
      const res = await api.getDatasourceEnvVars();
      if (res && typeof res === "object") {
        this.envVarsConfig = res;
      }
    } catch {
      /* keep existing cache */
    }
    return this.envVarsConfig;
  }

  /** 返回全部目录挂载点变量（kind === "dir"） */
  _getDirAliases() {
    return (this.envVarsConfig?.vars || []).filter((v) => v && v.kind === "dir" && v.name);
  }

  /** 将 `${ALIAS}/sub/path` 拆分为 `{ alias, sub }`（仅识别已注册的目录别名） */
  _splitPathByDirAlias(rawPath) {
    const s = String(rawPath || "").trim();
    const m = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}(?:[\\/](.*))?$/.exec(s);
    if (!m) return { alias: "", sub: s };
    const name = m[1];
    if (!this._getDirAliases().some((v) => v.name === name)) {
      return { alias: "", sub: s };
    }
    return { alias: name, sub: String(m[2] || "").replace(/^[\\/]+/, "") };
  }

  /** 按选定目录别名与子路径拼装存储路径 `${ALIAS}/sub` */
  _composePathWithAlias(aliasName, inputVal) {
    const clean = String(inputVal || "").trim();
    if (!aliasName) return clean;
    if (clean.startsWith("${")) return clean;
    const sub = clean.replace(/^[\\/]+/, "");
    return sub ? `\${${aliasName}}/${sub}` : `\${${aliasName}}`;
  }

  /** 若绝对路径落在任一已注册目录挂载点之下（优先最长前缀匹配），自动转为 `${ALIAS}/相对路径` */
  _autoAliasAbsolutePath(absPath, preferAlias = "") {
    const raw = String(absPath || "").trim();
    if (!raw || raw.includes("${")) return raw;
    const normRaw = raw.replace(/\\/g, "/");
    const cmpRaw = /^[A-Za-z]:/.test(normRaw) ? normRaw.toLowerCase() : normRaw;
    const aliases = this._getDirAliases()
      .filter((v) => (!preferAlias || v.name === preferAlias) && String(v.effective_value || "").trim())
      .map((v) => ({
        name: v.name,
        normRoot: String(v.effective_value || "").trim().replace(/\\/g, "/").replace(/\/+$/, ""),
      }))
      .sort((a, b) => b.normRoot.length - a.normRoot.length);
    for (const item of aliases) {
      const cmpRoot = /^[A-Za-z]:/.test(item.normRoot) ? item.normRoot.toLowerCase() : item.normRoot;
      if (cmpRaw === cmpRoot) return `\${${item.name}}`;
      if (cmpRaw.startsWith(`${cmpRoot}/`)) {
        const sub = normRaw.slice(item.normRoot.length + 1);
        return `\${${item.name}}/${sub}`;
      }
    }
    return raw;
  }

  /** 前端实时展开 `${VAR}` 供输入预览（仅使用已加载的平台变量表） */
  _resolvePreviewValue(rawVal) {
    const s = String(rawVal || "");
    if (!s.includes("${")) return s;
    const map = new Map((this.envVarsConfig?.vars || []).map((v) => [v.name, String(v.effective_value || "")]));
    return s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}([\\/]?)/g, (full, k, sep) => {
      if (!map.has(k)) return full;
      let v = map.get(k) || "";
      if (v && sep) v = v.replace(/[\\/]+$/, "") || v;
      return `${v}${sep}`;
    });
  }

  /** 全局多目录挂载点与多数据库连接变量管理弹窗（支持多环境切换、无边框高密度表内编辑、选目录与引用统计） */
  async _openEnvVarsModal(draftDoc = null) {
    if (!draftDoc) {
      await this._refreshEnvVars();
    }
    const base = draftDoc || this.envVarsConfig || { active_profile: "default", profiles: ["default", "test", "prod"], vars: [] };
    const stateDoc = {
      active_profile: base.active_profile || "default",
      profiles: Array.isArray(base.profiles) && base.profiles.length ? [...base.profiles] : ["default", "test", "prod"],
      vars: (base.vars || []).map((v) => ({
        name: String(v.name || ""),
        kind: String(v.kind || "general"),
        description: String(v.description || ""),
        values: { ...(v.values || {}) },
        ref_count: Number(v.ref_count || 0),
        overridden_by_env: Boolean(v.overridden_by_env),
        env_override_key: v.env_override_key || "",
      })),
    };
    const escH = _escDc;

    const renderModal = () => {
      const curProf = stateDoc.active_profile;
      const profOpts = stateDoc.profiles.map((p) => `<option value="${escH(p)}" ${p === curProf ? "selected" : ""}>${escH(p)}</option>`).join("");
      const kindOpts = (cur) => [
        ["dir", "目录根目录"],
        ["db_host", "数据库主机"],
        ["api_base", "API 基址"],
        ["general", "通用变量"],
      ].map(([k, lbl]) => `<option value="${k}" ${cur === k ? "selected" : ""}>${lbl}</option>`).join("");

      const rowsHtml = stateDoc.vars.length
        ? stateDoc.vars.map((v, idx) => {
            const curVal = v.values[curProf] ?? "";
            const defPh = curProf !== "default" && v.values.default ? `默认: ${v.values.default}` : (v.kind === "dir" ? "D:\\data\\biz" : v.kind === "db_host" ? "10.0.1.20" : v.kind === "api_base" ? "http://10.0.1.30:8080" : "变量值");
            const dirBtn = v.kind === "dir"
              ? `<button type="button" data-ev-browse="${idx}" title="选择服务器目录">📁</button>`
              : "";
            const refBadge = v.ref_count > 0
              ? `<span class="badge badge-accent">${v.ref_count}</span>`
              : `<span style="color:var(--text-tertiary);">0</span>`;
            const envTag = v.overridden_by_env
              ? `<span class="badge badge-warn" title="被宿主环境变量 ${escH(v.env_override_key)} 覆盖" style="margin-left:4px;">ENV</span>`
              : "";
            return `
              <tr data-ev-row="${idx}">
                <td class="cell-edit"><input class="mono" data-ev-f="name" value="${escH(v.name)}" placeholder="DIR_ERP / ERP_HOST" /></td>
                <td class="cell-edit"><select data-ev-f="kind">${kindOpts(v.kind)}</select></td>
                <td class="cell-edit">
                  <div class="dc-env-val-wrap">
                    <input class="mono" data-ev-f="val" value="${escH(curVal)}" placeholder="${escH(defPh)}" />
                    ${dirBtn}
                  </div>
                </td>
                <td style="text-align:center;">${refBadge}${envTag}</td>
                <td class="cell-edit"><input data-ev-f="desc" value="${escH(v.description)}" placeholder="用途说明" /></td>
                <td style="text-align:center;">
                  <button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger);" data-ev-del="${idx}" title="删除">✕</button>
                </td>
              </tr>
            `;
          }).join("")
        : `<tr><td colspan="6" class="empty-cell">—</td></tr>`;

      this.ctx.openModal(
        "全局目录挂载点与连接变量",
        `
          <div style="display:flex;flex-direction:column;gap:8px;min-height:300px;">
            <div class="toolbar-inline" style="justify-content:space-between;flex-wrap:wrap;">
              <div class="toolbar-inline">
                <span style="font-size:11.5px;color:var(--text-secondary);">激活环境</span>
                <select class="ctrl-select mono" id="evProfileSel" style="width:110px;height:24px;">${profOpts}</select>
                <input class="ctrl-input mono" id="evNewProfInp" style="width:92px;height:24px;" placeholder="新环境名" />
                <button type="button" class="btn btn-xs" id="btnEvAddProf">+ 环境</button>
              </div>
              <div class="toolbar-inline">
                <button type="button" class="btn btn-xs" id="btnEvAddDir">+ 目录挂载点</button>
                <button type="button" class="btn btn-xs" id="btnEvAddDb">+ 数据库/连接变量</button>
              </div>
            </div>
            <div class="table-wrap" style="max-height:360px;border:1px solid var(--border-subtle);border-radius:4px;">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="width:155px;">变量名 (\${NAME})</th>
                    <th style="width:108px;">类型</th>
                    <th>当前环境值 (${escH(curProf)})</th>
                    <th style="width:68px;text-align:center;">引用</th>
                    <th style="width:140px;">说明</th>
                    <th style="width:46px;text-align:center;">删</th>
                  </tr>
                </thead>
                <tbody id="evVarTbody">${rowsHtml}</tbody>
              </table>
            </div>
          </div>
        `,
        `<button type="button" class="btn" id="btnEvCancel">${t("act.cancel")}</button>
         <button type="button" class="btn btn-primary" id="btnEvSave">保存并热生效</button>`,
        { wide: true }
      );

      const syncRowsFromDom = () => {
        const curP = stateDoc.active_profile;
        document.querySelectorAll("#evVarTbody tr[data-ev-row]").forEach((tr) => {
          const i = Number(tr.dataset.evRow);
          const item = stateDoc.vars[i];
          if (!item) return;
          item.name = tr.querySelector('[data-ev-f="name"]')?.value.trim() || "";
          item.kind = tr.querySelector('[data-ev-f="kind"]')?.value || "general";
          item.values[curP] = tr.querySelector('[data-ev-f="val"]')?.value.trim() || "";
          item.description = tr.querySelector('[data-ev-f="desc"]')?.value.trim() || "";
        });
      };

      document.getElementById("evProfileSel")?.addEventListener("change", (e) => {
        syncRowsFromDom();
        stateDoc.active_profile = e.target.value;
        renderModal();
      });
      document.getElementById("btnEvAddProf")?.addEventListener("click", () => {
        syncRowsFromDom();
        const np = (document.getElementById("evNewProfInp")?.value || "").trim();
        if (!np || !/^[A-Za-z0-9_\-\u4e00-\u9fa5]{1,32}$/.test(np)) {
          showToast("请输入合法环境名", "danger");
          return;
        }
        if (!stateDoc.profiles.includes(np)) {
          stateDoc.profiles.push(np);
          stateDoc.vars.forEach((v) => { if (!(np in v.values)) v.values[np] = ""; });
        }
        stateDoc.active_profile = np;
        renderModal();
      });
      const addVarRow = (kind, prefix) => {
        syncRowsFromDom();
        const used = new Set(stateDoc.vars.map((v) => v.name));
        let idx = 1;
        let name = `${prefix}_${idx}`;
        while (used.has(name)) { idx += 1; name = `${prefix}_${idx}`; }
        const vals = {};
        stateDoc.profiles.forEach((p) => { vals[p] = ""; });
        stateDoc.vars.push({ name, kind, description: "", values: vals, ref_count: 0 });
        renderModal();
      };
      document.getElementById("btnEvAddDir")?.addEventListener("click", () => addVarRow("dir", "DIR_DATA"));
      document.getElementById("btnEvAddDb")?.addEventListener("click", () => addVarRow("db_host", "DB_HOST"));

      document.getElementById("evVarTbody")?.addEventListener("change", (e) => {
        if (e.target?.dataset?.evF === "kind") {
          syncRowsFromDom();
          renderModal();
        }
      });
      document.getElementById("evVarTbody")?.addEventListener("click", (e) => {
        const browseBtn = e.target.closest("[data-ev-browse]");
        if (browseBtn) {
          syncRowsFromDom();
          const idx = Number(browseBtn.dataset.evBrowse);
          const item = stateDoc.vars[idx];
          if (!item) return;
          const curPath = item.values[stateDoc.active_profile] || item.values.default || "";
          this._openServerFileTreeModal(curPath, "", (chosenDir) => {
            item.values[stateDoc.active_profile] = chosenDir;
            if (!item.values.default) item.values.default = chosenDir;
            this._openEnvVarsModal(stateDoc);
          }, {
            dirsOnly: true,
            onCancel: () => this._openEnvVarsModal(stateDoc),
          });
          return;
        }
        const delBtn = e.target.closest("[data-ev-del]");
        if (delBtn) {
          syncRowsFromDom();
          const idx = Number(delBtn.dataset.evDel);
          const item = stateDoc.vars[idx];
          if (!item) return;
          if (item.ref_count > 0) {
            this.ctx.confirmDanger(
              "删除被引用变量",
              `变量 \${${item.name}} 正被 ${item.ref_count} 个数据源引用，删除后对应连接将失效，确认删除？`,
              () => {
                stateDoc.vars.splice(idx, 1);
                this._openEnvVarsModal(stateDoc);
              }
            );
          } else {
            stateDoc.vars.splice(idx, 1);
            renderModal();
          }
        }
      });

      document.getElementById("btnEvCancel")?.addEventListener("click", () => this.ctx.closeModal());
      document.getElementById("btnEvSave")?.addEventListener("click", async () => {
        syncRowsFromDom();
        try {
          const saved = await api.saveDatasourceEnvVars({
            active_profile: stateDoc.active_profile,
            profiles: stateDoc.profiles,
            vars: stateDoc.vars.filter((v) => v.name).map((v) => ({
              name: v.name,
              kind: v.kind,
              description: v.description,
              values: v.values,
            })),
          });
          this.envVarsConfig = saved;
          this.ctx.closeModal();
          showToast(`已保存 ${saved.vars?.length || 0} 个变量（当前环境: ${saved.active_profile}）`, "ok");
          if (this.tab === "sources" && this.draft) this.renderEditor();
        } catch (err) {
          showToast(err.message || "保存失败", "danger");
        }
      });
    };

    renderModal();
  }

  /** 存量数据源聚类扫描、一键提取为命名变量或批量路径/主机替换弹窗 */
  async _openBatchMigrateModal() {
    let scanRes = { clusters: [], datasources: [], total_datasources: 0 };
    try {
      scanRes = await api.scanDatasourceMigration();
    } catch (err) {
      showToast(err.message || "扫描数据源失败", "danger");
      return;
    }
    const escH = _escDc;
    const clusters = scanRes.clusters || [];
    const kindLbl = { dir: "目录", db_host: "主机", api_base: "API", general: "通用" };
    let selectedCluster = clusters[0] || null;
    let previewRes = null;

    const chipsHtml = clusters.length
      ? clusters.map((c, i) => `
          <button type="button" class="dc-mig-chip ${i === 0 ? "active" : ""}" data-mig-cidx="${i}" title="${escH(c.prefix)}">
            <span class="badge badge-accent">${kindLbl[c.kind] || c.kind}</span>
            <span class="mono">${escH(c.prefix)}</span>
            <span style="color:var(--text-secondary);">(${c.count})</span>
          </button>
        `).join("")
      : `<span style="font-size:11.5px;color:var(--text-tertiary);">未检测到可聚类的硬编码目录或主机（可直接手工填写旧前缀替换）</span>`;

    this.ctx.openModal(
      "数据源批量迁移 / 变量化改造",
      `
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div class="dc-mig-chips" id="migClusterChips">${chipsHtml}</div>
          <div class="prop-grid" style="grid-template-columns:76px 1fr 76px 150px;">
            <label>旧前缀/主机</label>
            <input class="ctrl-input mono" id="migFindInp" value="${escH(selectedCluster?.prefix || "")}" placeholder="如 D:\\old_data 或 192.168.1.10" />
            <label>迁移方式</label>
            <select class="ctrl-select" id="migModeSel">
              <option value="extract">提取为命名变量</option>
              <option value="replace">直接替换为新值</option>
            </select>
          </div>
          <div class="prop-grid" id="migExtractRow" style="grid-template-columns:76px 150px 52px 104px 56px 1fr;">
            <label>变量名</label>
            <input class="ctrl-input mono" id="migVarName" value="${escH(selectedCluster?.suggested_var || "DIR_DATA")}" placeholder="DIR_ERP" />
            <label>类型</label>
            <select class="ctrl-select" id="migVarKind">
              <option value="dir" ${!selectedCluster || selectedCluster.kind === "dir" ? "selected" : ""}>目录根目录</option>
              <option value="db_host" ${selectedCluster?.kind === "db_host" ? "selected" : ""}>数据库主机</option>
              <option value="api_base" ${selectedCluster?.kind === "api_base" ? "selected" : ""}>API 基址</option>
              <option value="general">通用变量</option>
            </select>
            <label>变量值</label>
            <input class="ctrl-input mono" id="migVarVal" value="${escH(selectedCluster?.prefix || "")}" placeholder="新目录路径或新主机" />
          </div>
          <div class="prop-grid" id="migReplaceRow" style="grid-template-columns:76px 1fr;display:none;">
            <label>替换为</label>
            <input class="ctrl-input mono" id="migReplaceInp" placeholder="新路径前缀 / 新主机 / \${DIR_NEW}" />
          </div>
          <div class="toolbar-inline" style="justify-content:space-between;">
            <label style="display:inline-flex;align-items:center;gap:5px;font-size:11.5px;cursor:pointer;">
              <input type="checkbox" id="migTestAfter" checked /> 替换后自动测试连通性
            </label>
            <button type="button" class="btn btn-xs btn-primary" id="btnMigPreview">预览变更</button>
          </div>
          <div class="table-wrap" style="max-height:240px;border:1px solid var(--border-subtle);border-radius:4px;">
            <table class="data-table">
              <thead><tr><th style="width:140px;">数据源</th><th style="width:72px;">字段</th><th>变更前</th><th>变更后</th></tr></thead>
              <tbody id="migPreviewTbody"><tr><td colspan="4" class="empty-cell">—</td></tr></tbody>
            </table>
          </div>
        </div>
      `,
      `<button type="button" class="btn" id="btnMigCancel">${t("act.cancel")}</button>
       <button type="button" class="btn btn-primary" id="btnMigApply" disabled>确认执行迁移</button>`,
      { wide: true }
    );

    const findInp = document.getElementById("migFindInp");
    const modeSel = document.getElementById("migModeSel");
    const extRow = document.getElementById("migExtractRow");
    const repRow = document.getElementById("migReplaceRow");
    const varNameInp = document.getElementById("migVarName");
    const varKindSel = document.getElementById("migVarKind");
    const varValInp = document.getElementById("migVarVal");
    const repInp = document.getElementById("migReplaceInp");
    const tbody = document.getElementById("migPreviewTbody");
    const applyBtn = document.getElementById("btnMigApply");

    const buildPayload = (dryRun) => {
      const mode = modeSel.value;
      const payload = {
        find_text: findInp.value.trim(),
        replace_text: mode === "replace" ? repInp.value.trim() : "",
        dry_run: dryRun,
        test_after: Boolean(document.getElementById("migTestAfter")?.checked),
      };
      if (mode === "extract") {
        payload.extract_var = {
          name: varNameInp.value.trim(),
          kind: varKindSel.value,
          value: varValInp.value.trim() || findInp.value.trim(),
        };
      }
      return payload;
    };

    const runPreview = async () => {
      try {
        previewRes = await api.applyDatasourceMigration(buildPayload(true));
        const items = previewRes.items || [];
        if (!items.length) {
          tbody.innerHTML = `<tr><td colspan="4" class="empty-cell">无匹配数据源</td></tr>`;
          applyBtn.disabled = true;
          return;
        }
        tbody.innerHTML = items.flatMap((it) =>
          (it.changes || []).map((ch) => `
            <tr>
              <td style="font-weight:500;">${escH(it.name)}</td>
              <td class="mono">${escH(ch.field)}</td>
              <td class="mono" style="color:var(--text-secondary);" title="${escH(ch.before)}">${escH(ch.before)}</td>
              <td class="mono" style="color:var(--accent);" title="${escH(ch.after)}">${escH(ch.after)}</td>
            </tr>
          `)
        ).join("");
        applyBtn.disabled = false;
      } catch (err) {
        showToast(err.message || "预览失败", "danger");
        applyBtn.disabled = true;
      }
    };

    modeSel?.addEventListener("change", () => {
      const isExt = modeSel.value === "extract";
      extRow.style.display = isExt ? "" : "none";
      repRow.style.display = isExt ? "none" : "";
      applyBtn.disabled = true;
    });
    document.getElementById("migClusterChips")?.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-mig-cidx]");
      if (!chip) return;
      const c = clusters[Number(chip.dataset.migCidx)];
      if (!c) return;
      document.querySelectorAll("#migClusterChips .dc-mig-chip").forEach((b) => b.classList.toggle("active", b === chip));
      findInp.value = c.prefix;
      varNameInp.value = c.suggested_var || "DIR_DATA";
      varKindSel.value = c.kind || "dir";
      varValInp.value = c.prefix;
      runPreview();
    });
    document.getElementById("btnMigPreview")?.addEventListener("click", runPreview);
    document.getElementById("btnMigCancel")?.addEventListener("click", () => this.ctx.closeModal());
    applyBtn?.addEventListener("click", async () => {
      try {
        const res = await api.applyDatasourceMigration(buildPayload(false));
        const okCnt = (res.test_results || []).filter((x) => x.ok).length;
        const totTest = (res.test_results || []).length;
        const testMsg = totTest ? `，测通 ${okCnt}/${totTest}` : "";
        showToast(`已迁移 ${res.affected_count || 0} 个数据源${testMsg}`, okCnt === totTest ? "ok" : "warn");
        await this._refreshEnvVars();
        await this.ctx.refreshAll();
        this.ctx.closeModal();
        this.render();
      } catch (err) {
        showToast(err.message || "执行迁移失败", "danger");
      }
    });

    if (selectedCluster) runPreview();
  }

  /** 弹出可逐级折叠/展开的服务器多级文件/目录树选择弹窗（支持 dirsOnly 选目录模式与目录别名快速入口） */
  async _openServerFileTreeModal(currentPath, extFilter, onSelect, opts = {}) {
    const dirsOnly = Boolean(opts?.dirsOnly);
    let roots = [];
    try {
      roots = await api.listFsRoots();
    } catch (err) {
      showToast(err.message, "danger");
      return;
    }
    // 将已注册的目录挂载点置顶到快捷根目录条，便于多目录场景快速直达
    const aliasRoots = this._getDirAliases()
      .filter((v) => String(v.effective_value || "").trim())
      .map((v) => ({ label: `📌 ${v.name}`, path: String(v.effective_value).trim() }));
    const mergedRoots = [...aliasRoots];
    for (const r of roots) {
      if (!mergedRoots.some((x) => x.path.toLowerCase() === String(r.path || "").toLowerCase())) {
        mergedRoots.push(r);
      }
    }

    const escH = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
    const expanded = new Set();
    const childrenCache = new Map();
    let activeRoot = mergedRoots[0]?.path || "";
    let selectedFile = currentPath || (dirsOnly ? activeRoot : "");
    let kw = "";

    this.ctx.openModal(
      dirsOnly ? "选择服务器目录" : `${t("act.browseFile")} (${extFilter})`,
      `
        <div class="fs-picker-box">
          <div class="fs-roots-bar" id="fsRootsBar">
            ${mergedRoots.map((r, i) => `<button type="button" class="btn btn-xs ${i === 0 ? "btn-primary" : ""}" data-fs-root="${escH(r.path)}">${escH(r.label)}</button>`).join("")}
          </div>
          <div class="fs-path-bar">
            <span class="mono" id="fsSelectedPath" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escH(selectedFile || "—")}</span>
            <input class="ctrl-input" id="fsFilterInput" style="width:130px;height:22px;" placeholder="${dirsOnly ? "筛选目录名..." : "筛选文件名..."}" />
          </div>
          <div class="fs-tree-wrap" id="fsTreeContainer"></div>
        </div>
      `,
      `<button class="btn" id="mdlFsCancel">${t("act.cancel")}</button>
       <button class="btn btn-primary" id="mdlFsConfirm" ${selectedFile ? "" : "disabled"}>${t("act.confirm")}</button>`,
      { wide: true }
    );

    const treeBox = document.getElementById("fsTreeContainer");
    const selLabel = document.getElementById("fsSelectedPath");
    const okBtn = document.getElementById("mdlFsConfirm");

    const loadDir = async (dirPath) => {
      if (childrenCache.has(dirPath)) return childrenCache.get(dirPath);
      try {
        const res = await api.listFsTree(dirPath, extFilter, dirsOnly);
        childrenCache.set(dirPath, res.entries || []);
        return res.entries || [];
      } catch (err) {
        showToast(err.message, "danger");
        return [];
      }
    };

    const renderNodes = (dirPath, depth) => {
      const list = childrenCache.get(dirPath) || [];
      const out = [];
      for (const node of list) {
        if (kw && !node.name.toLowerCase().includes(kw) && node.type === (dirsOnly ? "dir" : "file")) continue;
        const pad = 8 + depth * 16;
        if (node.type === "dir") {
          const isOpen = expanded.has(node.path);
          const isSel = dirsOnly && selectedFile === node.path;
          out.push(
            `<div class="fs-node-row ${isSel ? "selected" : ""}" data-fs-dir="${escH(node.path)}" style="padding-left:${pad}px;">
              <span class="fs-node-toggle">${isOpen ? "▾" : "▸"}</span>
              <span>📁 ${escH(node.name)}</span>
            </div>`
          );
          if (isOpen) out.push(renderNodes(node.path, depth + 1));
        } else if (!dirsOnly) {
          const isSel = selectedFile === node.path;
          out.push(
            `<div class="fs-node-row ${isSel ? "selected" : ""}" data-fs-file="${escH(node.path)}" style="padding-left:${pad + 14}px;">
              <span>🗄️ ${escH(node.name)}</span>
              <span class="fs-node-meta">${node.size_kb} KB · ${node.mtime}</span>
            </div>`
          );
        }
      }
      return out.join("");
    };

    const repaint = () => {
      const html = renderNodes(activeRoot, 0);
      treeBox.innerHTML = html || `<div class="empty-cell">${dirsOnly ? "该目录下无子目录（可直接确认当前目录）" : `该目录下无匹配文件 (${escH(extFilter)})`}</div>`;
    };

    const openRoot = async (rootPath) => {
      activeRoot = rootPath;
      if (dirsOnly) {
        selectedFile = rootPath;
        selLabel.textContent = selectedFile;
        okBtn.disabled = false;
      }
      expanded.add(rootPath);
      await loadDir(rootPath);
      document.querySelectorAll("#fsRootsBar [data-fs-root]").forEach((b) => {
        b.classList.toggle("btn-primary", b.dataset.fsRoot === rootPath);
      });
      repaint();
    };

    treeBox.addEventListener("click", async (e) => {
      const dirRow = e.target.closest("[data-fs-dir]");
      if (dirRow) {
        const dp = dirRow.dataset.fsDir;
        if (dirsOnly) {
          selectedFile = dp;
          selLabel.textContent = selectedFile;
          okBtn.disabled = false;
        }
        if (expanded.has(dp)) expanded.delete(dp);
        else {
          expanded.add(dp);
          await loadDir(dp);
        }
        repaint();
        return;
      }
      const fileRow = e.target.closest("[data-fs-file]");
      if (fileRow) {
        selectedFile = fileRow.dataset.fsFile;
        selLabel.textContent = selectedFile;
        okBtn.disabled = false;
        repaint();
      }
    });

    treeBox.addEventListener("dblclick", (e) => {
      const targetRow = dirsOnly ? e.target.closest("[data-fs-dir]") : e.target.closest("[data-fs-file]");
      if (targetRow) {
        selectedFile = dirsOnly ? targetRow.dataset.fsDir : targetRow.dataset.fsFile;
        this.ctx.closeModal();
        onSelect(selectedFile);
      }
    });

    document.getElementById("fsRootsBar").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-fs-root]");
      if (btn) openRoot(btn.dataset.fsRoot);
    });
    document.getElementById("fsFilterInput").addEventListener("input", (e) => {
      kw = e.target.value.trim().toLowerCase();
      repaint();
    });
    document.getElementById("mdlFsCancel").addEventListener("click", () => {
      this.ctx.closeModal();
      opts?.onCancel?.();
    });
    okBtn.addEventListener("click", () => {
      if (!selectedFile) return;
      this.ctx.closeModal();
      onSelect(selectedFile);
    });

    if (activeRoot) await openRoot(activeRoot);
  }
}

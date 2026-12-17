/* ========================================================================
   Authoritarian Interference Tracker — Frontend Application
   ======================================================================== */

// ---- Globals ----
let config = null;
let meta = null;
let lastData = null; // cache last API response for cross-filtering
let _allIncidentsCache = []; // all incidents for related-incident lookup

const CURRENT_YEAR = new Date().getFullYear();

const state = {
  page: 1,
  pageSize: 25,
  filters: {
    start: null,    // year integer
    end: null,      // year integer
    q: "",
    actors: new Set(),
    countries: new Set(),
    tools: new Set(),
    targets: new Set(),
    entities: new Set(),
    ttp: "",
    region: "",
    mgroup: ""    // EU | NATO | Other | "" (none)
  }
};

// ---- DOM helpers ----
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// ---- Incident type definitions ----
const INCIDENT_TYPES = [
  { name: "Cyber Operations",        color: "#1F2E47" },  // Deep navy
  { name: "Kinetic Operations",      color: "#8B2C3F" },  // Oxblood
  { name: "Information Operations",  color: "#D4A843" },  // Warm gold
  { name: "Malign Finance",          color: "#E76863" },  // ISD Coral
  { name: "Political and Civil Society Subversion",color: "#4C4193" }   // ISD Purple
];
const INCIDENT_TYPE_MAP = {};
INCIDENT_TYPES.forEach(t => INCIDENT_TYPE_MAP[t.name] = t.color);

// ---- Color helpers ----
const TOOL_ACCENTS = [
  "accent_orange", "accent_yellow", "accent_green", "accent_teal",
  "accent_lightblue", "accent_blue", "accent_purple", "accent_pink"
];

const toolColorMap = {};
const actorColorMap = {};
let sortedTools = [];

function actorColor(a) {
  const base = (config && config.actor_palette) || {};
  if (base[a]) return base[a];
  if (!actorColorMap[a]) {
    const idx = Object.keys(actorColorMap).length;
    actorColorMap[a] = d3.schemeTableau10[idx % d3.schemeTableau10.length];
  }
  return actorColorMap[a];
}

function initializeToolColors(allTools) {
  sortedTools = [...allTools].sort();
  sortedTools.forEach((tool, index) => {
    if (!toolColorMap[tool]) {
      // Prefer incident type map color
      if (INCIDENT_TYPE_MAP[tool]) {
        toolColorMap[tool] = INCIDENT_TYPE_MAP[tool];
      } else if (config && config.colors) {
        const colorIndex = index % TOOL_ACCENTS.length;
        toolColorMap[tool] = config.colors[TOOL_ACCENTS[colorIndex]];
      } else {
        toolColorMap[tool] = d3.schemeTableau10[index % 10];
      }
    }
  });
}

function toolColor(t) {
  if (INCIDENT_TYPE_MAP[t]) return INCIDENT_TYPE_MAP[t];
  if (toolColorMap[t]) return toolColorMap[t];
  const currentTools = new Set([...sortedTools, t]);
  initializeToolColors(currentTools);
  return toolColorMap[t] || "#999";
}

function blendToBase(baseHex, frac) {
  const interp = d3.interpolateRgb("#ffffff", baseHex);
  return interp(Math.max(0.15, Math.min(1, frac)));
}

function blendToDark(baseHex, frac) {
  const interp = d3.interpolateRgb("#ffffff", baseHex);
  return interp(Math.max(0.15, Math.min(1, frac)));
}

// ---- Initialization ----
async function init() {
  config = await (await fetch("/api/config")).json();
  meta = await (await fetch("/api/meta")).json();

  // Restore filters from URL params
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get("q")) { state.filters.q = urlParams.get("q"); }
  if (urlParams.get("start")) { state.filters.start = parseInt(urlParams.get("start")); }
  if (urlParams.get("end")) { state.filters.end = parseInt(urlParams.get("end")); }
  if (urlParams.get("actors")) { urlParams.get("actors").split(",").forEach(a => state.filters.actors.add(a)); }
  if (urlParams.get("countries")) { urlParams.get("countries").split(",").forEach(c => state.filters.countries.add(c)); }
  if (urlParams.get("tools")) { urlParams.get("tools").split(",").forEach(t => state.filters.tools.add(t)); }
  if (urlParams.get("targets")) { urlParams.get("targets").split(",").forEach(t => state.filters.targets.add(t)); }
  if (urlParams.get("entities")) { urlParams.get("entities").split(",").forEach(e => state.filters.entities.add(e)); }
  if (urlParams.get("ttp")) { state.filters.ttp = urlParams.get("ttp"); }
  if (urlParams.get("region")) { state.filters.region = urlParams.get("region"); }
  if (urlParams.get("mgroup")) { state.filters.mgroup = urlParams.get("mgroup"); }

  buildFilterUI();

  // Sync UI controls with restored state
  if (state.filters.q) $("#search").value = state.filters.q;
  if (state.filters.start) $("#start-year").value = state.filters.start;
  if (state.filters.end) $("#end-year").value = state.filters.end;
  if (state.filters.region) $("#region-select").value = state.filters.region;
  // Country dropdown is a "next country picker" — always stays at "" after a
  // selection. The applied-filters chip strip is the source of truth for
  // which countries are currently selected.

  bindEvents();
  bindResize();
  bindVolumeSlider();
  await refresh();

  // Load all incidents for related-incident lookup (unpaginated)
  try {
    const allRes = await fetch("/api/incidents?page=1&page_size=2000");
    const allData = await allRes.json();
    _allIncidentsCache = allData.incidents || [];
  } catch(e) { console.error("AllIncidents cache:", e); }

  // Auto-open modal if arriving via permalink
  if (window.prefillIncident) {
    openModal(window.prefillIncident);
  }
}

function _pillStyle(el, color, active) {
  // Inactive: light tinted bg, darker border, dark grey text
  // Active: solid fill, white text
  if (active) {
    el.style.background = color;
    el.style.borderColor = color;
    el.style.color = "#fff";
  } else {
    el.style.background = blendToBase(color, 0.12);
    el.style.borderColor = color;
    el.style.color = "#5C6771";
  }
}

function buildFilterUI() {
  // Incident type and target type: multi-select dropdowns with counts.
  const toolCounts = Object.fromEntries(meta.tools || []);
  buildMultiSelect($("#ms-tools"), {
    label: "Type",
    set: state.filters.tools,
    items: INCIDENT_TYPES.map(t => ({ value: t.name, label: t.name, color: t.color, count: toolCounts[t.name] || 0 })),
  });
  buildMultiSelect($("#ms-targets"), {
    label: "Target",
    set: state.filters.targets,
    items: (meta.targets || []).map(([name, count]) => ({ value: name, label: name, color: TARGET_COLOR, count })),
  });

  // Actor pills
  const actorPills = $("#actor-pills");
  const actorNames = meta.actors.map(a => a[0]);
  actorNames.forEach(name => {
    const c = actorColor(name);
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.dataset.actor = name;
    pill.textContent = name;
    _pillStyle(pill, c, false);
    pill.addEventListener("click", () => {
      toggleSet(state.filters.actors, name);
      updatePillStates();
      state.page = 1;
      refresh();
    });
    actorPills.appendChild(pill);
  });

  // Country: searchable multi-select, alphabetical.
  buildMultiSelect($("#ms-countries"), {
    label: "Country",
    set: state.filters.countries,
    searchable: true,
    items: meta.countries.slice().sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ value: name, label: name, count })),
  });

  // Region dropdown
  const regionSel = $("#region-select");
  (meta.regions || []).forEach(r => {
    const opt = document.createElement("option");
    opt.value = r;
    opt.textContent = r;
    regionSel.appendChild(opt);
  });
}

// ---- Multi-select dropdowns (Type, Target, Country) ----
// A button showing the label and how many are picked; a panel of checkboxes
// with counts. Escape or a click outside closes it.
const _multiSelects = [];

function buildMultiSelect(root, { label, items, set, searchable = false }) {
  if (!root) return;
  root.innerHTML = "";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ms-btn";
  btn.setAttribute("aria-haspopup", "true");
  btn.setAttribute("aria-expanded", "false");
  const panel = document.createElement("div");
  panel.className = "ms-panel";
  panel.hidden = true;
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", label);
  let search = null;
  if (searchable) {
    search = document.createElement("input");
    search.type = "search";
    search.className = "ms-search";
    search.placeholder = `Find ${label.toLowerCase()}…`;
    search.setAttribute("aria-label", `Find ${label.toLowerCase()}`);
    panel.appendChild(search);
  }
  const list = document.createElement("div");
  list.className = "ms-list";
  panel.appendChild(list);
  items.forEach(it => {
    const opt = document.createElement("label");
    opt.className = "ms-opt";
    opt.dataset.text = it.label.toLowerCase();
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = it.value;
    cb.addEventListener("change", () => {
      if (cb.checked) set.add(it.value); else set.delete(it.value);
      state.page = 1;
      refresh();
    });
    opt.appendChild(cb);
    if (it.color) {
      const sw = document.createElement("span");
      sw.className = "ms-swatch";
      sw.style.background = it.color;
      opt.appendChild(sw);
    }
    const txt = document.createElement("span");
    txt.className = "ms-text";
    txt.textContent = it.label;
    opt.appendChild(txt);
    if (it.count != null) {
      const c = document.createElement("span");
      c.className = "ms-count";
      c.textContent = it.count;
      opt.appendChild(c);
    }
    list.appendChild(opt);
  });
  if (search) {
    search.addEventListener("input", () => {
      const q = search.value.trim().toLowerCase();
      list.querySelectorAll(".ms-opt").forEach(o => { o.hidden = !!q && !o.dataset.text.includes(q); });
    });
  }
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const opening = panel.hidden;
    closeMultiSelects();
    if (opening) {
      panel.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      const first = search || list.querySelector("input");
      if (first) first.focus();
    }
  });
  panel.addEventListener("click", (e) => e.stopPropagation());
  root.append(btn, panel);
  root._btn = btn;
  root._panel = panel;
  root._close = () => { panel.hidden = true; btn.setAttribute("aria-expanded", "false"); };
  root._sync = () => {
    list.querySelectorAll("input[type=checkbox]").forEach(cb => { cb.checked = set.has(cb.value); });
    btn.innerHTML = `${label}${set.size ? ` <span class="ms-n">${set.size}</span>` : ""} <span class="ms-caret" aria-hidden="true">&#9662;</span>`;
    btn.classList.toggle("has-value", set.size > 0);
  };
  root._sync();
  _multiSelects.push(root);
}

function closeMultiSelects() { _multiSelects.forEach(r => r._close()); }

function _closeSearchHelp() {
  const pop = document.getElementById("search-help-pop");
  const btn = document.getElementById("search-help-btn");
  if (pop && !pop.hidden) { pop.hidden = true; if (btn) btn.setAttribute("aria-expanded", "false"); }
}

document.addEventListener("click", (e) => {
  closeMultiSelects();
  if (!e.target.closest(".search-box")) _closeSearchHelp();
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const open = _multiSelects.find(r => !r._panel.hidden);
  closeMultiSelects();
  _closeSearchHelp();
  if (open) open._btn.focus();
});

function updatePillStates() {
  _multiSelects.forEach(r => r._sync());
  $$(".pill[data-actor]").forEach(p => {
    const active = state.filters.actors.has(p.dataset.actor);
    p.classList.toggle("active", active);
    _pillStyle(p, actorColor(p.dataset.actor), active);
  });
}

// Re-render every chart with the cached API response — used after a viewport
// resize. Each render function clears its container first so this is safe.
function redrawCharts() {
  if (!lastData) return;
  const d = lastData;
  try { renderSankey(d.flow || {}, d.sankey_node_counts || {}); } catch(e) {}
  try { renderVolumeChart(d.volume_over_time || []); } catch(e) {}
  try { renderMap(d.country_actor || [], d.country_meta || {}); } catch(e) {}
  try { renderMultilateralBar(d.multilateral_breakdown || {}); } catch(e) {}
  try { renderStacked(d.stacked || []); } catch(e) {}
  try { renderTtpTreemap(d.ttp_by_type || {}); } catch(e) {}
  try { renderTargetMatrix(d.target_actor || [], d.target_unclassified || {}, d.target_names || {}); } catch(e) {}
  try { renderEntityFiltered(); } catch(e) {}
}

// Debounced viewport resize → redraw all charts. ResizeObserver on the
// chart containers would be tighter (catches container changes from layout
// shifts) but window resize covers 99% of the case at far less complexity.
function bindResize() {
  let timer = null;
  window.addEventListener("resize", () => {
    clearTimeout(timer);
    timer = setTimeout(redrawCharts, 150);
  });
}

function bindEvents() {
  // Filters toggle: the dropdown row shows by default on desktop and
  // starts hidden on narrow screens. The button counts active filters.
  const toggleBtn = $("#filter-toggle");
  const collapsible = $("#filter-collapsible");
  if (toggleBtn && collapsible) {
    const setOpen = (open) => {
      collapsible.classList.toggle("collapsed", !open);
      toggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
    };
    setOpen(window.innerWidth > 900);
    toggleBtn.addEventListener("click", () => setOpen(collapsible.classList.contains("collapsed")));
  }

  // Search tips popover ("?" in the search box)
  const helpBtn = $("#search-help-btn");
  const helpPop = $("#search-help-pop");
  if (helpBtn && helpPop) {
    helpBtn.addEventListener("click", () => {
      const opening = helpPop.hidden;
      helpPop.hidden = !opening;
      helpBtn.setAttribute("aria-expanded", opening ? "true" : "false");
    });
  }

  // Sankey right-hand column: target type or country
  $$(".seg-btn[data-sankey]").forEach(b => b.addEventListener("click", () => {
    sankeyMode = b.dataset.sankey;
    if (lastData) renderSankey(lastData.flow || {}, lastData.sankey_node_counts || {});
  }));

  bindEntityTabs();

  // Search (debounced)
  $("#search").addEventListener("input", (e) => {
    state.filters.q = e.target.value.trim();
    state.page = 1;
    explainSearch();
    debounceRefresh();
  });

  // Example chips (tips popover) and the "match any" fix (explainer).
  [$("#search-explain"), $("#search-help-pop")].forEach(box => box && box.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-q]");
    if (!btn) return;
    const input = $("#search");
    input.value = btn.dataset.q;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    _closeSearchHelp();
    input.focus();
  }));
  explainSearch();

  // Year inputs
  $("#start-year").addEventListener("change", () => {
    const v = parseInt($("#start-year").value);
    state.filters.start = isNaN(v) ? null : v;
    state.page = 1;
    refresh();
  });
  $("#end-year").addEventListener("change", () => {
    const v = parseInt($("#end-year").value);
    state.filters.end = isNaN(v) ? null : v;
    state.page = 1;
    refresh();
  });

  // Region select
  $("#region-select").addEventListener("change", () => {
    state.filters.region = $("#region-select").value;
    state.page = 1;
    refresh();
  });

  // Clear all
  $("#clearAll").addEventListener("click", clearAll);

  // Pagination
  $("#prev").addEventListener("click", () => { if (state.page > 1) { state.page--; refresh(); } });
  $("#next").addEventListener("click", () => { state.page++; refresh(); });

  // Modal close
  $("#modal-close").addEventListener("click", closeModal);
  $("#incident-modal-overlay").addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
  });
}

let debounceTimer = null;
function debounceRefresh() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(refresh, 300);
}

// ---- URL params builder ----
function currentParams() {
  const p = new URLSearchParams();
  if (state.filters.start) p.set("start", state.filters.start);
  if (state.filters.end) p.set("end", state.filters.end);
  if (state.filters.q) p.set("q", state.filters.q);
  if (state.filters.actors.size) p.set("actors", Array.from(state.filters.actors).join(","));
  if (state.filters.countries.size) p.set("countries", Array.from(state.filters.countries).join(","));
  if (state.filters.tools.size) p.set("tools", Array.from(state.filters.tools).join(","));
  if (state.filters.targets.size) p.set("targets", Array.from(state.filters.targets).join(","));
  if (state.filters.entities.size) p.set("entities", Array.from(state.filters.entities).join(","));
  if (state.filters.ttp) p.set("ttp", state.filters.ttp);
  if (state.filters.region) p.set("region", state.filters.region);
  if (state.filters.mgroup) p.set("mgroup", state.filters.mgroup);
  p.set("page", state.page);
  p.set("page_size", state.pageSize);
  return p.toString();
}

// ---- Main refresh ----
async function refresh() {
  const res = await fetch(`/api/incidents?${currentParams()}`);
  const data = await res.json();
  lastData = data;

  $("#total-count").textContent = data.total;
  if ($("#bar-count")) $("#bar-count").textContent = data.total;

  // Footer: surface the most-recently-updated incident's timestamp so
  // analysts can tell at a glance how fresh the catalog is.
  const updated = data.data_last_updated;
  const fEl = document.getElementById("footer-updated");
  if (fEl && updated) {
    const d = new Date(updated);
    if (!isNaN(d)) {
      fEl.textContent = `Data last updated ${d.toISOString().slice(0, 10)}`;
    }
  }

  // Update export links with current filters
  const exportParams = currentParams().replace(/&?page=\d+/, "").replace(/&?page_size=\d+/, "");
  const qs = exportParams ? `?${exportParams}` : "";
  if ($("#export-csv")) $("#export-csv").href = `/export/incidents.csv${qs}`;
  if ($("#export-xlsx")) $("#export-xlsx").href = `/export/incidents.xlsx${qs}`;

  const maxPage = Math.ceil(data.total / data.page_size) || 1;
  $("#pageinfo").textContent = `Page ${data.page} of ${maxPage} (${data.total} results)`;
  $("#prev").disabled = data.page <= 1;
  $("#next").disabled = data.page >= maxPage;

  renderApplied();
  updatePillStates();
  try { renderSankey(data.flow || {}, data.sankey_node_counts || {}); } catch(e) { console.error("Sankey:", e); }
  try { renderVolumeChart(data.volume_over_time || []); } catch(e) { console.error("VolumeChart:", e); }
  if (Array.isArray(data.unmapped_countries) && data.unmapped_countries.length) {
    console.warn("[map] Server reports unmapped countries (won't show on the map):", data.unmapped_countries);
  }
  try { renderMap(data.country_actor || [], data.country_meta || {}); } catch(e) { console.error("Map:", e); }
  try { renderMultilateralBar(data.multilateral_breakdown || {}); } catch(e) { console.error("MultilateralBar:", e); }
  try { renderStacked(data.stacked || []); } catch(e) { console.error("Stacked:", e); }
  try { renderTtpTreemap(data.ttp_by_type || {}); } catch(e) { console.error("TtpTreemap:", e); }
  try { renderTargetMatrix(data.target_actor || [], data.target_unclassified || {}, data.target_names || {}); } catch(e) { console.error("TargetMatrix:", e); }
  try { renderList(data.incidents || []); } catch(e) { console.error("List:", e); }
  if (entityClickRefresh) {
    entityClickRefresh = false;
    // Don't re-fetch network — just update node selection visuals
    renderEntityFiltered();
  } else {
    try { refreshEntityNetwork(); } catch(e) { console.error("EntityNetwork:", e); }
  }

  // Update URL with current filter state (without triggering navigation)
  if (!window.prefillIncident) {
    const filterUrl = buildFilterURL();
    history.replaceState({}, "", filterUrl);
  }
}

// ---- Applied filters chips ----
function renderApplied() {
  const wrap = $("#applied");
  wrap.innerHTML = "";
  let hasAny = false;

  function chip(label, val, removeFn) {
    hasAny = true;
    const d = document.createElement("div");
    d.className = "chip";
    d.innerHTML = `<span>${label}: <strong>${val}</strong></span> <span class="x">&#10005;</span>`;
    d.querySelector(".x").addEventListener("click", () => { removeFn(); state.page = 1; refresh(); });
    wrap.appendChild(d);
  }

  if (state.filters.q) chip("Search", state.filters.q, () => { state.filters.q = ""; $("#search").value = ""; });
  state.filters.tools.forEach(v => chip("Type", v, () => state.filters.tools.delete(v)));
  state.filters.targets.forEach(v => chip("Target", v, () => state.filters.targets.delete(v)));
  state.filters.actors.forEach(v => chip("Actor", v, () => state.filters.actors.delete(v)));
  state.filters.countries.forEach(v => chip("Country", v, () => state.filters.countries.delete(v)));
  state.filters.entities.forEach(v => chip("Entity", v, () => { state.filters.entities.delete(v); selectedEntities.delete(v); }));
  if (state.filters.ttp) chip("TTP", state.filters.ttp, () => { state.filters.ttp = ""; });
  if (state.filters.region) chip("Region", state.filters.region, () => { state.filters.region = ""; $("#region-select").value = ""; });
  if (state.filters.mgroup) chip("Multilateral", state.filters.mgroup, () => { state.filters.mgroup = ""; });
  if (state.filters.start) chip("From", state.filters.start, () => { state.filters.start = null; $("#start-year").value = ""; });
  if (state.filters.end) chip("To", state.filters.end, () => { state.filters.end = null; $("#end-year").value = ""; });

  const row = wrap.closest(".applied-row");
  if (row) row.hidden = !hasAny;
  // With the filter row collapsed, the Filters button says how many are on.
  const n = wrap.children.length;
  const tb = $("#filter-toggle");
  if (tb) tb.textContent = n ? `Filters (${n})` : "Filters";
}

function clearAll() {
  state.filters.q = ""; $("#search").value = "";
  state.filters.actors.clear();
  state.filters.countries.clear();
  state.filters.tools.clear();
  state.filters.targets.clear();
  state.filters.entities.clear();
  selectedEntities.clear();
  state.filters.ttp = "";
  state.filters.region = ""; $("#region-select").value = "";
  state.filters.mgroup = "";
  state.filters.start = null; $("#start-year").value = "";
  state.filters.end = null; $("#end-year").value = "";
  state.page = 1;
  refresh();
}

// ========================================================================
// VOLUME OVER TIME CHART (stacked filled area by actor)
// Incidents aren't discrete by calendar year — campaigns roll between years.
// A stacked area reads that continuity better than discrete bars.
// ========================================================================
// Visual-only year zoom for the volume chart, driven by the dual-range
// slider under it. null = show everything; otherwise [start, end] where
// VOL_PRE_VALUE stands for the "Pre-2014" bucket. Presentation only — it
// never touches the data filters.
let volVisibleRange = null;
const VOL_PRE_VALUE = 2013;

function renderVolumeChart(rows) {
  const el = d3.select("#volume-chart");
  el.selectAll("*").remove();

  // Zoom: keep only the years the slider selects. Pre-2014 rows all map to
  // the single VOL_PRE_VALUE slot at the slider's left end.
  if (volVisibleRange) {
    const [zs, ze] = volVisibleRange;
    rows = rows.filter(d => {
      const y = d.year < 2014 ? VOL_PRE_VALUE : d.year;
      return y >= zs && y <= ze;
    });
  }

  if (!rows.length) {
    el.append("div").style("padding", "2rem").style("color", "#666").text("No data available.");
    return;
  }

  const container = document.querySelector(".viz-volume");
  const width = Math.max(300, container.clientWidth - 32);
  // Cap the height — the flex-stretched container tracks the (taller) sankey
  // card, which read as too tall once the slider strip was added below.
  const height = Math.max(280, Math.min(340, container.clientHeight - 40));
  const margin = { top: 20, right: 16, bottom: 35, left: 40 };
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;

  const svg = el.append("svg").attr("width", width).attr("height", height);
  const g = svg.append("g").attr("transform", `translate(${margin.left},${margin.top})`);

  // Aggregate per-actor counts per year, dropping anything past CURRENT_YEAR
  // (those tend to be future-dated artifacts) and bucketing pre-2014 into a
  // single "Pre" lump that hangs off the left edge — the AIT's coverage
  // window opens in February 2014 (Crimea annexation), so anything earlier
  // is backfilled historical context rather than catalog-grade activity.
  const rawYears = Array.from(new Set(rows.map(d => d.year))).filter(y => y <= CURRENT_YEAR).sort((a, b) => a - b);
  const actors = Array.from(new Set(rows.map(d => d.actor))).sort();
  const lookup = {};
  rows.forEach(r => {
    const key = r.year < 2014 ? `pre_${r.actor}` : `${r.year}_${r.actor}`;
    lookup[key] = (lookup[key] || 0) + r.count;
  });

  const hasPre = rawYears.some(y => y < 2014);
  const postYears = rawYears.filter(y => y >= 2014);
  // For an area chart x must be a continuous numeric scale; collapse Pre into
  // a synthetic year value just left of the lowest real year.
  const minYear = postYears.length ? postYears[0] : CURRENT_YEAR;
  const preYearVal = minYear - 1;
  const yearsForData = hasPre ? [preYearVal, ...postYears] : [...postYears];

  const stackData = yearsForData.map(yr => {
    const obj = { year: yr };
    actors.forEach(a => {
      obj[a] = yr === preYearVal && hasPre
        ? (lookup[`pre_${a}`] || 0)
        : (lookup[`${yr}_${a}`] || 0);
    });
    return obj;
  });

  const stack = d3.stack().keys(actors);
  const series = stack(stackData);

  const x = d3.scaleLinear()
    .domain([yearsForData[0], yearsForData[yearsForData.length - 1]])
    .range([0, innerW]);
  const yMax = d3.max(series, s => d3.max(s, d => d[1])) || 1;
  const y = d3.scaleLinear().domain([0, yMax]).nice().range([innerH, 0]);

  // X axis — every year when zoomed in tight, every other year otherwise;
  // "Pre" label for the synthetic point
  const showAllTicks = yearsForData.length <= 8;
  const tickYears = yearsForData.filter(yr =>
    (yr === preYearVal && hasPre) || (yr >= 2014 && (showAllTicks || yr % 2 === 0))
  );
  const xAxis = g.append("g")
    .attr("transform", `translate(0,${innerH})`)
    .call(d3.axisBottom(x).tickValues(tickYears).tickFormat(yr => (yr === preYearVal && hasPre) ? "Pre" : yr).tickSize(0));
  xAxis.selectAll("text").style("fill", "#5C6771").style("font-size", "12px");
  xAxis.select(".domain").style("stroke", "rgba(0,0,0,0.1)");

  // Y axis with subtle gridlines
  const yAxis = g.append("g")
    .call(d3.axisLeft(y).ticks(5).tickSize(-innerW));
  yAxis.selectAll("text").style("fill", "#5C6771").style("font-size", "12px");
  yAxis.select(".domain").remove();
  yAxis.selectAll("line").style("stroke", "rgba(0,0,0,0.05)");

  // Stacked filled area generator — monotone interpolation reads as smooth
  // continuity without overshooting.
  const area = d3.area()
    .x(d => x(d.data.year))
    .y0(d => y(d[0]))
    .y1(d => y(d[1]))
    .curve(d3.curveMonotoneX);

  series.forEach(s => {
    const actorName = s.key;
    const color = actorColor(actorName);
    g.append("path")
      .datum(s)
      .attr("class", "vol-area")
      .attr("d", area)
      .attr("fill", color)
      .attr("fill-opacity", 0.78)
      .attr("stroke", color)
      .attr("stroke-width", 1)
      .attr("stroke-opacity", 0.9)
      .style("cursor", "pointer")
      .on("click", () => {
        toggleSet(state.filters.actors, actorName);
        state.page = 1;
        refresh();
      })
      .append("title").text(`${actorName}: ${s.reduce((acc, d) => acc + (d.data[actorName] || 0), 0)} incident-years`);
  });

  // Per-year hover with stacked tooltip values. Render the tooltip via the
  // shared body-level floating-tip helper so it escapes the chart card's
  // overflow:hidden bounds and stays clamped to the viewport. The vertical
  // guide line is still SVG-local because it's inside the chart geometry.
  const guide = g.append("line")
    .attr("y1", 0).attr("y2", innerH)
    .attr("stroke", "#37474F").attr("stroke-dasharray", "3,3").attr("stroke-width", 1)
    .style("display", "none");

  const overlay = g.append("rect")
    .attr("width", innerW).attr("height", innerH).attr("fill", "transparent")
    .style("cursor", "crosshair");

  overlay.on("mousemove", function(event) {
    const [mx] = d3.pointer(event, this);
    const yr = Math.round(x.invert(mx));
    const point = stackData.find(d => d.year === yr);
    if (!point) { hideFloatingTip(); guide.style("display", "none"); return; }
    guide.attr("x1", x(yr)).attr("x2", x(yr)).style("display", "");
    const yearLabel = (yr === preYearVal && hasPre) ? "Pre-2014" : yr;
    const lines = actors
      .map(a => ({ a, c: point[a] || 0 }))
      .filter(d => d.c > 0)
      .sort((a, b) => b.c - a.c)
      .map(d => `<div style="display:flex;align-items:center;gap:6px;"><span style="width:8px;height:8px;background:${actorColor(d.a)};border-radius:50%;display:inline-block;"></span>${d.a}: <strong>${d.c}</strong></div>`)
      .join("");
    showFloatingTipAt(
      event.clientX, event.clientY,
      `<div style="font-weight:600;margin-bottom:3px;">${yearLabel}</div>${lines || '<div style="color:#aab;">no activity</div>'}`
    );
  }).on("mouseleave", () => {
    hideFloatingTip();
    guide.style("display", "none");
  });

  // Visual break between Pre and 2014+
  if (hasPre && postYears.length) {
    const breakX = (x(preYearVal) + x(postYears[0])) / 2;
    g.append("line")
      .attr("x1", breakX).attr("x2", breakX)
      .attr("y1", -4).attr("y2", innerH + 4)
      .attr("stroke", "#bbb").attr("stroke-width", 1)
      .attr("stroke-dasharray", "3,3");
  }

  // Legend — pill style
  const legend = svg.append("g").attr("transform", `translate(${margin.left + 8}, 4)`);
  let lx = 0;
  actors.forEach((a) => {
    const ac = actorColor(a);
    const lg = legend.append("g").attr("transform", `translate(${lx}, 0)`);
    const txt = lg.append("text").attr("y", 11).text(a)
      .style("font-size", "11px").style("fill", "#5C6771").style("font-weight", "600")
      .style("font-family", "'Inter', sans-serif");
    const tw = txt.node().getComputedTextLength();
    lg.insert("rect", "text").attr("x", -6).attr("y", -1).attr("width", tw + 12)
      .attr("height", 15).attr("rx", 4)
      .attr("fill", blendToBase(ac, 0.12))
      .attr("stroke", ac).attr("stroke-width", 1.5);
    lx += tw + 20;
  });
}

// ========================================================================
// YEAR ZOOM SLIDER (dual native range inputs under the volume chart)
// Purely presentational: zooms the volume chart's x domain to the selected
// years for clean screenshots. Never touches the data filters.
// ========================================================================
function bindVolumeSlider() {
  const startEl = $("#ys-start");
  const endEl = $("#ys-end");
  if (!startEl || !endEl) return;
  const fill = $("#ys-fill");
  const startLbl = $("#ys-start-label");
  const endLbl = $("#ys-end-label");
  const MIN = VOL_PRE_VALUE, MAX = CURRENT_YEAR;
  [startEl, endEl].forEach(inp => { inp.min = MIN; inp.max = MAX; inp.step = 1; });
  startEl.value = MIN;
  endEl.value = MAX;

  const fmt = v => v === VOL_PRE_VALUE ? "Pre" : String(v);

  function apply(fromStart) {
    let s = parseInt(startEl.value), e = parseInt(endEl.value);
    // Keep at least a one-year span — an area chart needs two points
    if (e - s < 1) {
      if (fromStart) { s = Math.min(s, MAX - 1); e = s + 1; }
      else { e = Math.max(e, MIN + 1); s = e - 1; }
      startEl.value = s; endEl.value = e;
    }
    startLbl.textContent = fmt(s);
    endLbl.textContent = fmt(e);
    const pct = v => ((v - MIN) / (MAX - MIN)) * 100;
    fill.style.left = pct(s) + "%";
    fill.style.width = (pct(e) - pct(s)) + "%";
    volVisibleRange = (s <= MIN && e >= MAX) ? null : [s, e];
    if (lastData) {
      try { renderVolumeChart(lastData.volume_over_time || []); } catch (err) { console.error("VolumeChart:", err); }
    }
  }

  startEl.addEventListener("input", () => apply(true));
  endEl.addEventListener("input", () => apply(false));
  apply(true);
}

// ========================================================================
// SANKEY CHART (incident type -> actor -> country)
// ========================================================================
// Right-hand column of the flow: "target" (target type) or "country".
// null until the user picks one; until then it shows target types, unless
// nothing in view has a target type yet (e.g. before the backfill has run).
let sankeyMode = null;
const SANKEY_NO_FILTER = new Set(["Not yet classified", "Unspecified", "Unknown", "Others"]);

function _sankeyMode(flow) {
  if (sankeyMode) return sankeyMode;
  const classified = (flow.target || []).some(r => r.to !== "Not yet classified");
  return classified ? "target" : "country";
}

// Split a label over at most two lines of roughly `max` characters.
function _wrap2(name, max) {
  if (name.length <= max) return [name];
  const words = name.split(" ");
  let l1 = "", rest = [];
  for (let i = 0; i < words.length; i++) {
    const next = (l1 + " " + words[i]).trim();
    if (!rest.length && next.length <= max) l1 = next; else rest.push(words[i]);
  }
  if (!l1) { l1 = name.slice(0, max); rest = [name.slice(max)]; }
  let l2 = rest.join(" ");
  if (l2.length > max) l2 = l2.slice(0, max - 1) + "…";
  return [l1, l2];
}

// Select every (set, value) pair, or clear them all if they're already on.
function _toggleTogether(pairs) {
  const allOn = pairs.every(([set, v]) => set.has(v));
  pairs.forEach(([set, v]) => { if (allOn) set.delete(v); else set.add(v); });
}

function renderSankey(flow, nodeCounts = {}) {
  const el = d3.select("#sankey-chart");
  el.selectAll("*").remove();
  flow = flow || {};

  const mode = _sankeyMode(flow);
  $$(".seg-btn[data-sankey]").forEach(b => {
    const on = b.dataset.sankey === mode;
    b.classList.toggle("seg-btn--active", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  const sub = document.getElementById("sankey-sub");
  if (sub) sub.innerHTML = `actor &rarr; type &rarr; ${mode === "target" ? "target type" : "target country"}`;

  let rows = (flow[mode] || []).slice();
  if (!rows.length) {
    el.append("div").style("padding", "2rem").style("color", "#666").text("No data available.");
    return;
  }

  // End column. Countries: the 10 busiest, the rest folded into "Others".
  const endTotals = {};
  rows.forEach(r => { endTotals[r.to] = (endTotals[r.to] || 0) + r.count; });
  let endNames = Object.entries(endTotals).sort((a, b) => b[1] - a[1]).map(([n]) => n);
  let folded = [];
  if (mode === "country" && endNames.length > 11) {
    const keep = new Set(endNames.slice(0, 10));
    folded = endNames.slice(10);
    rows = rows.map(r => keep.has(r.to) ? r : { ...r, to: "Others" });
    endNames = [...endNames.slice(0, 10), "Others"];
  }

  // Aggregate. Left links = the same paths summed over the end column, so
  // each incident-type node's inflow equals its outflow exactly.
  const actorTool = {}, toolEnd = {}, actorTotals = {}, toolTotals = {};
  rows.forEach(r => {
    const k1 = `${r.actor}|||${r.tool}`;
    actorTool[k1] = (actorTool[k1] || 0) + r.count;
    const k2 = `${r.actor}|||${r.tool}|||${r.to}`;
    toolEnd[k2] = (toolEnd[k2] || 0) + r.count;
    actorTotals[r.actor] = (actorTotals[r.actor] || 0) + r.count;
    toolTotals[r.tool] = (toolTotals[r.tool] || 0) + r.count;
  });
  const byTotal = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([n]) => n);

  const uniq = {
    actor: nodeCounts.actor || {},
    tool: nodeCounts.tool || {},
    end: (mode === "target" ? nodeCounts.target : nodeCounts.country) || {},
  };
  const nodes = [];
  const nodeIdx = {};
  const addNode = (column, name, fallback) => {
    nodeIdx[`${column}:${name}`] = nodes.length;
    let real = uniq[column][name];
    if (name === "Others" && column === "end") real = folded.reduce((acc, n) => acc + (uniq.end[n] || 0), 0);
    nodes.push({ name, column, realCount: real != null ? real : fallback });
  };
  byTotal(actorTotals).forEach(a => addNode("actor", a, actorTotals[a]));
  byTotal(toolTotals).forEach(t => addNode("tool", t, toolTotals[t]));
  endNames.forEach(x => addNode("end", x, endTotals[x] || 0));

  const links = [];
  Object.entries(actorTool).forEach(([k, value]) => {
    const [actor, tool] = k.split("|||");
    links.push({ source: nodeIdx[`actor:${actor}`], target: nodeIdx[`tool:${tool}`], value, actor });
  });
  Object.entries(toolEnd).forEach(([k, value]) => {
    const [actor, tool, to] = k.split("|||");
    links.push({ source: nodeIdx[`tool:${tool}`], target: nodeIdx[`end:${to}`], value, actor });
  });

  const container = document.querySelector(".viz-sankey");
  const width = Math.max(400, container.clientWidth - 32);
  const height = 380;
  const margin = { top: 10, right: 16, bottom: 10, left: 16 };
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;
  const nodeW = 130;

  const svg = el.append("svg").attr("width", width).attr("height", height);
  const g = svg.append("g").attr("transform", `translate(${margin.left},${margin.top})`);

  const graph = d3.sankey()
    .nodeId(d => d.index)
    .nodeWidth(nodeW)
    .nodePadding(3)
    .nodeAlign(d3.sankeyCenter)
    .iterations(64)
    .extent([[0, 0], [innerW, innerH]])({ nodes: nodes.map(d => ({ ...d })), links: links.map(d => ({ ...d })) });

  // Minimum height on end nodes so their labels always fit.
  const minNodeH = 16;
  graph.nodes.forEach(n => {
    if (n.column === "end" && (n.y1 - n.y0) < minNodeH) {
      const mid = (n.y0 + n.y1) / 2;
      n.y0 = mid - minNodeH / 2;
      n.y1 = mid + minNodeH / 2;
    }
  });

  const endSet = mode === "target" ? state.filters.targets : state.filters.countries;
  const setFor = (col) => col === "actor" ? state.filters.actors : col === "tool" ? state.filters.tools : endSet;
  const isSelected = (d) => setFor(d.column).has(d.name);
  const endColor = mode === "target" ? TARGET_COLOR : "#5c6771";
  const colorFor = (d) => d.column === "actor" ? actorColor(d.name) : d.column === "tool" ? toolColor(d.name) : endColor;

  // Links, coloured by actor so each actor's share reads through to the end.
  g.append("g")
    .selectAll("path")
    .data(graph.links)
    .enter()
    .append("path")
    .attr("class", "sankey-link")
    .attr("d", d3.sankeyLinkHorizontal())
    .attr("stroke", d => actorColor(d.actor))
    .attr("stroke-width", d => Math.max(1, d.width))
    .on("click", (_, d) => {
      const pairs = [[state.filters.actors, d.actor]];
      if (d.source.column === "tool") pairs.push([state.filters.tools, d.source.name]);
      if (d.target.column === "tool") pairs.push([state.filters.tools, d.target.name]);
      if (d.target.column === "end" && !SANKEY_NO_FILTER.has(d.target.name)) pairs.push([endSet, d.target.name]);
      _toggleTogether(pairs);
      state.page = 1;
      refresh();
    })
    .append("title")
    .text(d => d.source.column === "actor"
      ? `${d.source.name} → ${d.target.name}`
      : `${d.actor}: ${d.source.name} → ${d.target.name}`);

  const node = g.append("g")
    .selectAll("g")
    .data(graph.nodes)
    .enter()
    .append("g")
    .attr("class", "sankey-node");

  node.append("rect")
    .attr("x", d => d.x0)
    .attr("y", d => d.y0)
    .attr("width", d => Math.max(0, d.x1 - d.x0))
    .attr("height", d => Math.max(1, d.y1 - d.y0))
    .attr("fill", d => blendToBase(colorFor(d), isSelected(d) ? 0.35 : 0.15))
    .attr("stroke", d => isSelected(d) ? "#333" : colorFor(d))
    .attr("stroke-width", d => isSelected(d) ? 2.5 : 1.5)
    .attr("rx", 4)
    .style("cursor", d => (d.column === "end" && SANKEY_NO_FILTER.has(d.name)) ? "default" : "pointer")
    .on("click", (_, d) => {
      if (d.column === "end" && SANKEY_NO_FILTER.has(d.name)) return;
      toggleSet(setFor(d.column), d.name);
      state.page = 1;
      refresh();
    });

  node.on("mouseenter", function(e, d) {
    showFloatingTip(this,
      `<strong>${d.name}</strong> <span style="color:#aab;margin-left:4px;">${d.realCount} incident${d.realCount === 1 ? "" : "s"}</span>`
    );
  }).on("mouseleave", function() {
    hideFloatingTip();
  });

  // Labels inside the boxes: name (up to two lines) and unique count.
  node.each(function(d) {
    const nodeH = d.y1 - d.y0;
    if (nodeH < minNodeH * 0.8) return;
    const grp = d3.select(this);
    const cx = (d.x0 + d.x1) / 2;
    const cy = (d.y0 + d.y1) / 2;
    const isActor = d.column === "actor";
    const fontSize = isActor ? 13 : 11;
    const lines = isActor ? [d.name.length > 14 ? d.name.slice(0, 13) + "…" : d.name]
                          : (nodeH >= 28 ? _wrap2(d.name, 18) : [d.name.length > 18 ? d.name.slice(0, 17) + "…" : d.name]);
    const showCount = nodeH >= (lines.length > 1 ? 40 : 28);
    const lineH = fontSize * 1.1;
    const blockH = lines.length * lineH + (showCount ? 11 : 0);
    let y = cy - blockH / 2 + lineH * 0.8;
    const text = grp.append("text")
      .attr("text-anchor", "middle")
      .style("font-size", fontSize + "px").style("fill", isActor ? "#333" : "#444")
      .style("font-weight", isActor ? "700" : "600")
      .style("font-family", "'Inter', sans-serif")
      .style("pointer-events", "none");
    lines.forEach((ln, i) => {
      text.append("tspan").attr("x", cx).attr("y", y + i * lineH).text(ln);
    });
    if (showCount) {
      grp.append("text").attr("x", cx).attr("y", y + lines.length * lineH + 1)
        .attr("text-anchor", "middle")
        .text(d.realCount).style("font-size", "9px").style("fill", "#999")
        .style("font-family", "'Space Mono', monospace").style("pointer-events", "none");
    }
  });
}

// ========================================================================
// MAP (Leaflet with donut markers + zoom clustering)
// ========================================================================
let map, clusterLayer;

// Country centroid overrides
const CENTROID_OVERRIDES = {
  "Malta":    { lat: 35.9, lon: 14.5 },
  "Iceland":  { lat: 64.96, lon: -19.02 },
  "Portugal": { lat: 39.4, lon: -8.2 }
};

// Region clustering definitions
const MEGA_REGIONS = {
  "Europe": { lat: 50, lon: 15, countries: new Set() },
  "North America": { lat: 45, lon: -100, countries: new Set() }
};

const SUB_REGIONS = {
  "Western Europe":    { lat: 48.5, lon: 2, countries: ["France","Germany","Belgium","Netherlands","Luxembourg","Austria","Switzerland","Liechtenstein"] },
  "Eastern Europe":    { lat: 50, lon: 25, countries: ["Poland","Czechia","Slovakia","Hungary","Romania","Bulgaria","Moldova","Ukraine","Belarus"] },
  "Nordic":            { lat: 62, lon: 15, countries: ["Sweden","Norway","Finland","Denmark","Iceland"] },
  "Baltic":            { lat: 57, lon: 24, countries: ["Estonia","Latvia","Lithuania"] },
  "Southern Europe":   { lat: 41, lon: 14, countries: ["Italy","Spain","Portugal","Greece","Malta","Cyprus","Croatia","Slovenia","Montenegro","Albania","North Macedonia","Serbia","Bosnia and Herzegovina","Kosovo"] },
  "Caucasus/EaP":      { lat: 42, lon: 44, countries: ["Georgia","Armenia","Azerbaijan"] },
  "British Isles":     { lat: 54, lon: -2, countries: ["United Kingdom","Ireland"] },
  "North America":     { lat: 45, lon: -100, countries: ["United States","Canada"] }
};

function getSubRegion(country) {
  for (const [region, def] of Object.entries(SUB_REGIONS)) {
    if (def.countries.includes(country)) return region;
  }
  return null;
}

function getMegaRegion(country) {
  for (const [, def] of Object.entries(SUB_REGIONS)) {
    if (def.countries.includes(country)) {
      if (def.countries.includes("United States")) return "North America";
      return "Europe";
    }
  }
  return null;
}

function initMap() {
  if (map) return map;
  map = L.map("map", { scrollWheelZoom: true, worldCopyJump: true }).setView([25, 0], 2);

  // CARTO raster basemaps now require an API key (free tier: 5M tiles/month).
  L.tileLayer(
    "https://{s}.basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}{r}.png?key=cb1_2pbw_1_3be480ab30ad43f1000ecc0b",
    { maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>' }
  ).addTo(map);

  clusterLayer = L.markerClusterGroup({
    maxClusterRadius: (zoom) => {
      if (zoom <= 3) return 120;
      if (zoom <= 5) return 60;
      return 30;
    },
    iconCreateFunction: (cluster) => {
      const counts = {};
      cluster.getAllChildMarkers().forEach(m => {
        const parts = m.options.actorCounts || {};
        for (const [a, c] of Object.entries(parts)) counts[a] = (counts[a] || 0) + c;
      });
      const tot = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
      const donutData = donutSVG(counts, tot);
      const size = donutData.containerSize;
      const anchor = size / 2;
      return L.divIcon({
        html: `<div style="position:relative;width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;">${donutData.svg}<div class="lmc-label">${tot}</div></div>`,
        className: "",
        iconSize: [size, size],
        iconAnchor: [anchor, anchor]
      });
    }
  });
  map.addLayer(clusterLayer);
  return map;
}

function renderMap(countryRows, countryMeta) {
  initMap();
  clusterLayer.clearLayers();

  // Apply centroid overrides
  for (const [country, coords] of Object.entries(CENTROID_OVERRIDES)) {
    if (!countryMeta[country]) countryMeta[country] = coords;
    else { countryMeta[country].lat = coords.lat; countryMeta[country].lon = coords.lon; }
  }

  // Group by country
  const byCountry = {};
  countryRows.forEach(r => {
    if (!byCountry[r.country]) byCountry[r.country] = {};
    byCountry[r.country][r.actor] = (byCountry[r.country][r.actor] || 0) + r.count;
  });

  for (const [country, counts] of Object.entries(byCountry)) {
    const m = countryMeta[country];
    if (!m) {
      // Silent drops here are how a new country sneaks in unplotted.
      // Make it visible in the console so we notice the next one.
      console.warn(
        `[map] Skipping ${country}: no centroid in COUNTRY_CENTROIDS. ` +
        `Add it in app.py and the marker will appear.`
      );
      continue;
    }
    const tot = Object.values(counts).reduce((a, b) => a + b, 0);
    const donutData = donutSVG(counts, tot);
    const size = donutData.containerSize;
    const anchor = size / 2;
    const icon = L.divIcon({
      html: `<div style="position:relative;width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;">${donutData.svg}<div class="lmc-label">${tot}</div></div>`,
      className: "",
      iconSize: [size, size],
      iconAnchor: [anchor, anchor]
    });
    const marker = L.marker([m.lat, m.lon], {
      icon,
      title: `${country}: ${tot} incidents`,
      actorCounts: counts
    }).on("click", () => {
      toggleSet(state.filters.countries, country);
      state.page = 1;
      refresh();
    });
    marker.bindTooltip(`<strong>${country}</strong><br>${tot} incidents`, { direction: "top", offset: [0, -anchor] });
    clusterLayer.addLayer(marker);
  }

  if (clusterLayer.getLayers().length) {
    map.fitBounds(clusterLayer.getBounds(), { padding: [40, 40], maxZoom: 5 });
  }
}

// Renders the EU / NATO / Other stacked-segment bar that hangs off the
// bottom of the map. `breakdown` is now {EU: {<actor>: n, ..., _total: t}, ...}.
// Each top-level section is a clickable filter (toggles state.filters.mgroup);
// inside each section we stack actor-colored sub-segments. Section labels
// drop their text when the section is too narrow (~7% of the bar).
function renderMultilateralBar(breakdown) {
  const wrap = document.getElementById("multilateral-bar");
  const track = document.getElementById("multilateral-bar-track");
  if (!wrap || !track) return;

  const groupKeys = ["EU", "NATO", "Other"];
  const totals = groupKeys.map(k => (breakdown && breakdown[k] && breakdown[k]._total) || 0);
  const total = totals.reduce((s, n) => s + n, 0);
  if (!total) {
    wrap.hidden = true;
    track.innerHTML = "";
    return;
  }
  wrap.hidden = false;
  track.innerHTML = "";

  groupKeys.forEach((key, i) => {
    const groupTotal = totals[i];
    if (!groupTotal) return;
    const bucket = breakdown[key] || {};
    const pct = (groupTotal / total) * 100;
    const showName = pct >= 7;
    const selected = state.filters.mgroup === key;

    const seg = document.createElement("div");
    seg.className = "multilateral-bar-seg" + (selected ? " multilateral-bar-seg--selected" : "");
    seg.style.flex = `${groupTotal} 1 0`;
    seg.dataset.group = key;
    seg.title = `${key}: ${groupTotal} incident${groupTotal === 1 ? "" : "s"} — click to filter`;

    // Sub-stack: actor-colored mini bars covering 100% of the section width
    // proportional to actor counts within the group.
    const actors = Object.keys(bucket)
      .filter(k => k !== "_total")
      .sort((a, b) => bucket[b] - bucket[a]);
    actors.forEach(actor => {
      const sub = document.createElement("div");
      sub.className = "multilateral-bar-sub";
      sub.style.flex = `${bucket[actor]} 1 0`;
      sub.style.background = actorColor(actor);
      sub.title = `${key} · ${actor}: ${bucket[actor]}`;
      seg.appendChild(sub);
    });

    // Section label overlays the colored stack.
    const labelWrap = document.createElement("div");
    labelWrap.className = "multilateral-bar-label-overlay";
    labelWrap.innerHTML =
      `<span class="seg-count">${groupTotal}</span>` +
      (showName ? `<span class="seg-name">${key}</span>` : "");
    seg.appendChild(labelWrap);

    seg.addEventListener("click", () => {
      state.filters.mgroup = state.filters.mgroup === key ? "" : key;
      state.page = 1;
      refresh();
    });

    track.appendChild(seg);
  });
}

function calculateDonutRadius(total) {
  const minR = 16, maxR = 34;
  const scale = Math.log(total + 1) / Math.log(101);
  return minR + (maxR - minR) * Math.min(scale, 1);
}

function donutSVG(counts, total) {
  const actors = Object.keys(counts);
  total = total || actors.reduce((s, a) => s + counts[a], 0) || 1;
  const r = calculateDonutRadius(total);
  const containerSize = Math.max(40, r * 2 + 8);
  const arc = d3.arc().innerRadius(r * 0.55).outerRadius(r);
  let start = 0;

  const paths = actors.map(a => {
    const val = counts[a];
    const angle = (val / total) * 2 * Math.PI;
    const d = arc({ startAngle: start, endAngle: start + angle });
    const fill = actorColor(a);
    start += angle;
    return `<path d="${d}" fill="${fill}"></path>`;
  }).join("");

  return {
    svg: `<svg viewBox="${-r} ${-r} ${r*2} ${r*2}" width="${r*2}" height="${r*2}">${paths}</svg>`,
    radius: r,
    containerSize
  };
}

// ========================================================================
// STACKED BAR CHART (incident types by actor)
// ========================================================================
function renderStacked(rows) {
  const el = d3.select("#stackedbar");
  el.selectAll("*").remove();

  if (!rows.length) {
    el.append("div").style("padding", "2rem").style("color", "#666").text("No data.");
    return;
  }

  const tools = Array.from(new Set(rows.map(d => d.tool))).sort();
  const actors = Array.from(new Set(rows.map(d => d.actor))).sort();
  initializeToolColors(tools);

  const nested = d3.rollup(rows, v => {
    const byActor = d3.rollup(v, vv => d3.sum(vv, d => d.count), d => d.actor);
    return Object.fromEntries(byActor);
  }, d => d.tool);
  const seriesData = tools.map(t => ({ tool: t, ...nested.get(t) }));

  const container = document.querySelector(".stacked-section");
  const width = Math.max(400, container.clientWidth - 32);
  const height = Math.max(200, tools.length * 32 + 60);

  const svg = el.append("svg").attr("width", width).attr("height", height);
  const labelW = 180;

  const x = d3.scaleLinear()
    .domain([0, d3.max(seriesData, d => d3.sum(actors, a => d[a] || 0)) || 1])
    .range([labelW, width - 20]);

  const y = d3.scaleBand().domain(tools).range([16, height - 16]).paddingInner(0.25);

  // Tool labels
  tools.forEach(tool => {
    const tc = toolColor(tool);
    const grp = svg.append("g").attr("class", "axis-click").style("cursor", "pointer")
      .on("click", () => { toggleSet(state.filters.tools, tool); state.page = 1; refresh(); });

    grp.append("rect")
      .attr("x", 8).attr("y", y(tool) + 1)
      .attr("width", labelW - 16).attr("height", y.bandwidth() - 2)
      .attr("rx", 4)
      .attr("fill", blendToBase(tc, 0.12))
      .attr("stroke", tc)
      .attr("stroke-width", 1.5);

    grp.append("text")
      .attr("x", labelW / 2).attr("y", y(tool) + y.bandwidth() / 2 + 4)
      .attr("text-anchor", "middle")
      .style("font-size", "11px").style("fill", "#5C6771").style("font-weight", "600")
      .style("font-family", "'Inter', sans-serif")
      .text(tool);
  });

  // Stacked segments
  tools.forEach(tool => {
    let x0 = labelW;
    actors.forEach(actor => {
      const value = (seriesData.find(s => s.tool === tool)?.[actor]) || 0;
      if (!value) return;
      const barW = Math.max(0, x(value) - x(0));
      svg.append("rect")
        .attr("class", "sb-seg")
        .attr("x", x0).attr("y", y(tool))
        .attr("width", barW).attr("height", y.bandwidth())
        .attr("fill", actorColor(actor))
        .attr("rx", 1)
        .on("click", () => {
          toggleSet(state.filters.tools, tool);
          toggleSet(state.filters.actors, actor);
          state.page = 1; refresh();
        })
        .append("title").text(`${tool} \u2022 ${actor}: ${value}`);
      x0 += barW;
    });
  });

  // Actor legend — pill style matching filter bar
  const legend = svg.append("g").attr("transform", `translate(${labelW + 8}, ${height - 14})`);
  let legendX = 0;
  actors.forEach((a) => {
    const ac = actorColor(a);
    const lg = legend.append("g").attr("transform", `translate(${legendX}, 0)`);
    const txt = lg.append("text").attr("y", 11).text(a)
      .style("font-size", "11px").style("fill", "#5C6771").style("font-weight", "600")
      .style("font-family", "'Inter', sans-serif");
    const tw = txt.node().getComputedTextLength();
    lg.insert("rect", "text").attr("x", -6).attr("y", -1).attr("width", tw + 12)
      .attr("height", 15).attr("rx", 4)
      .attr("fill", blendToBase(ac, 0.12))
      .attr("stroke", ac).attr("stroke-width", 1.5);
    legendX += tw + 20;
  });
}

// ========================================================================
// WHO TARGETS WHAT: threat actor x target type matrix
// Click a cell to filter the page to that pair and list the named targets
// (entities tagged as targets) in those incidents.
// ========================================================================
const TARGET_COLOR = "#2B7A6B";

function _esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function _hexRgb(hex) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map(c => c + c).join("") : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function renderTargetMatrix(rows, unclassified, names) {
  const el = document.getElementById("target-matrix");
  const drill = document.getElementById("target-drill");
  if (!el) return;
  unclassified = unclassified || {};
  names = names || {};

  const targets = (meta.targets || []).map(t => t[0]);
  const counts = {};
  rows.forEach(r => { counts[`${r.actor}|||${r.target}`] = r.count; });
  const actors = (meta.actors || []).map(a => a[0])
    .filter(a => rows.some(r => r.actor === a) || unclassified[a]);
  rows.forEach(r => { if (!actors.includes(r.actor)) actors.push(r.actor); });
  const uncTotal = Object.values(unclassified).reduce((a, b) => a + b, 0);

  if (!actors.length) {
    el.innerHTML = '<p class="tm-empty">No incidents match the current filters.</p>';
    if (drill) drill.innerHTML = "";
    return;
  }
  if (!rows.length) {
    el.innerHTML = `<p class="tm-empty">None of the ${uncTotal} incident${uncTotal === 1 ? "" : "s"} in this view has a target type yet.</p>`;
    if (drill) drill.innerHTML = "";
    return;
  }

  const max = Math.max(1, ...rows.map(r => r.count));
  const selA = state.filters.actors.size === 1 ? [...state.filters.actors][0] : null;
  const selT = state.filters.targets.size === 1 ? [...state.filters.targets][0] : null;
  const showUnc = uncTotal > 0;

  let html = '<table class="tm"><thead><tr><th scope="col" class="tm-corner">Actor</th>';
  targets.forEach(t => {
    const on = state.filters.targets.has(t);
    html += `<th scope="col"><button type="button" class="tm-col${on ? " is-on" : ""}" data-target="${_esc(t)}" aria-pressed="${on}">${_esc(t)}</button></th>`;
  });
  if (showUnc) html += '<th scope="col" class="tm-unc-h">Not yet classified</th>';
  html += "</tr></thead><tbody>";
  actors.forEach(a => {
    const color = actorColor(a);
    const [r, g, b] = _hexRgb(color);
    const on = state.filters.actors.has(a);
    html += `<tr><th scope="row"><button type="button" class="tm-row${on ? " is-on" : ""}" data-actor="${_esc(a)}" aria-pressed="${on}"><span class="tm-swatch" style="background:${color}"></span>${_esc(a)}</button></th>`;
    targets.forEach(t => {
      const c = counts[`${a}|||${t}`] || 0;
      if (!c) { html += '<td class="tm-zero" aria-label="0">&middot;</td>'; return; }
      const alpha = 0.1 + 0.75 * (c / max);
      const sel = a === selA && t === selT;
      html += `<td><button type="button" class="tm-cell${sel ? " is-sel" : ""}" data-actor="${_esc(a)}" data-target="${_esc(t)}"`
        + ` style="background:rgba(${r},${g},${b},${alpha.toFixed(2)});color:${alpha > 0.5 ? "#fff" : "#1C2024"}"`
        + ` aria-label="${_esc(a)}, ${_esc(t)}: ${c} incident${c === 1 ? "" : "s"}" aria-pressed="${sel}">${c}</button></td>`;
    });
    if (showUnc) html += `<td class="tm-unc">${unclassified[a] || "&middot;"}</td>`;
    html += "</tr>";
  });
  html += "</tbody></table>";
  el.innerHTML = html;

  el.querySelectorAll(".tm-cell").forEach(btn => btn.addEventListener("click", () => {
    const a = btn.dataset.actor, t = btn.dataset.target;
    if (a === selA && t === selT) {
      state.filters.actors.delete(a);
      state.filters.targets.delete(t);
    } else {
      state.filters.actors.clear(); state.filters.actors.add(a);
      state.filters.targets.clear(); state.filters.targets.add(t);
    }
    state.page = 1;
    refresh();
  }));
  el.querySelectorAll(".tm-col").forEach(btn => btn.addEventListener("click", () => {
    toggleSet(state.filters.targets, btn.dataset.target); state.page = 1; refresh();
  }));
  el.querySelectorAll(".tm-row").forEach(btn => btn.addEventListener("click", () => {
    toggleSet(state.filters.actors, btn.dataset.actor); state.page = 1; refresh();
  }));

  // Drill-down under the matrix.
  if (!drill) return;
  if (!(selA && selT)) {
    drill.innerHTML = '<p class="tm-hint">Click a cell to filter the page to those incidents and list the named targets behind them.</p>';
    return;
  }
  const list = names[`${selA}|||${selT}`] || [];
  let d = `<div class="tm-drill-h">Named targets in <strong>${_esc(selA)}</strong> &times; <strong>${_esc(selT)}</strong> incidents</div>`;
  if (!list.length) {
    d += '<p class="tm-hint">No named targets are recorded for these incidents.</p>';
  } else {
    d += '<div class="tm-names">' + list.map(n => {
      const on = state.filters.entities.has(n.normalized_name);
      return `<button type="button" class="tm-name${on ? " is-on" : ""}" data-norm="${_esc(n.normalized_name)}" aria-pressed="${on}">${_esc(n.name)} <span>${n.count}</span></button>`;
    }).join("") + "</div>";
  }
  drill.innerHTML = d;
  drill.querySelectorAll(".tm-name").forEach(btn => btn.addEventListener("click", () => {
    toggleSet(state.filters.entities, btn.dataset.norm); state.page = 1; refresh();
  }));
}

// Matrix / Named entities tabs in the same card.
const ENT_TAB_TEXT = {
  matrix: {
    heading: "WHO TARGETS WHAT",
    sub: "threat actor &times; target type &middot; click a cell to filter",
    tip: "Each cell counts incidents where that actor went after that kind of target. An incident can have more than one target type, so a row can add up to more than the actor's incident total. Click a cell to filter the page and see the named targets behind it.",
  },
  entities: {
    heading: "NAMED ENTITIES",
    sub: "co-occurrence by incident",
    tip: "Chord arcs around the perimeter are entities sized by incident count. Lines between arcs show co-occurrence in the same incident. The network view is an alternate force-directed layout.",
  },
};

function bindEntityTabs() {
  const tabs = $$(".ent-tab");
  tabs.forEach(b => b.addEventListener("click", () => {
    const tab = b.dataset.tab;
    tabs.forEach(x => {
      const on = x === b;
      x.classList.toggle("seg-btn--active", on);
      x.setAttribute("aria-selected", on ? "true" : "false");
    });
    $("#ent-panel-matrix").hidden = tab !== "matrix";
    $("#ent-panel-entities").hidden = tab !== "entities";
    const txt = ENT_TAB_TEXT[tab];
    $("#ent-heading").textContent = txt.heading;
    $("#ent-sub").innerHTML = txt.sub;
    $("#ent-tip").setAttribute("data-tip", txt.tip);
    // The chord measures its container, so draw it once it's visible.
    if (tab === "entities") renderEntityFiltered();
  }));
}

// ========================================================================
// TTP TREEMAP (nested: incident type > TTP, sized by count)
// ========================================================================
function renderTtpTreemap(ttpByType) {
  const el = d3.select("#ttp-treemap");
  if (!el.node()) return;
  el.selectAll("*").remove();

  // Build hierarchy: root > incident_type > ttp
  const children = [];
  for (const [type, rows] of Object.entries(ttpByType)) {
    if (!rows || !rows.length) continue;
    const ttpCounts = {};
    rows.forEach(r => { ttpCounts[r.ttp] = (ttpCounts[r.ttp] || 0) + r.count; });
    const typeChildren = Object.entries(ttpCounts).map(([ttp, count]) => ({ name: ttp, value: count, type }));
    if (typeChildren.length) children.push({ name: type, children: typeChildren });
  }

  if (!children.length) {
    el.append("div").style("padding", "1rem").style("color", "#999").style("text-align", "center").style("font-size", "13px").text("No TTPs yet.");
    return;
  }

  const container = el.node();
  const width = container.clientWidth || 800;
  const height = 160;

  const root = d3.hierarchy({ name: "root", children })
    .sum(d => d.value || 0)
    .sort((a, b) => b.value - a.value);

  d3.treemap().size([width, height]).padding(2).paddingTop(16).round(true)(root);

  const svg = el.append("svg").attr("width", width).attr("height", height);

  // Type groups
  const typeGroups = svg.selectAll("g.type-group")
    .data(root.children || [])
    .join("g").attr("class", "type-group");

  // Type header background
  typeGroups.append("rect")
    .attr("x", d => d.x0).attr("y", d => d.y0)
    .attr("width", d => d.x1 - d.x0).attr("height", d => d.y1 - d.y0)
    .attr("fill", d => {
      const tc = toolColor(d.data.name);
      return tc ? blendToBase(tc, 0.06) : "rgba(0,0,0,.02)";
    })
    .attr("stroke", "rgba(0,0,0,.08)").attr("rx", 3);

  // Type label
  typeGroups.append("text")
    .attr("x", d => d.x0 + 4).attr("y", d => d.y0 + 11)
    .style("font-size", "9px").style("fill", "#999").style("font-weight", "600")
    .style("font-family", "'Space Mono', monospace").style("text-transform", "uppercase")
    .text(d => d.data.name.replace(/_/g, " "));

  // TTP leaves
  const leaves = svg.selectAll("g.leaf")
    .data(root.leaves())
    .join("g").attr("class", "leaf").style("cursor", "pointer");

  const activeTtp = state.filters.ttp;

  leaves.append("rect")
    .attr("x", d => d.x0).attr("y", d => d.y0)
    .attr("width", d => Math.max(0, d.x1 - d.x0)).attr("height", d => Math.max(0, d.y1 - d.y0))
    .attr("fill", d => {
      const tc = toolColor(d.parent.data.name);
      return tc ? blendToBase(tc, d.data.name === activeTtp ? 0.5 : 0.25) : "rgba(0,0,0,.06)";
    })
    .attr("stroke", d => d.data.name === activeTtp ? "#333" : null)
    .attr("stroke-width", d => d.data.name === activeTtp ? 2 : 0)
    .attr("rx", 2);

  leaves.append("text")
    .attr("x", d => d.x0 + 4).attr("y", d => d.y0 + (d.y1 - d.y0) / 2 + 4)
    .style("font-size", d => (d.x1 - d.x0) < 60 ? "0" : "11px")
    .style("fill", d => d.data.name === activeTtp ? "#222" : "#5C6771")
    .style("font-weight", d => d.data.name === activeTtp ? "700" : "500")
    .style("font-family", "'Inter', sans-serif")
    .text(d => {
      const w = d.x1 - d.x0;
      if (w < 60) return "";
      const label = `${d.data.name} (${d.data.value})`;
      return w < 100 ? d.data.name : label;
    });

  leaves.append("title").text(d => `${d.parent.data.name} \u203a ${d.data.name}: ${d.data.value}`);

  // Click: filter incidents by TTP
  leaves.on("click", (e, d) => {
    state.filters.ttp = state.filters.ttp === d.data.name ? "" : d.data.name;
    state.page = 1;
    refresh();
  });

  // Hover
  leaves.on("mouseenter", function(e, d) {
    d3.select(this).select("rect").attr("stroke", "#333").attr("stroke-width", 1.5);
  }).on("mouseleave", function() {
    d3.select(this).select("rect").attr("stroke", null).attr("stroke-width", null);
  });
}

// ========================================================================
// INCIDENT LIST (reverse chronological)
// ========================================================================
function renderList(incidents) {
  const el = $("#list");
  el.innerHTML = "";

  if (!incidents.length) {
    el.innerHTML = '<div style="padding:2rem;color:#666;text-align:center;">No incidents match the current filters.</div>';
    return;
  }

  incidents.forEach(inc => {
    const d = document.createElement("div");
    d.className = "incident";
    const primaryActor = (inc.actors || [])[0];
    if (primaryActor) d.style.setProperty("--card-accent", actorColor(primaryActor));

    // Year range display
    const startYr = inc.start_year || "?";
    // end_year null = open-ended; a concrete year means we know when it ended.
    const endYr = inc.end_year || "ongoing";
    const yearRange = startYr === endYr ? `${startYr}` : `${startYr} \u2014 ${endYr}`;

    // Actor pills
    const actorPills = (inc.actors || []).map(a =>
      `<span class="tag tag-actor pill-tag" data-v="${a}" style="background:${blendToBase(actorColor(a), 0.12)};border-color:${actorColor(a)};color:#5C6771">${a}</span>`
    ).join("");

    // Country pills
    const countryPills = (inc.countries || []).map(c =>
      `<span class="tag tag-country" data-v="${c}">${c}</span>`
    ).join("");

    // Tool/type pills — filled with type color
    const toolPills = (inc.tools || []).map(t =>
      `<span class="tag tag-tool pill-tag" data-v="${t}" style="background:${blendToBase(toolColor(t), 0.12)};border-color:${toolColor(t)};color:#5C6771">${t}</span>`
    ).join("");

    // Type / TTP combined
    const ttpSuffix = (inc.ttps || []).length
      ? ' <span class="tag-sep">/</span> ' + (inc.ttps || []).map(t => `<span class="tag tag-ttp" data-v="${t}">${t}</span>`).join("")
      : "";

    const targetTags = (inc.targets || []).map(t =>
      `<span class="tag tag-target" data-v="${t}">${t}</span>`
    ).join("");

    const adminEditLink = window.isAdmin
      ? `<a href="https://admin.ait.isd.ngo/incidents/${inc.id}" class="admin-edit-link" title="Edit in Admin" target="_blank" rel="noopener" onclick="event.stopPropagation()">&#9998;</a>` : "";

    const summarySnippet = (inc.summary || "").substring(0, 200);

    // Separator
    const sep = '<span class="tag-sep">&gt;</span>';
    const typeSep = '<span class="tag-sep">//</span>';

    d.innerHTML = `
      ${adminEditLink}
      <div class="title" data-id="${inc.id}">
        ${inc.title || "(untitled)"}
      </div>
      <div class="meta">
        <span>${yearRange}</span>
        ${inc.campaign_name ? `<span>Campaign: ${inc.campaign_name}</span>` : ""}
      </div>
      ${summarySnippet ? `<div class="summary-text">${summarySnippet}${(inc.summary||"").length > 200 ? "..." : ""}</div>` : ""}
      <div class="tags-row">
        <div class="tags tags-left">
          ${actorPills}${actorPills && countryPills ? sep : ""}${countryPills}${targetTags ? sep + targetTags : ""}
        </div>
        <div class="tags tags-right">
          ${toolPills}${ttpSuffix}
        </div>
      </div>
    `;
    el.appendChild(d);
  });

  // Bind tag clicks
  $$(".tag-actor").forEach(t => t.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleSet(state.filters.actors, e.currentTarget.dataset.v);
    state.page = 1; refresh();
  }));
  $$(".tag-country").forEach(t => t.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleSet(state.filters.countries, e.currentTarget.dataset.v);
    state.page = 1; refresh();
  }));
  $$(".tag-tool").forEach(t => t.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleSet(state.filters.tools, e.currentTarget.dataset.v);
    state.page = 1; refresh();
  }));
  $$(".tag-target").forEach(t => t.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleSet(state.filters.targets, e.currentTarget.dataset.v);
    state.page = 1; refresh();
  }));
  $$(".tag-ttp").forEach(t => t.addEventListener("click", (e) => {
    e.stopPropagation();
    const v = e.currentTarget.dataset.v;
    state.filters.ttp = state.filters.ttp === v ? "" : v;
    state.page = 1; refresh();
  }));

  // Highlight active tags
  $$(".tag-actor").forEach(t => { if (state.filters.actors.has(t.dataset.v)) t.classList.add("selected"); });
  $$(".tag-country").forEach(t => { if (state.filters.countries.has(t.dataset.v)) t.classList.add("selected"); });
  $$(".tag-tool").forEach(t => { if (state.filters.tools.has(t.dataset.v)) t.classList.add("selected"); });
  $$(".tag-ttp").forEach(t => { if (state.filters.ttp === t.dataset.v) t.classList.add("selected"); });
  $$(".tag-target").forEach(t => { if (state.filters.targets.has(t.dataset.v)) t.classList.add("selected"); });

  // Bind entire card click -> modal (except links/tags)
  $$(".incident").forEach(card => {
    card.style.cursor = "pointer";
    card.addEventListener("click", (e) => {
      // Don't open modal if clicking a tag or link
      if (e.target.closest(".tag") || e.target.closest("a")) return;
      const id = card.querySelector(".title")?.dataset.id;
      const inc = incidents.find(i => String(i.id) === String(id));
      if (inc) openModal(inc);
    });
  });
}

function extractDomain(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return url; }
}

// ========================================================================
// INCIDENT DETAIL MODAL (top-secret classified file style)
// ========================================================================
function openModal(inc) {
  const body = $("#modal-body");

  const startYr = inc.start_year || "?";
  // end_year null = open-ended; a concrete year means we know when it ended.
    const endYr = inc.end_year || "ongoing";
  const yearRange = startYr === endYr ? `${startYr}` : `${startYr} \u2014 ${endYr}`;

  const actorTags = (inc.actors || []).map(a =>
    `<span class="modal-tag" style="background:${blendToBase(actorColor(a), 0.12)};border-color:${actorColor(a)};color:#5C6771">${a}</span>`
  ).join("");

  const countryTags = (inc.countries || []).map(c =>
    `<span class="modal-tag">${c}</span>`
  ).join("");

  const toolTags = (inc.tools || []).map(t =>
    `<span class="modal-tag" style="background:${blendToBase(toolColor(t), 0.12)};border-color:${toolColor(t)};color:#5C6771">${t}</span>`
  ).join("");

  const sourceLinks = (inc.source_urls || []).map(s =>
    `<div class="modal-source"><a href="${s}" target="_blank" rel="noopener">${s}</a></div>`
  ).join("");

  const entityTags = (inc.entities || []).map(e => {
    const cls = e.role === 'perpetrator' || e.role === 'attributed_group' ? 'ent-perp'
      : e.role === 'target' ? 'ent-tgt' : e.role === 'tool' ? 'ent-tool' : 'ent-src';
    return `<span class="modal-tag modal-tag--${cls}" title="${e.entity_type} — ${e.role}">${e.name}</span>`;
  }).join("");

  const ttpTags = (inc.ttps || []).map(t =>
    `<span class="modal-tag modal-tag--ttp">${t}</span>`
  ).join("");

  // Find related incidents (shared entities, excluding self)
  const incEntityIds = new Set((inc.entities || []).map(e => (e.normalized_name || e.name).toLowerCase()));
  let related = [];
  if (lastData && lastData.incidents && incEntityIds.size) {
    const allIncs = _allIncidentsCache || [];
    related = allIncs
      .filter(other => other.id !== inc.id)
      .map(other => {
        const otherIds = new Set((other.entities || []).map(e => (e.normalized_name || e.name).toLowerCase()));
        const overlap = [...incEntityIds].filter(id => otherIds.has(id)).length;
        return { ...other, overlap };
      })
      .filter(o => o.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap)
      .slice(0, 3);
  }

  const confPct = inc.confidence_score != null ? Math.round(inc.confidence_score * 100) : null;
  const confidence = confPct != null
    ? `${confPct}%
       <span class="confidence-bar"><span class="confidence-fill" style="width:${confPct}%"></span></span>`
    : "N/A";

  const adminLink = window.isAdmin
    ? `<a href="https://admin.ait.isd.ngo/incidents/${inc.id}" title="Edit" target="_blank" rel="noopener">&#9998; Edit in Review UI</a>` : "";

  // Build type/TTP combined line: "Cyber Operations / data theft, network intrusion"
  const typeTtpLine = (inc.tools || []).map(t => {
    const tc = toolColor(t);
    const tag = `<span class="modal-tag" style="background:${blendToBase(tc, 0.12)};border-color:${tc};color:#5C6771">${t}</span>`;
    // Find TTPs belonging to this type
    const matchingTtps = (inc.ttps || []).filter(ttp => {
      // Check if this TTP's parent type matches (use display name mapping)
      return true; // show all TTPs alongside — they're already per-type from extraction
    });
    return tag;
  }).join("") + (inc.ttps && inc.ttps.length ? ' <span style="color:#bbb;margin:0 4px;">/</span> ' +
    inc.ttps.map(t => `<span class="modal-tag modal-tag--ttp">${t}</span>`).join("") : "");

  body.innerHTML = `
    <div class="file-header">
      <h2>${inc.title || "(untitled)"}</h2>
      <div class="date-range">${yearRange}${inc.campaign_name ? ` &middot; ${inc.campaign_name}` : ''}</div>
    </div>

    <div class="field-value">${inc.summary || "No summary available."}</div>

    <div class="modal-row">
      <div><div class="field-label">Threat Actors</div><div class="modal-tags">${actorTags || "—"}</div></div>
      <div style="text-align:right;"><div class="field-label" style="text-align:right;">Target Countries</div><div class="modal-tags" style="justify-content:flex-end;">${countryTags || "—"}</div></div>
    </div>

    <div class="modal-row">
      <div><div class="field-label">Type / TTPs</div><div class="modal-tags">${typeTtpLine || "—"}</div></div>
    </div>

    <div class="modal-row">
      <div><div class="field-label">Target Types</div><div class="modal-tags">${(inc.targets || []).map(t => `<span class="modal-tag modal-tag--target">${t}</span>`).join("") || "—"}</div></div>
    </div>

    ${entityTags ? `
    <div class="field-label">Entities</div>
    <div class="field-value"><div class="modal-tags">${entityTags}</div></div>
    ` : ""}

    ${inc.attribution_basis ? `
    <div class="field-label">Attribution</div>
    <div class="field-value" style="font-size:13px;color:#666;">${inc.attribution_basis}</div>
    ` : ""}

    ${sourceLinks ? `
    <div class="field-label">Sources</div>
    <div class="field-value">${sourceLinks}</div>
    ` : ""}

    ${related.length ? `
    <div class="field-label">Related Incidents <span style="font-weight:400;color:#999;">(shared entities)</span></div>
    <div class="field-value">
      ${related.map(r => `<div class="modal-related" data-id="${r.id}" style="cursor:pointer;padding:4px 0;border-bottom:1px solid rgba(0,0,0,.05);">
        <strong>${r.title}</strong>
        <span style="color:#999;font-size:12px;margin-left:6px;">${r.overlap} shared</span>
      </div>`).join("")}
    </div>
    ` : ""}

    ${adminLink ? `<div class="modal-footer">${adminLink}</div>` : ""}
  `;

  // Share button (next to the close X) copies the incident permalink
  const shareBtn = $("#modal-share");
  if (shareBtn) {
    shareBtn.classList.remove("copied");
    shareBtn.title = "Copy share link";
    shareBtn.onclick = () => {
      navigator.clipboard.writeText(`${window.location.origin}/incident/${inc.slug || inc.id}`).then(() => {
        shareBtn.classList.add("copied");
        shareBtn.title = "Link copied!";
        setTimeout(() => {
          shareBtn.classList.remove("copied");
          shareBtn.title = "Copy share link";
        }, 1500);
      });
    };
  }

  // Bind related incident clicks
  body.querySelectorAll(".modal-related").forEach(el => {
    el.addEventListener("click", () => {
      const rid = el.dataset.id;
      const related = _allIncidentsCache.find(i => i.id === rid);
      if (related) openModal(related);
    });
  });

  showSlideover();
  $("#incident-modal").scrollTop = 0; // related-incident jumps start at the top
  document.body.style.overflow = "hidden";

  // Push incident permalink to URL
  const slug = inc.slug || inc.id;
  history.pushState({ modal: slug }, "", `/incident/${slug}`);
}

// Slide-in/out choreography: display toggles can't animate, so display:flex
// goes on first, then .open a frame later for the enter transition; on close
// .open comes off and the overlay hides after the exit transition finishes.
function showSlideover() {
  const ov = $("#incident-modal-overlay");
  ov.style.display = "flex";
  void ov.offsetWidth; // force reflow so the enter transition actually runs
  ov.classList.add("open");
}

function hideSlideover() {
  const ov = $("#incident-modal-overlay");
  ov.classList.remove("open");
  setTimeout(() => {
    if (!ov.classList.contains("open")) ov.style.display = "none";
  }, 280);
}

function closeModal() {
  if (!$("#incident-modal-overlay").classList.contains("open")) return;
  hideSlideover();
  document.body.style.overflow = "";

  // Restore the filter URL (or just root)
  const filterUrl = buildFilterURL();
  history.pushState({}, "", filterUrl || "/");
}

function buildFilterURL() {
  const p = new URLSearchParams();
  if (state.filters.start) p.set("start", state.filters.start);
  if (state.filters.end) p.set("end", state.filters.end);
  if (state.filters.q) p.set("q", state.filters.q);
  if (state.filters.actors.size) p.set("actors", Array.from(state.filters.actors).join(","));
  if (state.filters.countries.size) p.set("countries", Array.from(state.filters.countries).join(","));
  if (state.filters.tools.size) p.set("tools", Array.from(state.filters.tools).join(","));
  if (state.filters.targets.size) p.set("targets", Array.from(state.filters.targets).join(","));
  if (state.filters.entities.size) p.set("entities", Array.from(state.filters.entities).join(","));
  if (state.filters.ttp) p.set("ttp", state.filters.ttp);
  if (state.filters.region) p.set("region", state.filters.region);
  if (state.filters.mgroup) p.set("mgroup", state.filters.mgroup);
  const qs = p.toString();
  return qs ? `/?${qs}` : "/";
}

// ---- Utility ----
function toggleSet(set, val) {
  if (set.has(val)) set.delete(val); else set.add(val);
}

// ---- Browser back button closes the slideover ----
window.addEventListener("popstate", () => {
  if ($("#incident-modal-overlay").classList.contains("open")) {
    hideSlideover();
    document.body.style.overflow = "";
  }
});

// ========================================================================
// ENTITY NETWORK GRAPH + TABLE
// ========================================================================

const ENT_TYPE_COLORS = {
  military: '#C7074D', government: '#0068B2', organization: '#3A8A6E',
  person: '#D4A843', infrastructure: '#5B9FCC', media: '#D4587A', malware: '#9B59B6',
};
const ENT_ROLE_STROKES = {
  perpetrator: '#C7074D', target: '#0068B2', attributed_group: '#D4587A',
  source: '#999', tool: '#9B59B6',
};
// Role priority for entity label coloring (chord chart).
// Highest priority wins when an entity carries multiple roles.
const ENT_ROLE_PRIORITY = ['perpetrator', 'target', 'attributed_group', 'tool', 'source'];
const ENT_ROLE_LABELS = {
  perpetrator: 'Perpetrator',
  target: 'Target',
  attributed_group: 'Attributed group',
  tool: 'Tool',
  source: 'Source / other',
};
function entityRoleColor(e) {
  const roles = e.roles || (e.role ? [e.role] : []);
  for (const r of ENT_ROLE_PRIORITY) {
    if (roles.includes(r)) return ENT_ROLE_STROKES[r];
  }
  return ENT_ROLE_STROKES.source;
}

let entitySimulation = null;
let entityRawData = { nodes: [], edges: [] };
const selectedEntities = new Set();  // clicked entity names for incident filtering
let entityClickRefresh = false;  // true when refresh was triggered by entity click

async function refreshEntityNetwork() {
  // Force-directed network still pulls from /api/entities/network because
  // it needs the {nodes, edges} shape. The chord + table read from the
  // /api/incidents response (lastData) so they don't require this fetch.
  const params = currentParams();
  try {
    const res = await fetch(`/api/entities/network?${params}`);
    entityRawData = await res.json();
    renderEntityFiltered();
  } catch(e) {
    console.error("EntityNetwork:", e);
    renderEntityFiltered();  // still render chord + table from lastData
  }
}

// Active entity view ('chord' | 'network'). Drives whether the
// min-incidents slider applies — chord view ignores it and shows the
// top-25 by frequency regardless.
let entityView = 'chord';

function _entityFilters() {
  const sliderVal = parseInt((document.getElementById('ent-min-slider') || {}).value) || 3;
  return {
    // Only the network view filters by min-incidents; the chord always
    // shows the top entities regardless so users don't have to fiddle
    // with the slider to see anything.
    minInc: entityView === 'network' ? sliderVal : 1,
    role:   (document.getElementById('ent-role-filter') || {}).value || 'all',
    type:   (document.getElementById('ent-type-filter') || {}).value || 'all',
    showSources: (document.getElementById('ent-show-sources') || {}).checked || false,
  };
}

function _passesEntityFilters(rec, f) {
  // rec can be a network node (incident_count, role, entity_type) or a
  // chord/table row (total, roles[], type). Normalize the access.
  const total = rec.incident_count != null ? rec.incident_count : rec.total;
  if (total < f.minInc) return false;
  const roles = rec.roles ? rec.roles : (rec.role ? [rec.role] : []);
  if (!f.showSources && roles.includes('source') && !roles.some(r => r !== 'source')) return false;
  if (f.role !== 'all' && !roles.includes(f.role)) return false;
  const t = rec.entity_type || rec.type;
  if (f.type !== 'all' && t !== f.type) return false;
  return true;
}

function renderEntityFiltered() {
  const f = _entityFilters();

  // --- Force-directed network (alternate view) ---
  const allNodes = (entityRawData && entityRawData.nodes) || [];
  let graphNodes = allNodes.filter(n => _passesEntityFilters(n, f));
  let nodeIds = new Set(graphNodes.map(n => n.id));
  let graphEdges = (entityRawData.edges || []).filter(e => nodeIds.has(e.source) && nodeIds.has(e.target));
  if (selectedEntities.size) {
    const neighbors = new Set(selectedEntities);
    graphEdges.forEach(e => {
      if (selectedEntities.has(e.source)) neighbors.add(e.target);
      if (selectedEntities.has(e.target)) neighbors.add(e.source);
    });
    graphNodes = graphNodes.filter(n => neighbors.has(n.id));
    nodeIds = new Set(graphNodes.map(n => n.id));
    graphEdges = graphEdges.filter(e => nodeIds.has(e.source) && nodeIds.has(e.target));
  }
  // --- Chord + richer table (default view) ---
  const tableData = (lastData && lastData.entity_table) || [];
  const chordPairs = (lastData && lastData.entity_chord) || [];
  const filteredEntities = tableData.filter(r => _passesEntityFilters(r, f));

  // Defer chart + table render to the next frame so the grid cell has its
  // computed height before the chord measures container.clientHeight.
  // Without this, on first load the chord can read clientHeight=0 and
  // self-size to a fallback while the wrap is correctly 620px, making
  // the two panes look misaligned.
  requestAnimationFrame(() => {
    renderEntityGraph({ nodes: graphNodes, edges: graphEdges });
    renderEntityChord(filteredEntities, chordPairs);
    renderEntityTable(filteredEntities);
    bindInfoTips();
  });
}

// Cap chord at this many entities so the ring stays readable. Anything
// beyond is still in the table; chord shows the heavy hitters.
const CHORD_TOP_N = 25;

function renderEntityChord(entities, allPairs) {
  const container = document.getElementById('entity-chord');
  if (!container) return;
  container.innerHTML = '';
  if (!entities.length) {
    container.innerHTML = '<div style="padding:40px;text-align:center;color:#999;font-size:13px;">No entities match the current filters.</div>';
    return;
  }

  // Pick the top-N entities by total. Anything beyond is summarized as a
  // single "Others" arc carrying the leftover ribbons collapsed into it.
  const top = entities.slice(0, CHORD_TOP_N);
  const topNorms = new Set(top.map(e => e.normalized_name));
  const topIdx = new Map(top.map((e, i) => [e.normalized_name, i]));

  // Build symmetric matrix
  const n = top.length;
  const matrix = Array.from({ length: n }, () => new Array(n).fill(0));
  let maxPair = 0;
  (allPairs || []).forEach(p => {
    const i = topIdx.get(p.a), j = topIdx.get(p.b);
    if (i == null || j == null) return;
    matrix[i][j] += p.count;
    matrix[j][i] += p.count;
    maxPair = Math.max(maxPair, p.count);
  });

  // Many entities have no co-occurrers in the top set — give them a tiny
  // self-weight so they still show up as a sliver of arc rather than vanish.
  for (let i = 0; i < n; i++) {
    const rowSum = matrix[i].reduce((a, b) => a + b, 0);
    if (rowSum === 0) matrix[i][i] = 1;
  }

  const width = container.clientWidth || 600;
  // Use the container's actual height so the chord fills the layout cell;
  // fall back to a square if clientHeight is 0 (rare, pre-layout edge case).
  const height = container.clientHeight || Math.max(420, Math.min(640, width));
  const outerR = Math.min(width, height) / 2 - 110;
  const innerR = outerR - 14;

  const svg = d3.select(container).append('svg')
    .attr('width', width).attr('height', height)
    .attr('viewBox', [-width / 2, -height / 2, width, height]);

  const chord = d3.chord().padAngle(0.012).sortSubgroups(d3.descending)(matrix);
  const arc = d3.arc().innerRadius(innerR).outerRadius(outerR);
  const ribbon = d3.ribbon().radius(innerR);

  const colorOf = e => ENT_TYPE_COLORS[e.type] || '#888';

  // Ribbons (drawn under arcs)
  const ribbonG = svg.append('g').attr('fill-opacity', 0.5);
  ribbonG.selectAll('path')
    .data(chord)
    .enter()
    .append('path')
    .attr('d', ribbon)
    .attr('fill', d => {
      // Color the ribbon by the larger end's type — the more central role
      const sIdx = d.source.value > d.target.value ? d.source.index : d.target.index;
      return colorOf(top[sIdx]);
    })
    .attr('stroke', d => {
      const sIdx = d.source.value > d.target.value ? d.source.index : d.target.index;
      return d3.color(colorOf(top[sIdx])).darker(0.5).formatHex();
    })
    .attr('stroke-width', 0.5)
    .style('cursor', 'pointer')
    .on('mouseenter', function(_, d) {
      d3.select(this).attr('fill-opacity', 0.85);
      const a = top[d.source.index], b = top[d.target.index];
      // Look up actual count (matrix may have self-padding)
      const c = matrix[d.source.index][d.target.index];
      showFloatingTip(this, `<strong>${a.name}</strong> ↔ <strong>${b.name}</strong><br><span style="color:#aab;">${c} co-incident${c === 1 ? '' : 's'}</span>`);
    })
    .on('mouseleave', function() {
      d3.select(this).attr('fill-opacity', 0.5);
      hideFloatingTip();
    })
    .on('click', (_, d) => {
      // Filter to both entities
      const a = top[d.source.index], b = top[d.target.index];
      selectedEntities.clear();
      selectedEntities.add(a.normalized_name);
      selectedEntities.add(b.normalized_name);
      state.filters.entities = new Set(selectedEntities);
      state.page = 1;
      entityClickRefresh = true;
      refresh();
    });

  // Arc groups
  const groupG = svg.append('g');
  const group = groupG.selectAll('g')
    .data(chord.groups)
    .enter()
    .append('g')
    .style('cursor', 'pointer');

  group.append('path')
    .attr('d', arc)
    .attr('fill', d => colorOf(top[d.index]))
    .attr('stroke', d => d3.color(colorOf(top[d.index])).darker(0.5).formatHex())
    .attr('stroke-width', 1)
    .on('mouseenter', function(_, d) {
      const e = top[d.index];
      showFloatingTip(this, `<strong>${e.name}</strong> <span style="color:#aab;">(${e.type || '—'})</span><br>${e.total} incident${e.total === 1 ? '' : 's'}`);
      // Dim non-connected ribbons
      ribbonG.selectAll('path').attr('fill-opacity', r =>
        (r.source.index === d.index || r.target.index === d.index) ? 0.85 : 0.08
      );
    })
    .on('mouseleave', function() {
      hideFloatingTip();
      ribbonG.selectAll('path').attr('fill-opacity', 0.5);
    })
    .on('click', (_, d) => {
      const e = top[d.index];
      if (selectedEntities.has(e.normalized_name)) selectedEntities.delete(e.normalized_name);
      else { selectedEntities.clear(); selectedEntities.add(e.normalized_name); }
      state.filters.entities = new Set(selectedEntities);
      state.page = 1;
      entityClickRefresh = true;
      refresh();
    });

  // Arc labels — colored by the entity's highest-priority role so a glance
  // at the ring tells you who's a perpetrator vs. a target vs. a tool.
  group.append('text')
    .each(d => { d.angle = (d.startAngle + d.endAngle) / 2; })
    .attr('dy', '.35em')
    .attr('transform', d =>
      `rotate(${(d.angle * 180 / Math.PI - 90)})` +
      `translate(${outerR + 8})` +
      (d.angle > Math.PI ? 'rotate(180)' : '')
    )
    .attr('text-anchor', d => d.angle > Math.PI ? 'end' : null)
    .style('font-size', '11px')
    .style('font-weight', '600')
    .style('font-family', "'Inter', sans-serif")
    .style('fill', d => entityRoleColor(top[d.index]))
    .text(d => {
      const e = top[d.index];
      const lbl = e.name.length > 22 ? e.name.slice(0, 21) + '…' : e.name;
      return `${lbl} (${e.total})`;
    });

  // Legend block — upper-left corner of the SVG. Two grouped sections so
  // the user knows the colors are encoding two different things:
  //   - Role (label) — drives the text color of each entity label
  //   - Type (bar)   — drives the fill color of each arc
  // Sections auto-omit any roles/types that don't appear in the rendered
  // top set so the legend stays compact.
  const rolesPresent = new Set();
  top.forEach(e => {
    const roles = e.roles || (e.role ? [e.role] : []);
    for (const r of ENT_ROLE_PRIORITY) {
      if (roles.includes(r)) { rolesPresent.add(r); break; }
    }
  });
  const roleItems = ENT_ROLE_PRIORITY
    .filter(r => rolesPresent.has(r))
    .map(r => ({ label: ENT_ROLE_LABELS[r], color: ENT_ROLE_STROKES[r] }));

  const typeOrder = ['military', 'government', 'organization', 'person',
                     'infrastructure', 'media', 'malware'];
  const typesPresent = new Set(top.map(e => e.type).filter(Boolean));
  const typeItems = typeOrder
    .filter(t => typesPresent.has(t))
    .map(t => ({
      label: t.charAt(0).toUpperCase() + t.slice(1),
      color: ENT_TYPE_COLORS[t] || '#888',
    }));

  const legend = svg.append('g').attr('class', 'chord-legend');
  // Inset from the upper-left corner of the viewBox.
  const padX = 14, padY = 14;
  legend.attr('transform', `translate(${-width / 2 + padX}, ${-height / 2 + padY})`);

  // Background plate so the legend reads clearly over the chord ribbons
  // when the chart is dense.
  const plate = legend.append('rect')
    .attr('x', -8).attr('y', -8)
    .attr('rx', 4)
    .attr('fill', 'rgba(255,255,255,0.92)')
    .attr('stroke', 'rgba(0,0,0,0.06)');

  let cursorY = 0;
  function _legendSection(title, items) {
    if (!items.length) return;
    const sect = legend.append('g').attr('transform', `translate(0, ${cursorY})`);
    sect.append('text')
      .attr('y', 0)
      .style('font-size', '9.5px')
      .style('font-family', "'Space Mono', monospace")
      .style('letter-spacing', '.08em')
      .style('text-transform', 'uppercase')
      .style('fill', '#8a929b')
      .style('font-weight', '700')
      .text(title);
    cursorY += 12;
    items.forEach(it => {
      const row = legend.append('g').attr('transform', `translate(0, ${cursorY})`);
      row.append('rect')
        .attr('x', 0).attr('y', -7).attr('width', 9).attr('height', 9).attr('rx', 2)
        .attr('fill', it.color);
      row.append('text')
        .attr('x', 9 + 7).attr('y', 1)
        .style('font-size', '10.5px')
        .style('font-family', "'Inter', sans-serif")
        .style('fill', it.color)
        .style('font-weight', '600')
        .text(it.label);
      cursorY += 14;
    });
    cursorY += 6;  // breathing room between sections
  }
  _legendSection('Role (label)', roleItems);
  _legendSection('Type (bar)', typeItems);

  // Size the background plate to whatever the sections came out to.
  let maxTextWidth = 0;
  legend.selectAll('text').each(function () {
    const w = this.getComputedTextLength?.() || 0;
    if (w > maxTextWidth) maxTextWidth = w;
  });
  const plateWidth = Math.max(maxTextWidth, 9 + 7 + 60) + 16;
  const plateHeight = cursorY + 2;
  plate.attr('width', plateWidth).attr('height', plateHeight);

  // Caption — what view this is + how many entities are in the chord.
  // Drop it to the bottom-right so it doesn't crowd the legend.
  svg.append('text')
    .attr('text-anchor', 'end')
    .attr('x', width / 2 - 12)
    .attr('y', height / 2 - 10)
    .style('font-size', '11px')
    .style('font-family', "'Space Mono', monospace")
    .style('fill', '#8a9aa3')
    .style('letter-spacing', '.04em')
    .text(`top ${top.length} of ${entities.length} entities`);
}

// Build a small inline sparkline of activity per year. Uses a fixed year
// span (min -> max across the data) so sparklines from different rows are
// visually aligned by horizontal position.
function _buildSparkline(activity, yearMin, yearMax) {
  // Internal coordinate space; SVG width is 100% so the sparkline scales
  // with whatever cell width the colgroup gives it.
  const w = 100, h = 22, pad = 1;
  if (!activity || !activity.length) return '<span style="color:#bbb;font-size:10px;">—</span>';
  const span = Math.max(1, yearMax - yearMin);
  const map = new Map(activity.map(d => [d.year, d.count]));
  const yMax = Math.max(1, ...activity.map(d => d.count));
  const points = [];
  for (let y = yearMin; y <= yearMax; y++) {
    const c = map.get(y) || 0;
    const x = pad + ((y - yearMin) / span) * (w - 2 * pad);
    const yy = (h - pad) - (c / yMax) * (h - 2 * pad);
    points.push(`${x.toFixed(1)},${yy.toFixed(1)}`);
  }
  const areaPath = `M${pad},${h - pad} L${points.join(' L')} L${w - pad},${h - pad} Z`;
  const linePath = `M${points.join(' L')}`;
  return `<svg class="ent-spark" width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="vertical-align:middle;display:block;">
    <path d="${areaPath}" fill="#5C6771" fill-opacity="0.18"/>
    <path d="${linePath}" fill="none" stroke="#37474F" stroke-width="1.2"/>
  </svg>`;
}

function renderEntityTable(entities) {
  const tbody = document.querySelector('#entity-tbl tbody');
  if (!tbody) return;
  if (!entities.length) {
    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:#999;padding:1rem;">No entities match the current filters.</td></tr>';
    return;
  }
  // Common year span across all visible entities so sparklines align
  let yMin = Infinity, yMax = -Infinity;
  entities.forEach(e => {
    (e.activity || []).forEach(a => {
      if (a.year < yMin) yMin = a.year;
      if (a.year > yMax) yMax = a.year;
    });
  });
  if (!isFinite(yMin)) { yMin = new Date().getFullYear(); yMax = yMin; }

  tbody.innerHTML = entities.map(n => {
    const sel = selectedEntities.has(n.normalized_name) ? 'ent-row--selected' : '';
    const roleBadges = (n.roles || [])
      .map(r => `<span class="ent-role ent-role--${r}">${r.replace('_', ' ')}</span>`)
      .join(' ');
    const typeBadge = n.type
      ? `<span class="ent-type">${n.type}</span>`
      : '';
    const co = (n.top_co || []).map(c =>
      `<span class="ent-co-pill" title="${c.type || ''}">${c.name} <strong>${c.count}</strong></span>`
    ).join('');
    return `<tr class="ent-row ${sel}" style="cursor:pointer;" data-eid="${n.normalized_name}">
      <td style="min-width:180px;"><strong>${n.name}</strong><br>${typeBadge} ${roleBadges}</td>
      <td>${n.total}</td>
      <td><div class="ent-co-list">${co || '<span style="color:#bbb;font-size:11px;">—</span>'}</div></td>
      <td>${_buildSparkline(n.activity, yMin, yMax)}</td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('.ent-row').forEach(row => {
    row.addEventListener('click', (e) => {
      const eid = row.dataset.eid;
      if (e.ctrlKey || e.metaKey) {
        if (selectedEntities.has(eid)) selectedEntities.delete(eid);
        else selectedEntities.add(eid);
      } else {
        if (selectedEntities.size === 1 && selectedEntities.has(eid)) {
          selectedEntities.clear();
        } else {
          selectedEntities.clear();
          selectedEntities.add(eid);
        }
      }
      state.filters.entities = new Set(selectedEntities);
      state.page = 1;
      entityClickRefresh = true;
      refresh();
    });
  });
}

// ---- Body-level floating tooltip (escapes any stacking context) ----
let _floatingTipEl;
function _ensureFloatingTip() {
  if (_floatingTipEl) return _floatingTipEl;
  _floatingTipEl = document.createElement('div');
  _floatingTipEl.className = 'floating-tip';
  _floatingTipEl.style.cssText =
    'position:fixed;display:none;background:#2c3e50;color:#fff;font-family:"Inter",sans-serif;' +
    'font-size:12px;line-height:1.4;padding:8px 12px;border-radius:4px;max-width:320px;z-index:999999;' +
    'pointer-events:none;box-shadow:0 4px 12px rgba(0,0,0,0.18);text-align:left;letter-spacing:0;';
  document.body.appendChild(_floatingTipEl);
  return _floatingTipEl;
}
function showFloatingTip(refEl, html) {
  const tip = _ensureFloatingTip();
  tip.innerHTML = html;
  tip.style.display = 'block';
  const r = refEl.getBoundingClientRect();
  const tr = tip.getBoundingClientRect();
  let left = r.left + r.width / 2 - tr.width / 2;
  left = Math.max(8, Math.min(window.innerWidth - tr.width - 8, left));
  let top = r.top - tr.height - 10;
  if (top < 8) top = r.bottom + 10;
  top = Math.max(8, Math.min(window.innerHeight - tr.height - 8, top));
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}
// Cursor-anchored variant. Used by per-pixel hovers (volume chart) where
// there is no discrete DOM element to position relative to. clientX/clientY
// are viewport coordinates from a MouseEvent; we clamp to the viewport so
// the tip never spills past the edge of the screen.
function showFloatingTipAt(clientX, clientY, html) {
  const tip = _ensureFloatingTip();
  tip.innerHTML = html;
  tip.style.display = 'block';
  const tr = tip.getBoundingClientRect();
  let left = clientX + 14;
  if (left + tr.width + 8 > window.innerWidth) left = clientX - tr.width - 14;
  left = Math.max(8, Math.min(window.innerWidth - tr.width - 8, left));
  let top = clientY + 14;
  if (top + tr.height + 8 > window.innerHeight) top = clientY - tr.height - 14;
  top = Math.max(8, Math.min(window.innerHeight - tr.height - 8, top));
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}
function hideFloatingTip() {
  if (_floatingTipEl) _floatingTipEl.style.display = 'none';
}
function bindInfoTips() {
  document.querySelectorAll('.info-tip[data-tip]').forEach(el => {
    if (el._tipBound) return;
    el._tipBound = true;
    // Read the text on each show: some tips change (e.g. the matrix/entities tabs).
    el.addEventListener('mouseenter', () => showFloatingTip(el, el.getAttribute('data-tip')));
    el.addEventListener('mouseleave', hideFloatingTip);
    el.addEventListener('focus', () => showFloatingTip(el, el.getAttribute('data-tip')));
    el.addEventListener('blur', hideFloatingTip);
  });
}

function renderEntityGraph(data) {
  const container = document.getElementById('entity-graph');
  if (!container) return;
  container.innerHTML = '';
  const { nodes, edges } = data;
  if (!nodes || !nodes.length) {
    container.innerHTML = '<div style="padding:40px;text-align:center;color:#999;font-size:13px;">No entities yet. Run entity extraction to populate.</div>';
    return;
  }

  const width = container.clientWidth || 500;
  const height = container.clientHeight || 400;
  const svg = d3.select(container).append('svg').attr('viewBox', [0, 0, width, height]);
  const g = svg.append('g');
  svg.call(d3.zoom().scaleExtent([0.3, 5]).on('zoom', (e) => g.attr('transform', e.transform)));

  const maxCount = d3.max(nodes, d => d.incident_count) || 1;
  const rScale = d3.scaleSqrt().domain([1, maxCount]).range([4, 24]);

  const simNodes = nodes.map(d => ({...d}));
  const simEdges = (edges || []).map(d => ({source: d.source, target: d.target, weight: d.weight}));

  if (entitySimulation) entitySimulation.stop();
  entitySimulation = d3.forceSimulation(simNodes)
    .force('link', d3.forceLink(simEdges).id(d => d.id).distance(120).strength(d => Math.min(d.weight * 0.15, 0.5)))
    .force('charge', d3.forceManyBody().strength(-200))
    .force('center', d3.forceCenter(width / 2, height / 2))
    .force('collision', d3.forceCollide().radius(d => rScale(d.incident_count) + 12));

  const link = g.append('g').selectAll('line').data(simEdges).join('line')
    .attr('stroke', 'rgba(0,0,0,.06)').attr('stroke-width', d => Math.min(d.weight * 0.7, 3));

  const nodeG = g.append('g').selectAll('g').data(simNodes).join('g')
    .style('cursor', 'pointer')
    .call(d3.drag()
      .on('start', (e, d) => { if (!e.active) entitySimulation.alphaTarget(0.3).restart(); d.fx = d.x; d.fy = d.y; })
      .on('drag', (e, d) => { d.fx = e.x; d.fy = e.y; })
      .on('end', (e, d) => { if (!e.active) entitySimulation.alphaTarget(0); d.fx = null; d.fy = null; })
    );

  nodeG.append('circle')
    .attr('r', d => rScale(d.incident_count))
    .attr('fill', d => ENT_TYPE_COLORS[d.entity_type] || '#888')
    .attr('fill-opacity', d => selectedEntities.has(d.id) ? 1.0 : 0.8)
    .attr('stroke', d => selectedEntities.has(d.id) ? '#333' : (ENT_ROLE_STROKES[d.role] || '#ccc'))
    .attr('stroke-width', d => selectedEntities.has(d.id) ? 3 : Math.max(1.5, rScale(d.incident_count) * 0.2))
    .attr('stroke-opacity', 0.7);

  nodeG.append('text').attr('class', 'node-label')
    .attr('dy', d => rScale(d.incident_count) + 11)
    .attr('text-anchor', 'middle')
    .style('font-weight', d => selectedEntities.has(d.id) ? '700' : null)
    .text(d => d.incident_count >= 2 ? d.name : '');

  // Click: filter incidents by entity (ctrl/cmd+click for multi-select)
  nodeG.on('click', function(e, d) {
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) {
      if (selectedEntities.has(d.id)) selectedEntities.delete(d.id);
      else selectedEntities.add(d.id);
    } else {
      if (selectedEntities.size === 1 && selectedEntities.has(d.id)) {
        selectedEntities.clear();
      } else {
        selectedEntities.clear();
        selectedEntities.add(d.id);
      }
    }
    state.filters.entities = new Set(selectedEntities);
    state.page = 1;
    entityClickRefresh = true;
    refresh();
  });

  // Click on SVG background to clear entity selection
  svg.on('click', function() {
    if (selectedEntities.size) {
      selectedEntities.clear();
      state.filters.entities.clear();
      state.page = 1;
      entityClickRefresh = true;
      refresh();
    }
  });

  nodeG.on('mouseenter', function(e, d) {
    d3.select(this).select('text').text(d.name).style('fill', 'var(--text-strong)').style('font-weight', '600');
    d3.select(this).select('circle').attr('stroke', '#333').attr('stroke-width', 2.5);
    const connected = new Set();
    simEdges.forEach(l => {
      const sid = typeof l.source === 'object' ? l.source.id : l.source;
      const tid = typeof l.target === 'object' ? l.target.id : l.target;
      if (sid === d.id) connected.add(tid);
      if (tid === d.id) connected.add(sid);
    });
    link.attr('stroke', l => {
      const sid = typeof l.source === 'object' ? l.source.id : l.source;
      const tid = typeof l.target === 'object' ? l.target.id : l.target;
      return (sid === d.id || tid === d.id) ? 'rgba(0,0,0,.25)' : 'rgba(0,0,0,.03)';
    });
    nodeG.select('circle').attr('fill-opacity', n => (n.id === d.id || connected.has(n.id)) ? 0.9 : 0.15);
  }).on('mouseleave', function() {
    nodeG.select('text').each(function(d) {
      d3.select(this).text(d.incident_count >= 2 ? d.name : '').style('fill', null)
        .style('font-weight', selectedEntities.has(d.id) ? '700' : null);
    });
    nodeG.select('circle')
      .attr('stroke', d => selectedEntities.has(d.id) ? '#333' : (ENT_ROLE_STROKES[d.role] || '#ccc'))
      .attr('stroke-width', d => selectedEntities.has(d.id) ? 3 : Math.max(1.5, rScale(d.incident_count) * 0.2))
      .attr('fill-opacity', d => selectedEntities.has(d.id) ? 1.0 : 0.8);
    link.attr('stroke', 'rgba(0,0,0,.06)');
  });

  nodeG.append('title').text(d => `${d.name}\n${d.entity_type} (${d.role})\n${d.incident_count} incident(s)\nClick to filter incidents`);

  entitySimulation.on('tick', () => {
    link.attr('x1', d => d.source.x).attr('y1', d => d.source.y)
        .attr('x2', d => d.target.x).attr('y2', d => d.target.y);
    nodeG.attr('transform', d => `translate(${d.x},${d.y})`);
  });
}

// ---- Entity controls ----
document.addEventListener("DOMContentLoaded", () => {
  const slider = document.getElementById("ent-min-slider");
  const valLabel = document.getElementById("ent-min-val");
  const roleSelect = document.getElementById("ent-role-filter");
  const typeSelect = document.getElementById("ent-type-filter");
  const srcCheck = document.getElementById("ent-show-sources");

  // View toggle: Chord / Network. Chord is the default; network is the
  // alternate. Min-incidents slider is shown only for the network view.
  function applyEntityView(view) {
    entityView = view;
    document.querySelectorAll('.ent-view-btn').forEach(b => {
      const active = b.dataset.view === view;
      b.classList.toggle('ent-view-btn--active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const chord = document.getElementById('entity-chord');
    const graph = document.getElementById('entity-graph');
    if (chord) chord.style.display = view === 'chord' ? '' : 'none';
    if (graph) graph.style.display = view === 'network' ? '' : 'none';
    const minGroup = document.querySelector('.ent-min-group');
    if (minGroup) minGroup.style.display = view === 'network' ? '' : 'none';
    renderEntityFiltered();
  }
  document.querySelectorAll('.ent-view-btn').forEach(btn => {
    btn.addEventListener('click', () => applyEntityView(btn.dataset.view));
  });
  // Initial slider visibility (chord is default → hidden)
  const initMinGroup = document.querySelector('.ent-min-group');
  if (initMinGroup) initMinGroup.style.display = 'none';

  if (slider) slider.addEventListener("input", () => { valLabel.textContent = slider.value; renderEntityFiltered(); });
  if (roleSelect) roleSelect.addEventListener("change", () => renderEntityFiltered());
  if (typeSelect) typeSelect.addEventListener("change", () => renderEntityFiltered());
  if (srcCheck) srcCheck.addEventListener("change", () => renderEntityFiltered());
});

// ---- Boot ----
document.addEventListener("DOMContentLoaded", init);

// ---- Search explainer -------------------------------------------------------
// Mirrors app.py _parse_search_query (websearch_to_tsquery semantics): bare
// words AND'd, OR splits alternatives, "quotes" = phrase, -word excludes.
function parseSearchForDisplay(q) {
  const tokens = [];
  const re = /(-?)"([^"]*)"?|(\S+)/g;
  let m;
  while ((m = re.exec(q)) !== null) {
    if (m[3] !== undefined) {
      const raw = m[3];
      if (raw.toUpperCase() === "OR") { tokens.push({ or: true }); continue; }
      const neg = raw.startsWith("-") && raw.length > 1;
      tokens.push({ text: neg ? raw.slice(1) : raw, neg, phrase: false });
    } else if (m[2]) {
      tokens.push({ text: m[2], neg: m[1] === "-", phrase: true });
    }
  }
  const groups = [[]];
  tokens.forEach((t) => (t.or ? groups.push([]) : groups[groups.length - 1].push(t)));
  return groups.filter((g) => g.length);
}

function explainSearch() {
  const box = document.getElementById("search-explain");
  const input = document.getElementById("search");
  if (!box || !input) return;
  const q = input.value.trim();
  const groups = q ? parseSearchForDisplay(q) : [];
  if (!groups.length) { box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;

  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const term = (t) => `<span class="search-term${t.neg ? " is-excluded" : ""}">${t.phrase ? "&ldquo;" + esc(t.text) + "&rdquo;" : esc(t.text)}</span>`;
  const describe = (g) => {
    const inc = g.filter((t) => !t.neg), exc = g.filter((t) => t.neg);
    let s = inc.length ? inc.map(term).join(inc.length > 1 ? " and " : "") : "anything";
    if (exc.length) s += " but not " + exc.map(term).join(" or ");
    return s;
  };
  let html = "Showing incidents mentioning " + groups.map(describe).join(' <span class="search-or">or</span> ') + ".";

  // Several bare words with no OR: the common surprise. Offer the OR version.
  const only = groups.length === 1 ? groups[0] : null;
  const bare = only ? only.filter((t) => !t.neg && !t.phrase) : [];
  if (only && bare.length > 1 && bare.length === only.length) {
    const anyQ = bare.map((t) => t.text).join(" OR ");
    html += ` <button type="button" class="search-fix" data-q="${esc(anyQ)}">Match any word instead</button>`;
  }
  box.innerHTML = html;
}
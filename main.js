const MAP_GEOJSON_URL = "https://raw.githubusercontent.com/holtzy/D3-graph-gallery/master/DATA/world.geojson";

const visContainer = d3.select("#vis-container");
const scrolly = d3.select("#scrolly");
const steps = d3.selectAll(".step");
const searchInput = d3.select("#search-country");
const searchSuggestions = d3.select("#search-suggestions");

const width = () => window.innerWidth;
const height = () => window.innerHeight;

const svg = visContainer
  .append("svg")
  .attr("width", width())
  .attr("height", height())
  .attr("viewBox", `0 0 ${width()} ${height()}`)
  .attr("preserveAspectRatio", "xMidYMid meet");

const mapLayer = svg.append("g").attr("class", "map-layer");
const statusLayer = svg.append("g").attr("class", "status-layer");
const chartContainer = visContainer.append("div").attr("class", "top10-chart-panel");
const chartSvg = chartContainer.append("svg");
const chartLayer = chartSvg.append("g");
const thresholdPanel = visContainer.append("div").attr("class", "threshold-panel");

chartContainer.style("opacity", 0).style("pointer-events", "none");
thresholdPanel.style("opacity", 0).style("pointer-events", "none");

const tooltip = d3
  .select("body")
  .append("div")
  .attr("class", "map-tooltip")
  .style("position", "fixed")
  .style("z-index", "1000")
  .style("pointer-events", "none")
  .style("padding", "8px 10px")
  .style("font-size", "13px")
  .style("line-height", "1.4")
  .style("color", "#eef4ff")
  .style("background", "rgba(8, 13, 24, 0.92)")
  .style("border", "1px solid rgba(173, 196, 230, 0.45)")
  .style("border-radius", "8px")
  .style("opacity", 0);

let geoData = null;
let emissionByIso3 = new Map();
let allCountries = [];
let colorScale = null;
let mapPaths = null;
let currentStepIndex = 0;
let scroller = null;
let activeFeatureKey = null;
let activeIso3 = null;
let hoveredFeature = null;
let searchFeature = null;

let brushRange = null;
let histXScale = null;

let allRawRecords = [];
let emissionByIso3AllYears = new Map();
let currentYear = 2023;
let availableYears = [];
let globalMinVal = 0;
let globalMaxVal = 100;
let isPlaying = false;
let playTimer = null;

let histBrush = null;
let histBrushLayer = null;
let emissionThreshold = 10;
let thresholdInput = null;
let thresholdValueLabel = null;
let thresholdStats = null;

const chartMargin = { top: 30, right: 24, bottom: 42, left: 44 };

function chartSize() {
  const panelWidth = Math.max(420, Math.min(720, Math.floor(width() * 0.6)));
  return {
    panelWidth,
    panelHeight: 220,
    innerWidth: panelWidth - chartMargin.left - chartMargin.right,
    innerHeight: 220 - chartMargin.top - chartMargin.bottom
  };
}

function renderStatus(message, isError = false) {
  statusLayer.selectAll("*").remove();

  statusLayer
    .append("text")
    .attr("x", width() / 2)
    .attr("y", height() / 2)
    .attr("text-anchor", "middle")
    .attr("fill", isError ? "#ff8b8b" : "#9fb0c8")
    .attr("font-size", 16)
    .text(message);
}

function getIso3FromFeature(feature) {
  const p = feature.properties || {};
  const iso = p.iso_a3 || p.ISO_A3 || p.adm0_a3 || p.ADM0_A3 || p.id || feature.id;
  if (iso === undefined || iso === null) return null;
  return String(iso).toUpperCase();
}

function getCountryName(feature) {
  const p = feature.properties || {};
  return p.name || p.ADMIN || p.NAME || "Unknown";
}

function getFeatureKey(feature) {
  return getIso3FromFeature(feature) || getCountryName(feature);
}

function buildEmissionMaps(rows) {
  const validRows = rows
    .map((d) => ({
      iso3: String(d.REF_AREA || "").toUpperCase(),
      country: d["Reference area"],
      value: +d.OBS_VALUE,
      year: +d.TIME_PERIOD
    }))
    .filter((d) => d.iso3.length === 3 && Number.isFinite(d.value) && Number.isFinite(d.year));

  allRawRecords = validRows;

  const byIso3AllYears = new Map();
  validRows.forEach((d) => {
    if (!byIso3AllYears.has(d.iso3)) {
      byIso3AllYears.set(d.iso3, new Map());
    }
    const yearMap = byIso3AllYears.get(d.iso3);
    const existing = yearMap.get(d.year);
    if (!existing || d.year >= existing.year) {
      yearMap.set(d.year, {
        iso3: d.iso3,
        country: d.country,
        value: d.value,
        year: d.year
      });
    }
  });

  emissionByIso3AllYears = byIso3AllYears;

  const yearSet = new Set(validRows.map((d) => d.year));
  availableYears = [...yearSet].sort((a, b) => a - b);

  return { byIso3AllYears, allRawRecords, availableYears };
}

function getEmissionMapForYear(year) {
  const map = new Map();
  for (const [iso3, yearMap] of emissionByIso3AllYears) {
    const years = [...yearMap.keys()].sort((a, b) => a - b);
    let bestYear = years[0];
    for (const y of years) {
      if (y <= year) bestYear = y;
      else break;
    }
    if (yearMap.has(bestYear)) {
      map.set(iso3, yearMap.get(bestYear));
    }
  }
  return map;
}

function setYear(year) {
  currentYear = year;
  emissionByIso3 = getEmissionMapForYear(year);
  allCountries = Array.from(emissionByIso3.values());

  colorScale = d3
    .scaleSequential()
    .domain([globalMinVal, globalMaxVal])
    .interpolator(d3.interpolateRgbBasis(["#86ecff", "#4bb6d8", "#f1a208", "#f45d48", "#b10f2e"]));

  renderMap();
  renderHistogram();
  setupThresholdExplorer();
  updateTimelineDisplay();
}

function togglePlay() {
  isPlaying = !isPlaying;
  const playBtn = d3.select("#play-btn");
  playBtn.classed("is-playing", isPlaying).text(isPlaying ? "⏸" : "▶");
  if (isPlaying) {
    playLoop();
  } else {
    clearTimeout(playTimer);
  }
}

function playLoop() {
  if (!isPlaying) return;
  const yearIndex = availableYears.indexOf(currentYear);
  const nextIndex = (yearIndex + 1) % availableYears.length;
  const nextYear = availableYears[nextIndex];
  setYear(nextYear);
  d3.select("#year-slider").property("value", nextYear);
  playTimer = setTimeout(playLoop, 900);
}

function setupTimeline() {
  if (!availableYears.length) return;

  const slider = d3.select("#year-slider");
  slider
    .attr("min", availableYears[0])
    .attr("max", availableYears[availableYears.length - 1])
    .attr("step", 1)
    .property("value", currentYear);

  slider.on("input", () => {
    const year = +slider.property("value");
    if (year !== currentYear) {
      clearTimeout(playTimer);
      isPlaying = false;
      d3.select("#play-btn").classed("is-playing", false).text("▶");
      setYear(year);
    }
  });

  d3.select("#play-btn").on("click", togglePlay);

  updateTimelineDisplay();
}

function updateTimelineDisplay() {
  d3.select(".year-label").text(currentYear);
  d3.select(".year-count").text(`${allCountries.length} 个国家`);
}

function showTooltip(event, countryName, valueText) {
  tooltip
    .style("opacity", 1)
    .style("left", `${event.clientX + 14}px`)
    .style("top", `${event.clientY + 14}px`)
    .html(`<strong>Reference area:</strong> ${countryName}<br/><strong>OBS_VALUE:</strong> ${valueText}`);
}

function hideTooltip() {
  tooltip.style("opacity", 0);
}

function normalizeText(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function getMatchedCountryRecord(query) {
  const q = normalizeText(query);
  if (!q) return null;

  const exact = allCountries.find((d) => normalizeText(d.country) === q);
  if (exact) return exact;

  const startsWith = allCountries.find((d) => normalizeText(d.country).startsWith(q));
  if (startsWith) return startsWith;

  return allCountries.find((d) => normalizeText(d.country).includes(q)) || null;
}

function getCountrySuggestions(query, maxCount = 5) {
  const q = normalizeText(query);
  if (!q) return [];

  const ranked = allCountries
    .map((d) => {
      const name = normalizeText(d.country);
      if (name === q) return { score: 0, rec: d };
      if (name.startsWith(q)) return { score: 1, rec: d };
      if (name.includes(q)) return { score: 2, rec: d };
      return null;
    })
    .filter(Boolean)
    .sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      return a.rec.country.localeCompare(b.rec.country);
    })
    .slice(0, maxCount)
    .map((d) => d.rec);

  return ranked;
}

function getFeatureByIso3(iso3) {
  if (!geoData || !iso3) return null;
  return geoData.features.find((f) => getIso3FromFeature(f) === iso3) || null;
}

function showTooltipNearSearch(countryName, valueText) {
  const node = searchInput.node();
  if (!node) return;
  const rect = node.getBoundingClientRect();
  tooltip
    .style("opacity", 1)
    .style("left", `${Math.max(12, rect.left)}px`)
    .style("top", `${rect.bottom + 10}px`)
    .html(`<strong>Reference area:</strong> ${countryName}<br/><strong>OBS_VALUE:</strong> ${valueText}`);
}

function isWithinBrush(rec) {
  if (!brushRange) return true;
  if (!rec) return false;
  return rec.value >= brushRange[0] && rec.value <= brushRange[1];
}

function getStepFill(rec) {
  if (!rec) return currentStepIndex === 1 || currentStepIndex === 2 ? "#141c2a" : "#1b2636";
  if (currentStepIndex === 1 && rec.value < emissionThreshold) return "#2a323f";
  if (currentStepIndex === 2 && rec.value < 10) return "#2a323f";
  return colorScale(rec.value);
}

function getStepBaseOpacity(rec) {
  if (!rec) return currentStepIndex === 1 || currentStepIndex === 2 ? 0.55 : 1;
  if (currentStepIndex === 1 && rec.value < emissionThreshold) return 0.18;
  if (currentStepIndex === 2 && rec.value < 10) return 0.23;
  return 1;
}

function getMapOpacity(feature) {
  const iso3 = getIso3FromFeature(feature);
  const rec = iso3 ? emissionByIso3.get(iso3) : null;
  const key = getFeatureKey(feature);
  let opacity = getStepBaseOpacity(rec);

  if (!isWithinBrush(rec)) {
    opacity = 0.1;
  }

  if (activeFeatureKey) {
    if (key === activeFeatureKey) return 1;
    return Math.max(0.08, opacity * 0.55);
  }

  return opacity;
}

function updateMapStroke() {
  if (!mapPaths) return;
  mapPaths
    .attr("stroke", (d) => (getFeatureKey(d) === activeFeatureKey ? "#ffffff" : "#243447"))
    .attr("stroke-width", (d) => (getFeatureKey(d) === activeFeatureKey ? 1.6 : 0.7));
}

function syncActiveFeatureFromStates() {
  const feature = hoveredFeature || searchFeature;
  activeFeatureKey = feature ? getFeatureKey(feature) : null;
  activeIso3 = feature ? getIso3FromFeature(feature) : null;
}

function applyMapStyle(useTransition = false) {
  if (!mapPaths) return;

  const selection = useTransition
    ? mapPaths.interrupt().transition().duration(700).ease(d3.easeCubicInOut)
    : mapPaths;

  selection
    .attr("fill", (d) => {
      const iso3 = getIso3FromFeature(d);
      const rec = iso3 ? emissionByIso3.get(iso3) : null;
      return getStepFill(rec);
    })
    .attr("opacity", (d) => getMapOpacity(d));

  if (!useTransition) updateMapStroke();
}

function setHoveredFeature(feature) {
  hoveredFeature = feature || null;
  syncActiveFeatureFromStates();
  if (mapPaths) {
    mapPaths.attr("opacity", (d) => getMapOpacity(d));
  }
  updateMapStroke();
}

function setSearchFeature(feature) {
  searchFeature = feature || null;
  syncActiveFeatureFromStates();
  if (mapPaths) {
    mapPaths.attr("opacity", (d) => getMapOpacity(d));
  }
  updateMapStroke();
}

function setChartVisibility(show) {
  chartContainer.style("pointer-events", show ? "auto" : "none");
  chartContainer
    .interrupt()
    .transition()
    .duration(650)
    .ease(d3.easeCubicOut)
    .style("opacity", show ? 1 : 0);
}

function setThresholdPanelVisibility(show) {
  thresholdPanel.style("pointer-events", show ? "auto" : "none");
  thresholdPanel
    .interrupt()
    .transition()
    .duration(520)
    .ease(d3.easeCubicOut)
    .style("opacity", show ? 1 : 0);
}

function clearBrushSelection() {
  brushRange = null;
  if (histBrushLayer && histBrush) {
    histBrushLayer.call(histBrush.move, null);
  }
}

function handleBrushEvent(event) {
  if (!event.selection) {
    brushRange = null;
  } else {
    const [x0, x1] = event.selection.map(histXScale.invert);
    brushRange = [Math.min(x0, x1), Math.max(x0, x1)];
  }
  applyMapStyle(true);
}

function applyStepScene(stepIndex) {
  if (!mapPaths) return;

  currentStepIndex = stepIndex;
  setHoveredFeature(null);
  setSearchFeature(null);
  if (!searchInput.empty()) searchInput.property("value", "");
  if (!searchSuggestions.empty()) {
    searchSuggestions.classed("visible", false);
    searchSuggestions.selectAll("*").remove();
  }
  hideTooltip();

  setThresholdPanelVisibility(stepIndex === 1);

  if (stepIndex < 3) {
    clearBrushSelection();
    setChartVisibility(false);
  } else {
    setChartVisibility(true);
  }

  applyMapStyle(true);
}

function renderMap() {
  if (!geoData || !colorScale) return;

  svg
    .attr("width", width())
    .attr("height", height())
    .attr("viewBox", `0 0 ${width()} ${height()}`);

  const projection = d3.geoNaturalEarth1().fitSize([width(), height()], geoData);
  const path = d3.geoPath(projection);
  statusLayer.selectAll("*").remove();

  mapPaths = mapLayer
    .selectAll("path.country")
    .data(geoData.features, (d) => getIso3FromFeature(d) || getCountryName(d))
    .join("path")
    .attr("class", "country")
    .attr("d", path)
    .attr("stroke", "#243447")
    .attr("stroke-width", 0.7)
    .on("mouseenter", function (event, d) {
      const iso3 = getIso3FromFeature(d);
      const rec = iso3 ? emissionByIso3.get(iso3) : null;
      const countryName = rec?.country || getCountryName(d);
      const valueText = rec ? rec.value.toFixed(2) : "No data";

      d3.select(this).raise();
      setHoveredFeature(d);
      showTooltip(event, countryName, valueText);
    })
    .on("mousemove", (event, d) => {
      const iso3 = getIso3FromFeature(d);
      const rec = iso3 ? emissionByIso3.get(iso3) : null;
      const countryName = rec?.country || getCountryName(d);
      const valueText = rec ? rec.value.toFixed(2) : "No data";
      showTooltip(event, countryName, valueText);
    })
    .on("mouseleave", () => {
      setHoveredFeature(null);
      if (!searchFeature) hideTooltip();
    });

  applyMapStyle(false);
}

function renderHistogram() {
  if (!allCountries.length || !colorScale) return;

  const { panelWidth, panelHeight, innerWidth, innerHeight } = chartSize();
  chartSvg
    .attr("width", panelWidth)
    .attr("height", panelHeight)
    .attr("viewBox", `0 0 ${panelWidth} ${panelHeight}`);

  chartLayer.attr("transform", `translate(${chartMargin.left},${chartMargin.top})`);
  chartLayer.selectAll("*").remove();

  const values = allCountries.map((d) => d.value);
  const minVal = d3.min(values);
  const maxVal = d3.max(values);

  histXScale = d3.scaleLinear().domain([minVal, maxVal]).nice().range([0, innerWidth]);
  const bins = d3
    .bin()
    .domain(histXScale.domain())
    .thresholds(22)(values);

  const yScale = d3
    .scaleLinear()
    .domain([0, d3.max(bins, (d) => d.length)])
    .nice()
    .range([innerHeight, 0]);

  chartLayer
    .append("text")
    .attr("x", 0)
    .attr("y", -10)
    .attr("fill", "#d8e6ff")
    .attr("font-size", 12)
    .attr("font-weight", 500)
    .text("Emission Distribution Brush Filter");

  chartLayer
    .append("g")
    .attr("transform", `translate(0,${innerHeight})`)
    .call(d3.axisBottom(histXScale).ticks(7).tickSizeOuter(0))
    .call((g) => g.selectAll("text").attr("fill", "#8ea4c4").attr("font-size", 10))
    .call((g) => g.selectAll("line,path").attr("stroke", "#33465f"));

  chartLayer
    .append("g")
    .call(d3.axisLeft(yScale).ticks(4).tickSizeOuter(0))
    .call((g) => g.selectAll("text").attr("fill", "#8ea4c4").attr("font-size", 10))
    .call((g) => g.selectAll("line,path").attr("stroke", "#33465f"));

  chartLayer
    .append("text")
    .attr("x", innerWidth / 2)
    .attr("y", innerHeight + 32)
    .attr("text-anchor", "middle")
    .attr("fill", "#9db0cd")
    .attr("font-size", 10)
    .text("OBS_VALUE (per-capita emissions)");

  chartLayer
    .append("text")
    .attr("x", -innerHeight / 2)
    .attr("y", -31)
    .attr("text-anchor", "middle")
    .attr("transform", "rotate(-90)")
    .attr("fill", "#9db0cd")
    .attr("font-size", 10)
    .text("Country count");

  chartLayer
    .selectAll("rect.hist-bin")
    .data(bins)
    .join("rect")
    .attr("class", "hist-bin")
    .attr("x", (d) => histXScale(d.x0) + 1)
    .attr("y", (d) => yScale(d.length))
    .attr("width", (d) => Math.max(1, histXScale(d.x1) - histXScale(d.x0) - 2))
    .attr("height", (d) => innerHeight - yScale(d.length))
    .attr("fill", (d) => {
      const center = (d.x0 + d.x1) / 2;
      return colorScale(center);
    })
    .attr("opacity", 0.86);

  histBrush = d3
    .brushX()
    .extent([[0, 0], [innerWidth, innerHeight]])
    .on("brush end", handleBrushEvent);

  histBrushLayer = chartLayer.append("g").attr("class", "hist-brush").call(histBrush);

  if (brushRange) {
    histBrushLayer.call(histBrush.move, brushRange.map(histXScale));
  }
}

function updateThresholdStats() {
  if (!thresholdValueLabel || !thresholdStats) return;

  const selected = allCountries.filter((d) => d.value >= emissionThreshold);
  const share = allCountries.length ? selected.length / allCountries.length : 0;
  const avg = selected.length ? d3.mean(selected, (d) => d.value) : 0;

  thresholdValueLabel.text(`${emissionThreshold.toFixed(1)}`);

  thresholdStats
    .selectAll(".threshold-stat")
    .data([
      { label: "国家数", value: selected.length },
      { label: "占比", value: `${d3.format(".0%")(share)}` },
      { label: "均值", value: avg ? avg.toFixed(1) : "0.0" }
    ])
    .join("div")
    .attr("class", "threshold-stat")
    .html((d) => `<strong>${d.value}</strong>${d.label}`);
}

function setupThresholdExplorer() {
  if (!allCountries.length) return;

  const maxValue = Math.ceil(d3.max(allCountries, (d) => d.value));

  thresholdPanel.html(`
    <p class="threshold-title">Interactive threshold</p>
    <div class="threshold-row">
      <input id="emission-threshold" type="range" min="0" max="${maxValue}" step="0.1" value="${emissionThreshold}" />
      <span class="threshold-value"></span>
    </div>
    <div class="threshold-stats"></div>
  `);

  thresholdInput = thresholdPanel.select("#emission-threshold");
  thresholdValueLabel = thresholdPanel.select(".threshold-value");
  thresholdStats = thresholdPanel.select(".threshold-stats");

  thresholdInput.on("input", (event) => {
    emissionThreshold = +event.target.value;
    updateThresholdStats();
    if (currentStepIndex === 1) {
      applyMapStyle(true);
    }
  });

  updateThresholdStats();
}

function setupScroller() {
  const totalSteps = steps.size();

  function applyScrollState(stepIndex) {
    const safeIndex = Math.max(0, Math.min(stepIndex, totalSteps - 1));
    const isExploreMode = safeIndex >= 4;

    steps.classed("is-active", (_, i) => i === safeIndex);
    scrolly.classed("explore-mode", isExploreMode);
    document.body.classList.toggle("explore-mode", isExploreMode);
    applyStepScene(safeIndex >= 3 ? 3 : safeIndex);
    console.log(`进入章节: ${safeIndex + 1}`);
  }

  scroller = scrollama();
  scroller
    .setup({
      step: ".step",
      offset: 0.55,
      debug: false
    })
    .onStepEnter((response) => {
      applyScrollState(response.index);
    })
    .onStepExit((response) => {
      if (response.direction === "up") {
        applyScrollState(response.index - 1);
      }
    });
}

function setupSearch() {
  if (searchInput.empty() || searchSuggestions.empty()) return;

  function hideSuggestions() {
    searchSuggestions.classed("visible", false);
    searchSuggestions.selectAll("*").remove();
  }

  function selectCountry(rec, shouldShowTooltip) {
    if (!rec) {
      setSearchFeature(null);
      if (!hoveredFeature) hideTooltip();
      return;
    }

    const feature = getFeatureByIso3(rec.iso3);
    if (feature) {
      setSearchFeature(feature);
    } else {
      setSearchFeature(null);
    }

    if (shouldShowTooltip) {
      showTooltipNearSearch(rec.country, rec.value.toFixed(2));
    }
  }

  function renderSuggestions(items) {
    if (!items.length) {
      hideSuggestions();
      return;
    }

    searchSuggestions.classed("visible", true);
    searchSuggestions
      .selectAll("button.suggestion-item")
      .data(items, (d) => d.iso3)
      .join("button")
      .attr("type", "button")
      .attr("class", "suggestion-item")
      .text((d) => d.country)
      .on("mousedown", (event, d) => {
        event.preventDefault();
        searchInput.property("value", d.country);
        selectCountry(d, true);
        hideSuggestions();
      });
  }

  function runSearch(shouldShowTooltip, finalize = false) {
    const raw = searchInput.property("value");
    const query = normalizeText(raw);

    if (!query) {
      selectCountry(null, false);
      hideSuggestions();
      return;
    }

    const suggestions = getCountrySuggestions(query, 5);
    renderSuggestions(suggestions);

    const match = suggestions[0] || null;
    if (!match) {
      selectCountry(null, false);
      hideSuggestions();
      return;
    }

    if (finalize) {
      searchInput.property("value", match.country);
      hideSuggestions();
    }

    selectCountry(match, shouldShowTooltip);
  }

  searchInput.on("input", () => runSearch(true));
  searchInput.on("focus", () => runSearch(false));
  searchInput.on("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      runSearch(true, true);
    }
    if (event.key === "Escape") {
      searchInput.property("value", "");
      selectCountry(null, false);
      hideSuggestions();
    }
  });

  d3.select(document).on("click.search-suggestions", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (!target.closest(".search-shell")) {
      hideSuggestions();
    }
  });
}

async function init() {
  try {
    if (window.location.protocol === "file:") {
      renderStatus("检测到 file:// 打开，请改用本地服务器（如 python3 -m http.server）", true);
    } else {
      renderStatus("Loading map data...");
    }

    const [rawData, worldGeoJson] = await Promise.all([
      d3.csv("./data.csv"),
      d3.json(MAP_GEOJSON_URL)
    ]);

    const preview = rawData.slice(0, 5).map((d) => ({
      iso3: d.REF_AREA,
      country: d["Reference area"],
      value: +d.OBS_VALUE
    }));

    console.log("CSV 读取成功，总条数:", rawData.length);
    console.table(preview);

    buildEmissionMaps(rawData);
    currentYear = availableYears[availableYears.length - 1];
    emissionByIso3 = getEmissionMapForYear(currentYear);
    allCountries = Array.from(emissionByIso3.values());
    geoData = worldGeoJson;

    const allValues = allRawRecords.map((d) => d.value);
    globalMinVal = d3.min(allValues);
    globalMaxVal = d3.max(allValues);

    colorScale = d3
      .scaleSequential()
      .domain([globalMinVal, globalMaxVal])
      .interpolator(d3.interpolateRgbBasis(["#86ecff", "#4bb6d8", "#f1a208", "#f45d48", "#b10f2e"]));

    setupThresholdExplorer();
    renderMap();
    renderHistogram();
    setupTimeline();
    setupScroller();
    setupSearch();
    document.body.classList.remove("explore-mode");
    applyStepScene(0);
  } catch (error) {
    console.error("初始化失败:", error);
    renderStatus("地图加载失败：请打开控制台查看错误，并确认通过本地服务器访问。", true);
  }
}

window.addEventListener("resize", () => {
  renderMap();
  renderHistogram();
  if (scroller) scroller.resize();
});

init();

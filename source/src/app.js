/* Transit Planner – UI. Depends on Core (core.js). */
const App = (() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const store = {
    get(k, d) { try { const v = localStorage.getItem("tp." + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem("tp." + k, JSON.stringify(v)); return true; } catch { return false; } },
  };
  const browserTZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London"; } catch { return "Europe/London"; } })();
  const APP_DEFAULTS = { ninaHost: "localhost", ninaPort: 1888, seqIndex: 0, mirrorURL: "https://dan-01.github.io/transit-planner/catalog.csv",
    weather: false, weatherBase: "https://api.open-meteo.com/v1/forecast",
    epwURL: "https://epw.ipac.caltech.edu/results/datasets/exoplanet_watch_results.json", epwMirrorURL: "https://dan-01.github.io/transit-planner/epw.json",
    aavsoCode: "", aavsoFilter: "TR", exoticDir: "~/Astro/Transits", binning: "1x1", imageScale: "", exposure: "" };
  const EC_PRIORITY_LABEL = { alert: "ALERT", high: "High", medium: "Medium", low: "Low", ttv: "TTVs", other: "Target" };

  const S = {
    cfg: Core.mergeConfig(Core.mergeConfig(Core.DEFAULTS, { site: { timezone: browserTZ } }), store.get("cfg", {})),
    app: Object.assign({}, APP_DEFAULTS, store.get("app", {})),
    forecast: store.get("forecast", null), comb: null, log: store.get("log", []),
    planets: [], basePlanets: [], catMeta: store.get("catMeta", null), demo: false,
    lists: { exoclock: store.get("list.exoclock", null), epw: store.get("list.epw", null), schedule: store.get("list.schedule", null) }, listStats: null,
    date: null, plan: null, sel: null, view: store.get("view", "alt"), nina: { mode: null, version: "" }, weekCache: new Map(), ganttHits: [],
  };

  // ------------------------------------------------------------------ helpers
  function toast(msg, ms = 3500) { const t = $("toast"); t.innerHTML = msg; t.style.display = "block"; clearTimeout(toast.h); toast.h = setTimeout(() => (t.style.display = "none"), ms); }
  const isNight = () => document.documentElement.classList.contains("night");
  /** "Sat 05 → Sun 06 Dec": a night spans two dates, so say both. */
  function nightLabel(d) {
    const f = (x, o) => new Date(x + "T12:00:00Z").toLocaleDateString("en-GB", { timeZone: "UTC", ...o });
    const d2 = Core.addDays(d, 1);
    return `${f(d, { weekday: "short", day: "2-digit" })}${d.slice(5, 7) !== d2.slice(5, 7) ? " " + f(d, { month: "short" }) : ""} → ${f(d2, { weekday: "short", day: "2-digit", month: "short" })}`;
  }
  const nowMs = () => S.nowOverride ?? Date.now();
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const tz = () => S.cfg.site.timezone;
  const hm = (jd) => (jd == null ? "–" : Core.fmtLocal(jd, tz()));
  const siteReady = () => Number.isFinite(S.cfg.site.latitude) && Number.isFinite(S.cfg.site.longitude);
  function confirmDlg(text) {
    return new Promise((res) => {
      $("confirmText").innerHTML = text; const d = $("dlgConfirm");
      const done = (v) => { d.close(); $("btnConfirmOk").onclick = $("btnConfirmNo").onclick = null; res(v); };
      $("btnConfirmOk").onclick = () => done(true); $("btnConfirmNo").onclick = () => done(false); d.showModal();
    });
  }
  function download(name, text, type) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function defaultDate() {
    // Before local noon, "tonight" still means the night that started yesterday evening.
    const now = new Date(nowMs()), today = new Intl.DateTimeFormat("en-CA", { timeZone: tz(), year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    const hour = +new Intl.DateTimeFormat("en-GB", { timeZone: tz(), hour: "2-digit", hourCycle: "h23" }).format(now);
    return hour < 12 ? Core.addDays(today, -1) : today;
  }

  // ------------------------------------------------------------------ catalogue
  function loadCatalogText(text, meta, persist = true) {
    const { planets, skipped } = Core.parseCatalog(text);
    if (!planets.length) throw new Error("No usable planets found in that file. Is it an Exoplanet Archive CSV with the columns listed on the Catalogue tab?");
    S.basePlanets = planets; S.demo = !!meta.demo; S.catMeta = { ...meta, count: planets.length, skipped: skipped.length };
    applyLists(false);
    document.body.classList.toggle("demo", S.demo);
    if (persist && !S.demo) {
      if (!store.set("catalog", text)) toast("Catalogue loaded, but this browser wouldn't store it – you'll need to load it again next time.", 6000);
      store.set("catMeta", S.catMeta);
    }
    S.weekCache.clear(); renderCatalog(); replan();
  }
  function listsLoaded() { return ["exoclock", "epw", "schedule"].some((k) => S.lists[k] && S.lists[k].list.length); }
  /** Merge project lists into the catalogue (re-run whenever a list or the settings change). */
  function applyLists(rerender = true) {
    if (listsLoaded() && (S.basePlanets.length || S.lists.schedule)) {
      const r = Core.applyProjects(S.basePlanets, { exoclock: S.lists.exoclock?.list, epw: S.lists.epw?.list, schedule: S.lists.schedule?.list }, S.cfg);
      S.planets = r.planets; S.listStats = r.stats;
    } else { S.planets = S.basePlanets; S.listStats = null; }
    S.weekCache.clear();
    if (rerender) { renderLists(); replan(); }
  }
  function setList(kind, data) {
    S.lists[kind] = data;
    if (!store.set("list." + kind, data)) toast("List loaded, but this browser wouldn't store it – you'll need to load it again next time.", 6000);
    applyLists();
  }
  function renderLists() {
    const ec = S.lists.exoclock, ep = S.lists.epw, st = S.listStats;
    const when = (t) => (t ? new Date(t).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "");
    if (ec) {
      const counts = {}; ec.list.forEach((x) => (counts[x.priority] = (counts[x.priority] || 0) + 1));
      const withEph = ec.list.filter((x) => x.ephem).length;
      $("ecStatus").innerHTML = `<b>${ec.list.length}</b> ExoClock targets from ${esc(ec.source)} (${when(ec.loaded)}): ${Object.entries(counts).map(([k, v]) => `${EC_PRIORITY_LABEL[k] || k} ${v}`).join(" · ")}. ${withEph ? `Ephemerides for ${withEph}.` : '<span class="warn">No ephemeris columns found – using priorities only.</span>'}` +
        (st ? ` <b>${st.exoclock.matched}</b> matched to the catalogue.` : "");
      $("ecMatch").innerHTML = st ? (st.exoclock.unmatched.length ? `Not in the NASA catalogue (or never visible from your latitude): ${st.exoclock.unmatched.map(esc).join(", ")}` : "All matched.") + (ec.columns ? `<br>Columns read: ${Object.entries(ec.columns).filter(([, v]) => v).map(([k, v]) => `${k} ← “${esc(v)}”`).join(", ")}` : "") : "";
    } else { $("ecStatus").textContent = "Not loaded."; $("ecMatch").textContent = ""; }
    if (ep) {
      $("epwStatus").innerHTML = `<b>${ep.list.length}</b> targets in Exoplanet Watch's results (updated ${when(ep.updated)}, loaded ${when(ep.loaded)} from ${esc(ep.source)}).` + (st ? ` <b>${st.epw.matched}</b> matched to the catalogue.` : "");
      $("epwMatch").innerHTML = st ? (st.epw.unmatched.length ? `Not matched: ${st.epw.unmatched.map(esc).join(", ")}` : "All matched.") : "";
    } else { $("epwStatus").textContent = "Not loaded."; $("epwMatch").textContent = ""; }
    const sc = S.lists.schedule;
    if (sc) {
      const fmtD = (jd) => Core.fmtLocal(jd, tz(), true);
      const planets = new Set(sc.list.map((x) => x.name)).size, expired = Core.msFromJd(sc.last) < Date.now();
      const counts = {}; sc.list.forEach((x) => (counts[x.priority] = (counts[x.priority] || 0) + 1));
      $("schStatus").innerHTML = `<b>${sc.list.length}</b> scheduled transits of <b>${planets}</b> planets, ${fmtD(sc.first)} → ${fmtD(sc.last)} (${Object.entries(counts).map(([k, v]) => `${EC_PRIORITY_LABEL[k] || k} ${v}`).join(" · ")}).` +
        (st ? ` ${st.schedule.matched} planets matched to the NASA catalogue${st.schedule.unmatched.length ? `, ${st.schedule.unmatched.length} planned from the scheduler's own times` : ""}.` : "") +
        (expired ? ' <span class="warn">This schedule has run out – export a new one.</span>' : "");
      $("schMatch").innerHTML = st && st.schedule.unmatched.length ? `Not in the NASA catalogue (planned from the scheduler's times, no uncertainty available): ${st.schedule.unmatched.map(esc).join(", ")}` : st ? "All matched." : "";
    } else { $("schStatus").textContent = "Not loaded."; $("schMatch").textContent = ""; }
    $("boxSch").classList.toggle("loaded", !!sc); $("boxEc").classList.toggle("loaded", !!ec); $("boxEpw").classList.toggle("loaded", !!ep);
    if (siteReady()) $("lnkSch").title = `Use latitude ${S.cfg.site.latitude}, longitude ${S.cfg.site.longitude}, aperture ${(S.cfg.photometry.aperture_cm / 2.54).toFixed(1)} in, horizon ${S.cfg.horizon.min_altitude_deg}°`;
    for (const id of ["showFilter", "weekFilter"]) { $(id).value = S.cfg.projects.show; $(id).style.display = listsLoaded() ? "" : "none"; }
  }
  function importExoClock(text, source) {
    try {
      const r = Core.parseExoClock(text);
      setList("exoclock", { list: r.list, columns: r.columns, source, loaded: Date.now() });
      toast(`Loaded ${r.list.length} ExoClock targets${r.list.some((x) => x.ephem) ? " with ephemerides" : " (priorities only)"}.`, 5000);
    } catch (e) { toast(`ExoClock import: ${esc(e.message)} Send the saved page to be checked if this keeps happening.`, 9000); }
  }
  function importSchedule(text, source) {
    try {
      const r = Core.parseSchedule(text);
      setList("schedule", { list: r.events, first: r.first, last: r.last, tz: r.tzOffsetH, source, loaded: Date.now() });
      toast(`Loaded ${r.events.length} scheduled transits.`);
    } catch (e) { toast(`Schedule import: ${esc(e.message)}`, 9000); }
  }
  function importEPW(text, source) {
    try {
      const r = Core.parseEPW(text);
      if (!r.list.length) throw new Error("no targets in that file");
      setList("epw", { list: r.list, updated: r.updated, source, loaded: Date.now() });
      toast(`Loaded ${r.list.length} Exoplanet Watch targets.`);
    } catch (e) { toast(`Exoplanet Watch import: ${esc(e.message)}`, 8000); }
  }
  async function fetchEPW(sources) { await fetchFirst(sources, (text, label) => importEPW(text, label), "the Exoplanet Watch list"); }
  function badges(p, e) {
    let h = "";
    if (p.exoclock) h += `<span class="tag p-${p.exoclock}" title="ExoClock priority">${EC_PRIORITY_LABEL[p.exoclock] || p.exoclock}</span> `;
    if (e ? e.sched : p.schedEvents) h += `<span class="tag sch" title="${e ? "This transit is in your imported ExoClock schedule" : "In your imported ExoClock schedule"}">Sched</span> `;
    if (p.inEPW) h += `<span class="tag epw" title="In Exoplanet Watch's results with ${p.epwObs} observations">EPW ${p.epwObs}</span>`;
    return h || (listsLoaded() ? '<span class="muted">–</span>' : "");
  }
  function catAgeDays() { return S.catMeta && S.catMeta.date ? (Date.now() - S.catMeta.date) / 864e5 : null; }
  function renderCatalog() {
    const m = S.catMeta, dot = $("catDot"), age = catAgeDays();
    dot.className = "dot" + (S.demo ? " demo" : S.planets.length ? " live" : "");
    $("catPill").classList.toggle("stale", age != null && age > 14 && !S.demo);
    $("catText").textContent = !S.basePlanets.length && S.lists.schedule ? "No NASA catalogue · schedule only" : S.demo ? `Demo data · ${S.planets.length} synthetic planets` : S.planets.length ? `${S.planets.length.toLocaleString()} planets · ${m.source} · ${age < 1 ? "today" : Math.floor(age) + " d old"}` : "No catalogue";
    $("catStatus").innerHTML = S.planets.length
      ? `${S.demo ? "<b>Demo data</b> (synthetic). " : ""}${S.planets.length.toLocaleString()} transiting planets loaded from <b>${esc(m.source)}</b>${m.date ? " on " + new Date(m.date).toLocaleString("en-GB") : ""}. ${m.skipped ? m.skipped + " skipped for missing ephemeris data." : ""}${age > 14 && !S.demo ? ' <span class="warn">Over two weeks old – update it.</span>' : ""}`
      : "No catalogue loaded yet.";
    const minDec = siteReady() ? S.cfg.site.latitude - (90 - Core.minHorizon(S.cfg)) : -90;
    $("lnkTap").href = Core.tapURL(minDec);
  }
  /** Try each [url, label] in turn; the first that downloads and parses wins. */
  async function fetchFirst(sources, onText, what) {
    const errs = [];
    for (const [url, label] of sources) {
      toast(`Downloading ${what} from ${label}…`, 60000);
      try {
        const r = await fetch(url, { cache: "no-store" });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        onText(await r.text(), label);
        return true;
      } catch (e) { errs.push(`${label}: ${e.message}`); }
    }
    toast(`Couldn't download ${what} (${esc(errs.join("; "))}).`, 10000);
    return false;
  }
  function nasaURL() { return Core.tapURL(siteReady() ? S.cfg.site.latitude - (90 - Core.minHorizon(S.cfg)) : -90); }
  async function fetchCatalog(sources) {
    const btns = ["btnFetchNasa", "btnFetchMirror"].map($); btns.forEach((b) => (b.disabled = true));
    try {
      await fetchFirst(sources, (text, label) => {
        loadCatalogText(text, { source: label, date: Date.now() });
        toast(`Loaded ${S.planets.length.toLocaleString()} planets from ${label}.`);
      }, "the catalogue");
    } catch (e) { toast(esc(e.message), 8000); }
    finally { btns.forEach((b) => (b.disabled = false)); }
  }
  function importFile(file) {
    const rd = new FileReader();
    rd.onload = () => { try { loadCatalogText(String(rd.result), { source: "file " + file.name, date: Date.now() }); toast(`Imported ${S.planets.length.toLocaleString()} planets.`); } catch (e) { toast(esc(e.message), 7000); } };
    rd.readAsText(file);
  }

  // ------------------------------------------------------------------ planning
  function replan() {
    S.sel = null; updateHeaderSky();
    if (!siteReady() || !S.planets.length) { S.plan = null; renderNight(); return; }
    S.plan = annotateClouds(Core.planNight(S.planets, S.date, S.cfg));
    S.sel = S.plan.schedule[0] || S.plan.events[0] || null;
    renderNight();
  }
  function setDate(d) { S.date = d; $("nightDate").value = d; replan(); fadeIn($("nightSummary")); fadeIn($("ganttCanvas")); countUp($("nightSummary")); }

  // ------------------------------------------------------------------ night view
  // ------------------------------------------------------------------ cloud forecast
  function rebuildComb() {
    const f = S.forecast;
    S.comb = S.app.weather && f && f.models && f.models.length && siteReady() && f.lat === +S.cfg.site.latitude.toFixed(2) && f.lon === +S.cfg.site.longitude.toFixed(2)
      ? Core.combineForecasts(f.models) : null;
  }
  async function fetchWeather(force) {
    if (!S.app.weather || !siteReady()) return;
    const lat = +S.cfg.site.latitude.toFixed(2), lon = +S.cfg.site.longitude.toFixed(2), f = S.forecast;
    if (!force && f && f.lat === lat && f.lon === lon && Date.now() - f.fetched < 3600e3) { rebuildComb(); return; }
    setWxStatus("Updating cloud forecast…");
    const got = await Promise.all(Core.WEATHER_MODELS.map(async ([model, label]) => {
      try {
        const r = await fetch(Core.forecastURL(lat, lon, model, S.app.weatherBase), { cache: "no-store" });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return { model, label, fc: Core.parseForecast(await r.text()) };
      } catch (e) { return { model, label, error: e.message }; }
    }));
    const ok = got.filter((g) => g.fc), bad = got.filter((g) => !g.fc);
    if (!ok.length) { setWxStatus(""); toast(`Couldn't get the cloud forecast (${esc(bad.map((b) => `${b.label}: ${b.error}`).join("; "))}).`, 9000); return; }
    S.forecast = { fetched: Date.now(), lat, lon, models: ok, failed: bad.map((b) => b.label) };
    if (!store.set("forecast", S.forecast)) { /* too big to cache – keep in memory */ }
    rebuildComb(); S.weekCache.clear(); replan();
    if ($("tab-week").classList.contains("active")) planWeek();
  }
  function wxSummary() {
    if (!S.app.weather) return "";
    if (!S.comb) return "Cloud forecast: not loaded";
    const age = Math.round((Date.now() - S.forecast.fetched) / 60000);
    return `Clouds: ${S.comb.models.map((m) => m.label).join(", ")} via Open-Meteo · updated ${age < 60 ? age + " min" : Math.round(age / 60) + " h"} ago${S.forecast.failed && S.forecast.failed.length ? ` · unavailable: ${S.forecast.failed.join(", ")}` : ""}`;
  }
  function setWxStatus(text) {
    for (const id of ["wxStatus", "wxStatusWeek"]) { const el = $(id); if (el) el.textContent = text || wxSummary(); }
    const off = !S.app.weather && !store.get("wxDismissed", false) && siteReady();
    document.querySelectorAll(".wxprompt").forEach((el) => (el.hidden = !off));
  }
  function enableWeather() {
    S.app.weather = true; store.set("app", S.app); setWxStatus("Loading the cloud forecast…");
    if ($("tab-settings").classList.contains("active") && !S.dirty) renderSettings();
    fetchWeather(true);
  }
  /** Attach cloud summaries to a plan's events and night (needs S.comb). */
  function annotateClouds(P) {
    if (!P) return P;
    for (const e of P.events) e.cloud = S.comb ? Core.cloudWindow(S.comb, e.obsStart, e.obsEnd) : null;
    P.nightCloud = S.comb && P.night.darkStart ? Core.cloudWindow(S.comb, P.night.darkStart, P.night.darkEnd) : null;
    return P;
  }
  const cloudCell = (c) => (c == null ? '<span class="muted">–</span>' : `<span class="cl ${Core.cloudClass(c.mean)}" title="${esc(cloudTitle(c))}">${Math.round(c.mean)}%${c.spread >= 30 ? " ±" : ""}</span>`);
  function cloudTitle(c) {
    const per = Object.entries(c.perModel).map(([m, v]) => `${(Core.WEATHER_MODELS.find((x) => x[0] === m) || [m, m])[1]} ${Math.round(v)}%`).join(", ");
    return `Mean cloud over the window ${Math.round(c.mean)}% (worst hour ${Math.round(c.worst)}%). ${per}.${c.spread >= 30 ? " Models disagree by " + Math.round(c.spread) + " points – uncertain." : ""}`;
  }

  // ------------------------------------------------------------------ observation log
  const LOG_STATUS = { planned: "Planned", observed: "Observed", submitted: "Submitted", failed: "Failed / clouded out" };
  const logFor = (e) => S.log.find((x) => x.key === Core.logKey(e.planet.name, e.pred.tc));
  function logSet(e, patch) {
    const key = Core.logKey(e.planet.name, e.pred.tc);
    let it = S.log.find((x) => x.key === key);
    if (!it) { it = { key, planet: e.planet.name, tc: Core.isoUTC(e.pred.tc), night: S.date, status: null, aavso: false, exoclock: false, note: "", created: Date.now() }; S.log.push(it); }
    Object.assign(it, patch, { updated: Date.now() });
    if (patch.aavso || patch.exoclock) it.status = "submitted";
    if (!it.status && !it.note && !it.aavso && !it.exoclock) S.log = S.log.filter((x) => x !== it);
    store.set("log", S.log);
  }
  /** Most recent observed/submitted transit of this planet other than `tcJD`, in days. */
  function lastObservedDays(p, tcJD) {
    const k = Core.normName(p.name), own = Core.logKey(p.name, tcJD);
    const ts = S.log.filter((x) => (x.status === "observed" || x.status === "submitted") && Core.normName(x.planet) === k && x.key !== own).map((x) => Date.parse(x.tc));
    if (!ts.length) return null;
    return Math.round((Core.msFromJd(tcJD) - Math.max(...ts)) / 864e5);
  }
  function logTag(e) {
    const it = logFor(e), d = lastObservedDays(e.planet, e.pred.tc);
    let h = it && it.status ? `<span class="tag log-${it.status}" title="Observation log">${{ planned: "planned", observed: "observed", submitted: "submitted ✓", failed: "failed" }[it.status]}</span> ` : "";
    if (d != null && Math.abs(d) <= 60) h += `<span class="tag" title="You logged another transit of this planet ${Math.abs(d)} days ${d >= 0 ? "before" : "after"} this one">obs ${Math.abs(d)} d ${d >= 0 ? "ago" : "later"}</span>`;
    return h;
  }
  function renderLog() {
    const L = [...S.log].sort((a, b) => Date.parse(b.tc) - Date.parse(a.tc));
    const n = (st) => S.log.filter((x) => x.status === st).length;
    $("logSummary").innerHTML = `<span><b>${n("observed") + n("submitted")}</b> transit${n("observed") + n("submitted") === 1 ? "" : "s"} observed</span><span><b>${S.log.filter((x) => x.aavso).length}</b> submitted to AAVSO</span><span><b>${S.log.filter((x) => x.exoclock).length}</b> to ExoClock</span><span><b>${n("planned")}</b> planned</span><span><b>${n("failed")}</b> failed / clouded out</span><span><b>${new Set(S.log.filter((x) => x.status === "observed" || x.status === "submitted").map((x) => Core.normName(x.planet))).size}</b> different planets</span>`;
    $("logTable").querySelector("tbody").innerHTML = L.map((x, i) => `<tr data-k="${esc(x.key)}"><td>${esc(nightLabel(x.night))}</td><td>${esc(x.planet)}</td><td>${Core.fmtLocal(Core.jdFromMs(Date.parse(x.tc)), tz(), true)}</td><td>${x.status ? `<span class="tag log-${x.status}">${LOG_STATUS[x.status]}</span>` : "–"}</td><td>${x.aavso ? "✓" : ""}</td><td>${x.exoclock ? "✓" : ""}</td><td style="text-align:left;white-space:normal">${esc(x.note || "")}</td><td><button class="small" data-del="${esc(x.key)}" title="Delete this entry">✕</button></td></tr>`).join("")
      || `<tr><td colspan="8" class="empty" style="text-align:center;white-space:normal">Nothing logged yet. On the <button data-go="tonight">Night plan</button>, select a transit and mark it <b>Planned</b>, <b>Observed</b> or <b>Submitted</b>.</td></tr>`;
  }
  function logCSV() {
    const cols = ["night", "planet", "tc", "status", "aavso", "exoclock", "note"];
    return [cols.join(","), ...S.log.map((x) => cols.map((c) => { const v = x[c] ?? ""; return /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v; }).join(","))].join("\n");
  }
  function importLog(text) {
    try {
      const j = JSON.parse(text), items = Array.isArray(j) ? j : j.log;
      if (!Array.isArray(items)) throw new Error("not a Transit Planner log file");
      let added = 0, updated = 0;
      for (const it of items) {
        if (!it.key || !it.planet || !it.tc) continue;
        const cur = S.log.find((x) => x.key === it.key);
        if (!cur) { S.log.push(it); added++; } else if ((it.updated || 0) > (cur.updated || 0)) { Object.assign(cur, it); updated++; }
      }
      store.set("log", S.log); renderLog(); if (S.plan) renderNight();
      toast(`Log imported: ${added} new, ${updated} updated.`);
    } catch (e) { toast(`Log import: ${esc(e.message)}`, 7000); }
  }

  // ------------------------------------------------------------------ session view (at the scope)
  const fmtDur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`; };
  function sessPlan() {
    const tonight = defaultDate();
    if (S.plan && S.date === tonight) return S.plan;
    const key = tonight + JSON.stringify(S.cfg) + S.planets.length;
    if (!S.sessCache || S.sessCache.key !== key) S.sessCache = { key, plan: annotateClouds(Core.planNight(S.planets, tonight, S.cfg)) };
    else annotateClouds(S.sessCache.plan);
    return S.sessCache.plan;
  }
  function milestones(e) {
    const m = [{ k: "setup", t: e.obsStart - 10 / 1440, label: "Set up (10 min before imaging)", alert: true },
      { k: "start", t: e.obsStart, label: "Start imaging (baseline)", alert: true }, { k: "ingress", t: e.pred.ingress, label: "Ingress", alert: true },
      { k: "mid", t: e.pred.tc, label: `Mid-transit${e.pred.fromSchedule ? "" : ` (±${e.pred.sigmaMin.toFixed(1)} min)`}` }];
    if (e.flip.flip) m.push({ k: "flip", t: e.flip.flip, label: `Meridian flip window opens${e.flip.status === "in_transit" ? " (mid-transit)" : ""}`, alert: true },
      { k: "flipend", t: e.flip.flipLatest + S.cfg.mount.flip_duration_min / 1440, label: "Flip should be done" });
    m.push({ k: "egress", t: e.pred.egress, label: "Egress", alert: true }, { k: "end", t: e.obsEnd, label: "Stop imaging (baseline done)", alert: true });
    return m.sort((a, b) => a.t - b.t);
  }
  function sessTarget(P, nowJd) {
    if (S.sessPick && S.sessPick !== "auto") { const e = P.events.find((x) => Core.logKey(x.planet.name, x.pred.tc) === S.sessPick); if (e) return { e, why: "chosen" }; }
    const list = P.schedule.length ? P.schedule : P.events;
    const active = list.find((e) => nowJd >= e.obsStart - 15 / 1440 && nowJd <= e.obsEnd);
    if (active) return { e: active, why: nowJd >= active.obsStart ? "now" : "next" };
    const next = list.filter((e) => e.obsStart > nowJd).sort((a, b) => a.obsStart - b.obsStart)[0];
    return next ? { e: next, why: "next" } : { e: null, why: "done" };
  }
  function openSession() {
    if (!siteReady() || !S.planets.length) { toast("Set your site and load a catalogue first."); return; }
    S.sessFired = S.sessFired || new Set(); $("session").hidden = false; document.body.classList.add("in-session");
    renderSession(true); clearInterval(S.sessTimer); S.sessTimer = setInterval(() => renderSession(false), 1000);
  }
  function closeSession() { $("session").hidden = true; document.body.classList.remove("in-session"); clearInterval(S.sessTimer); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }
  function beep() {
    try { const a = (S.audio ||= new (window.AudioContext || window.webkitAudioContext)()); const o = a.createOscillator(), g = a.createGain();
      o.frequency.value = 660; g.gain.value = 0.15; o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + 0.35); } catch { /* no audio */ }
  }
  function sessAlert(text) {
    beep(); toast(`🔔 ${esc(text)}`, 10000);
    try { if (window.Notification && Notification.permission === "granted") new Notification("Transit Planner", { body: text, silent: false }); } catch { /* ignore */ }
  }
  async function toggleAlerts() {
    S.sessAlerts = !S.sessAlerts; store.set("sessAlerts", S.sessAlerts);
    if (S.sessAlerts && window.Notification && Notification.permission === "default") { try { await Notification.requestPermission(); } catch { /* ignore */ } }
    if (S.sessAlerts) beep();
    renderSession(true);
  }
  function renderSession(full) {
    if ($("session").hidden) return;
    const now = nowMs(), nowJd = Core.jdFromMs(now), P = sessPlan();
    $("sessClock").textContent = new Intl.DateTimeFormat("en-GB", { timeZone: tz(), hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(now));
    $("sessAlerts").textContent = S.sessAlerts ? "🔔 Alerts on" : "🔕 Alerts off";
    $("sessAlerts").setAttribute("aria-pressed", !!S.sessAlerts);
    if (full || $("sessPick").options.length !== P.events.length + 1) {
      $("sessPick").innerHTML = `<option value="auto">Auto – follow the suggested plan</option>` + [...P.events].sort((a, b) => a.obsStart - b.obsStart).map((e) => `<option value="${esc(Core.logKey(e.planet.name, e.pred.tc))}">${hm(e.obsStart)} ${esc(e.planet.name)} (score ${e.score.toFixed(0)})</option>`).join("");
      $("sessPick").value = S.sessPick || "auto";
    }
    const { e, why } = sessTarget(P, nowJd);
    // alerts for every planned transit, not just the one on screen
    if (S.sessAlerts) for (const ev of P.schedule) for (const m of milestones(ev)) {
      const key = Core.logKey(ev.planet.name, ev.pred.tc) + "|" + m.k, ms = Core.msFromJd(m.t);
      if (m.alert && now >= ms && now - ms < 120e3 && !S.sessFired.has(key)) { S.sessFired.add(key); sessAlert(`${ev.planet.name}: ${m.label} – ${hm(m.t)}`); }
    }
    if (!e) {
      $("sessBody").innerHTML = `<div class="sess-empty">${P.events.length ? "No more planned transits tonight." : "No observable transits tonight."}<br><span class="muted">${P.night.darkEnd ? `Dark until ${hm(P.night.darkEnd)}.` : ""} Pick any transit from the list above, or close and check the Week ahead.</span></div>`;
      return;
    }
    const ms = milestones(e), next = ms.find((m) => m.t > nowJd), p = e.planet;
    const pd = Core.precess(p.ra, p.dec, Core.ttFromUtc(nowJd)), aa = Core.altAz(pd.ra, pd.dec, Core.lstDeg(nowJd, S.cfg.site.longitude), S.cfg.site.latitude);
    const compass = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(aa.az / 45) % 8];
    const cloudNow = S.comb ? Core.cloudWindow(S.comb, nowJd, nowJd + 1 / 24) : null;
    const inProgress = nowJd >= e.obsStart && nowJd <= e.obsEnd;
    const head = why === "now" ? "Observing now" : why === "chosen" ? "Selected" : "Next";
    const it = logFor(e) || {};
    $("sessBody").innerHTML = `
      <div class="sess-head"><span class="sess-label">${head}</span><h2 class="sess-name">${esc(p.name)}</h2>${badges(p, e)} ${logTag(e)}</div>
      ${next ? `<div class="sess-count">${(() => { const i = ms.indexOf(next), t0 = i > 0 ? ms[i - 1].t : next.t - 1 / 24, left = Core.msFromJd(next.t) - now; return ringSVG((nowJd - t0) / (next.t - t0), left < 60e3); })()}<span class="sess-what">${esc(next.label)}</span><span class="sess-big">${fmtDur(Core.msFromJd(next.t) - now)}</span><span class="sess-at">at ${hm(next.t)}</span></div>`
        : `<div class="sess-count"><span class="sess-what">Finished</span><span class="sess-big">✓</span><span class="sess-at">${it.status ? "" : "Mark it in the log below"}</span></div>`}
      ${inProgress ? `<div class="sess-progress"><div style="width:${Math.min(100, (100 * (nowJd - e.obsStart)) / (e.obsEnd - e.obsStart)).toFixed(1)}%"></div></div>` : ""}
      <div class="sess-grid">
        <ol class="sess-steps">${ms.map((m) => `<li class="${m.t <= nowJd ? "done" : m === next ? "cur" : ""}"><span>${hm(m.t)}</span> ${esc(m.label)}${m.t <= nowJd ? " ✓" : ""}</li>`).join("")}</ol>
        <div class="sess-tiles">
          <div><b>${aa.alt.toFixed(0)}°</b><span>altitude now (${compass})</span></div>
          <div><b>${e.minAlt.toFixed(0)}°</b><span>lowest in window</span></div>
          <div><b>${cloudNow ? `<span class="cl ${Core.cloudClass(cloudNow.mean)}">${Math.round(cloudNow.mean)}%</span>` : "–"}</b><span>cloud next hour</span></div>
          <div><b>${moonIcon(Core.moonPhase(nowJd).illum, Core.moonPhase(nowJd).waxing, 22)} ${e.moonUp ? e.moonSep.toFixed(0) + "°" : "down"}</b><span>Moon</span></div>
        </div>
      </div>
      <div class="row sess-actions">
        <button class="primary big" data-sa="frame">Frame in NINA</button><button class="big" data-sa="slew">Slew &amp; centre</button><button class="big" data-sa="target">Set sequence target</button>
        <button class="big ${it.status === "observed" || it.status === "submitted" ? "on" : ""}" data-sa="observed">${it.status === "observed" || it.status === "submitted" ? "✓ Observed" : "Mark observed"}</button>
        <button class="big" data-sa="failed">Clouded out</button>
      </div>
      <div class="hint">${hm(e.obsStart)}–${hm(e.obsEnd)} · ingress ${hm(e.pred.ingress)} · egress ${hm(e.pred.egress)} · ${p.ra.toFixed(4)}°, ${p.dec >= 0 ? "+" : ""}${p.dec.toFixed(4)}° (J2000) · keys: <kbd>Esc</kbd> close, <kbd>F</kbd> frame</div>`;
    $("sessBody").querySelectorAll("button[data-sa]").forEach((b) => (b.onclick = () => {
      const a = b.dataset.sa;
      if (a === "frame") ninaFrame(e, false); else if (a === "slew") ninaFrame(e, true); else if (a === "target") ninaSetTarget(e);
      else if (a === "observed") { logSet(e, { status: "observed" }); toast(`${esc(p.name)} logged as observed.`); renderSession(true); if (S.plan) renderNight(); }
      else if (a === "failed") { logSet(e, { status: "failed" }); toast(`${esc(p.name)} logged as clouded out.`); renderSession(true); if (S.plan) renderNight(); }
    }));
    S.sessCurrent = e;
  }

  // ------------------------------------------------------------------ planet search
  function searchPlanet() {
    const q = $("findInput").value.trim();
    if (!q) return;
    if (!siteReady() || !S.planets.length) { toast("Set your site and load a catalogue first."); return; }
    const k = Core.normName(q);
    const p = S.planets.find((x) => Core.normName(x.name) === k) || S.planets.find((x) => Core.normName(x.name).startsWith(k)) || S.planets.find((x) => Core.normName(x.host) === k);
    const box = $("findResult");
    if (!p) { box.innerHTML = `<div class="empty">No planet called “${esc(q)}” in the catalogue.</div>`; return; }
    const nN = +$("findNights").value, start = defaultDate();
    const r = Core.planetNights(p, start, nN, S.cfg);
    for (const x of r.nights) if (x.event) x.event.cloud = S.comb ? Core.cloudWindow(S.comb, x.event.obsStart, x.event.obsEnd) : null;
    const okN = r.nights.filter((x) => x.event).length;
    S.findRows = r.nights;
    box.innerHTML = `<div class="find-head"><h3>${esc(p.name)} ${badges(p)}</h3>
        <div class="muted">P = ${p.period ? p.period.toFixed(5) + " d" : "–"} · duration ${(p.durationH * 60).toFixed(0)} min · depth ${p.depthPpt ? p.depthPpt.toFixed(1) : "–"} ppt · V ${p.vmag != null ? p.vmag.toFixed(1) : "–"} · ephemeris: ${Core.SOURCE_NAMES[p.ephemSource || "nasa"] || p.ephemSource}${!p.wanted && listsLoaded() ? ' · <span class="warn">not on the projects\' lists</span>' : ""}</div></div>
      ${r.neverHigh ? `<div class="empty">Never rises above your minimum altitude of ${S.cfg.horizon.min_altitude_deg}° from here.</div>` :
      `<p><b>${okN}</b> of ${r.nights.length} transits in the next ${nN} nights are observable with your rig.</p>
      <div class="tablewrap"><table id="findTable"><thead><tr><th>Night</th><th>Mid-transit</th><th>Ingress–Egress</th><th>Verdict</th><th class="wx">Cloud</th><th>Log</th><th></th></tr></thead><tbody>
      ${r.nights.map((x, i) => `<tr data-f="${i}" class="${x.event ? "" : "zero"}"><td>${esc(nightLabel(x.date))}</td><td>${hm(x.pred.tc)}${x.pred.fromSchedule ? "" : ` <small class="muted">±${x.pred.sigmaMin.toFixed(1)}</small>`}</td><td>${hm(x.pred.ingress)}–${hm(x.pred.egress)}</td>
        <td style="text-align:left;white-space:normal">${x.event ? `<span class="good">✓ observable</span> · score ${x.event.score.toFixed(1)}${x.event.flip.status === "in_transit" ? ' · <span class="warn">flip mid-transit</span>' : ""}` : `<span class="muted">✗ ${esc(x.reason)}</span>`}</td>
        <td class="wx">${x.event ? cloudCell(x.event.cloud) : ""}</td><td>${x.event ? logTag(x.event) : ""}</td><td class="open">${x.event ? "Open ›" : ""}</td></tr>`).join("")}
      </tbody></table></div>`}`;
  }

  function renderSetup() {
    const site = siteReady(), cat = S.planets.length > 0, lists = listsLoaded();
    const need = !site || !cat;
    $("needSetup").style.display = need ? "block" : "none";
    $("nightBody").style.display = need ? "none" : "block";
    if (!need) return false;
    const step = (n, done, title, body, btns) => `<li class="${done ? "done" : "todo"}"><span class="n">${done ? "✓" : n}</span><div class="t"><b>${title}</b></div><div>${body}${done ? "" : `<div class="row">${btns}</div>`}</div></li>`;
    $("needSetup").innerHTML = `<p class="intro">Plan exoplanet transit-timing observations for <b>ExoClock</b> and <b>Exoplanet Watch</b>. Two steps and tonight's plan appears here.</p><ol class="steps">` +
      step(1, site, site ? `Observing site: ${S.cfg.site.latitude}, ${S.cfg.site.longitude}` : "Set your observing site", site ? "" : '<span class="muted">Latitude and longitude, so rise/set times and altitudes are right. NINA can also supply your horizon and meridian-flip limits.</span>',
        `<button class="primary" data-go="settings">Enter in Settings</button><button data-act="ninaImport">Import from NINA</button><button id="btnGeo">Use this device's location</button>`) +
      step(2, cat, cat ? (S.demo ? "Demo data loaded (synthetic planets)" : "Planet catalogue loaded") : "Load the planet catalogue", cat ? "" : '<span class="muted">Transiting planets and ephemerides from the NASA Exoplanet Archive (a weekly copy, cached on this device).</span>',
        `<button class="primary" data-act="nasa">Update catalogue</button><button data-go="catalog">Other options…</button><button data-act="demo">Try demo data</button>`) +
      step(3, lists, lists ? "Project target lists loaded" : "Optional: load the projects' target lists", lists ? "" : '<span class="muted">The ExoClock scheduler CSV, ExoClock list and Exoplanet Watch list make the plan favour what the projects actually want. You can do this later on the Catalogue tab.</span>',
        `<button data-go="catalog">Open Catalogue</button>`) + `</ol>`;
    return true;
  }
  function renderNight() {
    if (renderSetup()) return;
    const P = S.plan, n = P.night;
    const moonMid = n.moonIllum[Math.floor(n.n / 2)];
    const darkH = n.darkStart ? ((n.darkEnd - n.darkStart) * 24).toFixed(1) : 0;
    const planVal = P.schedule.reduce((a, e) => a + e.score, 0);
    $("nightSummary").innerHTML = n.darkStart
      ? `<span>Night of <b>${nightLabel(S.date)}</b></span><span>Dark <b>${hm(n.darkStart)}–${hm(n.darkEnd)}</b> (${darkH} h, Sun &lt; ${S.cfg.night.sun_max_altitude_deg}°)</span><span>Moon ${nightMoon(n).html}</span><span><b>${P.events.length}</b> observable transits</span><span>Suggested plan: <b>${P.schedule.length}</b> target${P.schedule.length === 1 ? "" : "s"}, value <b>${planVal.toFixed(0)}</b></span>${P.nightCloud ? `<span>Cloud (dark hours) ${cloudCell(P.nightCloud)}</span>` : S.app.weather && S.comb ? '<span class="muted">Cloud: beyond the forecast</span>' : ""}`
      : `<span>Night of <b>${nightLabel(S.date)}</b></span><span class="warn">No darkness tonight (Sun never below ${S.cfg.night.sun_max_altitude_deg}°).</span>`;
    const tb = $("rankTable").querySelector("tbody"); const planSet = new Set(P.schedule);
    tb.innerHTML = P.events.slice(0, 60).map((e, i) => `<tr data-i="${i}" class="${e === S.sel ? "sel" : ""}"><td>${i + 1}</td><td>${esc(e.planet.name)} ${planSet.has(e) ? '<span class="tag plan">plan</span>' : ""} ${logTag(e)}</td><td style="text-align:left">${badges(e.planet, e)}</td><td class="opt">${e.planet.vmag.toFixed(1)}</td><td class="opt">${e.planet.depthPpt.toFixed(1)}</td><td>${hm(e.pred.ingress)}–${hm(e.pred.egress)}</td><td class="opt2">${e.pred.fromSchedule ? "–" : e.pred.sigmaMin.toFixed(1)}</td><td class="opt2">${e.pred.fromSchedule ? "–" : e.pred.staleness.toFixed(3)}</td><td class="opt2">${e.snr.toFixed(0)}</td><td class="opt2">${e.minAlt.toFixed(0)}°</td><td class="wx">${cloudCell(e.cloud)}</td><td>${e.flip.status === "in_baseline" ? '<span class="tag flip" title="Meridian flip in a baseline">▲</span>' : e.flip.status === "in_transit" ? '<span class="tag flip mid" title="Meridian flip during the flat bottom of the transit – reduce the halves separately">▲ mid</span>' : ""}</td><td><b>${e.score.toFixed(1)}</b></td></tr>`).join("")
      || `<tr><td colspan="13" class="empty" style="text-align:center;white-space:normal">No transits pass your constraints tonight${S.cfg.projects.show !== "all" && listsLoaded() ? ` with the current filter.<br><button data-filter="all">Show all transiting planets</button>` : "."} Try another night (<kbd>←</kbd> <kbd>→</kbd>) or the <button data-go="week">Week ahead</button></td></tr>`;
    $("rankNote").textContent = P.events.length > 60 ? `top 60 of ${P.events.length}` : "";
    document.body.classList.toggle("wx-on", !!S.comb);
    setWxStatus();
    $("listsTip").style.display = listsLoaded() || S.demo ? "none" : "flex";
    const rj = Object.entries(P.rejected).sort((a, b) => b[1] - a[1]);
    $("rejectNote").innerHTML = rj.length ? "<b>Left out:</b> " + rj.map(([k, v]) => `${esc(k)} ${v}`).join(" · ") : "";
    renderReconcile();
    drawGantt(); renderDetail();
  }
  function renderReconcile() {
    const rec = S.plan.reconcile || [], card = $("recCard");
    card.style.display = S.lists.schedule ? "block" : "none";
    if (!S.lists.schedule) return;
    const planSet = new Set(S.plan.schedule);
    const ok = rec.filter((r) => r.verdict === "ok").length;
    $("recCard").querySelector(".hint").style.display = rec.length ? "" : "none";
    $("recNote").textContent = rec.length ? `${ok} of ${rec.length} observable with your rig` : "";
    $("recTable").querySelector("tbody").innerHTML = rec.map((r, i) => {
      const v = r.verdict === "ok" ? `<span class="good">✓ ${planSet.has(r.event) ? "in plan" : "observable"}</span> (score ${r.event.score.toFixed(1)})${r.event.flip.status === "in_transit" ? ` · <span class="warn">flip mid-transit ${hm(r.event.flip.flip)}</span>` : ""}`
        : r.verdict === "missing" ? `<span class="warn">⚠ ${esc(r.reason)}</span>` : `<span class="muted">✗ ${esc(r.reason)}</span>`;
      return `<tr data-r="${i}"><td>${hm(r.sched.tMid)}</td><td>${esc(r.sched.name)}</td><td><span class="tag p-${r.sched.priority}">${EC_PRIORITY_LABEL[r.sched.priority] || r.sched.priority}</span></td><td>${r.sched.minAperture != null ? r.sched.minAperture.toFixed(1) + "″" : "–"}</td><td>${r.ourTc != null ? hm(r.ourTc) : "–"}</td><td>${r.deltaMin != null && !r.planet.fixedEvents ? (r.deltaMin >= 0 ? "+" : "") + r.deltaMin.toFixed(1) : "–"}</td><td>${v}</td></tr>`;
    }).join("") || `<tr><td colspan="7" class="empty" style="text-align:center">No transits in the imported schedule tonight${Core.msFromJd(S.lists.schedule.last) < Core.msFromJd(S.plan.night.jd[0]) ? " – the schedule ends before this night; export a new one" : ""}.</td></tr>`;
  }

  function setupCanvas(cv, h) {
    const dpr = window.devicePixelRatio || 1, w = cv.clientWidth || 800;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.height = h + "px";
    const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); return { g, w, h };
  }
  function shadeNight(g, n, x, top, bottom, j0, j1) {
    for (let i = 0; i < n.n - 1; i++) {
      if (n.jd[i + 1] < j0 || n.jd[i] > j1) continue;
      const s = n.sunAlt[i];
      g.fillStyle = s <= S.cfg.night.sun_max_altitude_deg ? css("--dark") : s < 0 ? css("--twilight") : css("--panel2");
      g.fillRect(x(n.jd[i]), top, x(n.jd[i + 1]) - x(n.jd[i]) + 0.5, bottom - top);
    }
  }
  /** Grey veil over each forecast hour, opacity proportional to the model-mean cloud cover. */
  function shadeClouds(g, x, top, bottom, j0, j1) {
    if (!S.comb) return;
    const night = document.documentElement.classList.contains("night");
    g.fillStyle = night ? "#3a0000" : "#9aa3b5";
    for (const h of S.comb.hours) {
      if (h.jd + 1 / 24 < j0 || h.jd > j1 || h.mean < 5) continue;
      g.globalAlpha = (h.mean / 100) * (night ? 0.6 : 0.32);
      g.fillRect(x(Math.max(j0, h.jd - 1 / 48)), top, x(Math.min(j1, h.jd + 1 / 48)) - x(Math.max(j0, h.jd - 1 / 48)), bottom - top);
    }
    g.globalAlpha = 1;
  }
  function hourTicks(g, x, j0, j1, top, bottom, labelY) {
    g.strokeStyle = css("--line"); g.fillStyle = css("--muted"); g.font = "12px Segoe UI, system-ui, sans-serif"; g.textAlign = "center";
    const startMs = Math.ceil(Core.msFromJd(j0) / 3600000) * 3600000;
    const pxPerHour = x(j0 + 1 / 24) - x(j0), every = pxPerHour >= 44 ? 1 : pxPerHour >= 22 ? 2 : 3;
    let k = 0;
    for (let ms = startMs; Core.jdFromMs(ms) <= j1; ms += 3600000, k++) {
      const jd = Core.jdFromMs(ms), xx = x(jd);
      g.globalAlpha = 0.5; g.beginPath(); g.moveTo(xx, top); g.lineTo(xx, bottom); g.stroke(); g.globalAlpha = 1;
      if (k % every === 0) g.fillText(hm(jd + 1 / 86400), xx, labelY);
    }
  }
  function drawGantt() {
    const cv = $("ganttCanvas"), P = S.plan, n = P.night;
    const rows = [...P.events.slice(0, 12)].sort((a, b) => a.obsStart - b.obsStart);
    const H = Math.max(120, 40 + rows.length * 24 + 14);
    const { g, w, h } = setupCanvas(cv, H);
    g.fillStyle = css("--canvasbg"); g.fillRect(0, 0, w, h);
    S.ganttHits = [];
    if (!n.darkStart) return;
    const L = w < 600 ? 110 : 150, R = 12, top = 22, bottom = h - 6;
    const j0 = n.darkStart - 1 / 24, j1 = n.darkEnd + 1 / 24, x = (jd) => L + ((jd - j0) / (j1 - j0)) * (w - L - R);
    shadeNight(g, n, x, top, bottom, j0, j1);
    shadeClouds(g, x, top, bottom, j0, j1);
    // Moon-up strip
    g.fillStyle = css("--yellow"); g.globalAlpha = 0.35;
    for (let i = 0; i < n.n - 1; i++) if (n.moonAlt[i] > 0 && n.jd[i] >= j0 && n.jd[i] <= j1) g.fillRect(x(n.jd[i]), top, x(n.jd[i + 1]) - x(n.jd[i]) + 0.5, 3);
    g.globalAlpha = 1;
    hourTicks(g, x, j0, j1, top, bottom, 14);
    const planSet = new Set(P.schedule), rank = new Map(P.events.map((e, i) => [e, i + 1]));
    rows.forEach((e, k) => {
      const y = top + 8 + k * 24, bh = 14;
      g.fillStyle = e === S.sel ? css("--text") : css("--muted"); g.textAlign = "right"; g.font = (e === S.sel ? "600 " : "") + "13px Segoe UI, system-ui, sans-serif";
      g.fillText(`${rank.get(e)}. ${e.planet.name}`.slice(0, L < 150 ? 14 : 20), L - 8, y + 11);
      g.fillStyle = css("--accent"); g.globalAlpha = 0.25; g.fillRect(x(e.obsStart), y, x(e.obsEnd) - x(e.obsStart), bh);
      g.globalAlpha = 1; g.fillRect(x(e.pred.ingress), y, Math.max(2, x(e.pred.egress) - x(e.pred.ingress)), bh);
      g.strokeStyle = css("--yellow"); g.lineWidth = 1.5; g.setLineDash([4, 3]); g.strokeRect(x(e.protStart), y - 2, x(e.protEnd) - x(e.protStart), bh + 4); g.setLineDash([]);
      if (planSet.has(e)) { g.strokeStyle = css("--good"); g.lineWidth = 2.5; g.strokeRect(x(e.obsStart) - 1, y - 4, x(e.obsEnd) - x(e.obsStart) + 2, bh + 8); }
      if (e === S.sel) { g.strokeStyle = css("--text"); g.lineWidth = 1; g.setLineDash([3, 3]); g.strokeRect(2, y - 5, w - 4, bh + 10); g.setLineDash([]); }
      if (e.flip.flip) { const fx = x(e.flip.flip); g.fillStyle = e.flip.status === "in_transit" ? css("--orange") : css("--warn"); g.beginPath(); g.moveTo(fx, y + bh + 4); g.lineTo(fx - 5, y + bh + 10); g.lineTo(fx + 5, y + bh + 10); g.fill(); }
      S.ganttHits.push({ y0: y - 5, y1: y + bh + 10, e });
    });
    g.lineWidth = 1;
    nowLine(g, x, j0, j1, top - 8, bottom, true);
  }
  /** Vertical "now" marker, so the plan can be read at a glance at the scope. */
  function nowLine(g, x, j0, j1, top, bottom, label) {
    const now = Core.jdFromMs(nowMs()); if (now < j0 || now > j1) return;
    const xx = x(now); g.strokeStyle = css("--text"); g.lineWidth = 2; g.beginPath(); g.moveTo(xx, top); g.lineTo(xx, bottom); g.stroke(); g.lineWidth = 1;
    if (label) { g.fillStyle = css("--text"); g.font = "600 12px Segoe UI, system-ui, sans-serif"; g.textAlign = "left"; g.fillText("now", xx + 4, bottom - 4); }
  }

/*__VISUALS__*/
  function drawAltitude(e) {
    const cv = $("altCanvas"); if (!cv) return;
    const n = S.plan.night, tr = e.track;
    const { g, w, h } = setupCanvas(cv, chartH());
    g.fillStyle = css("--canvasbg"); g.fillRect(0, 0, w, h);
    const L = 34, R = 10, top = 10, bottom = h - 24;
    // sunset → sunrise (falls back to the dark hours ± 1 h)
    let a0 = 0, a1 = n.n - 1; while (a0 < n.n - 1 && n.sunAlt[a0] > 0) a0++; while (a1 > 0 && n.sunAlt[a1] > 0) a1--;
    const j0 = a0 < a1 ? n.jd[a0] : n.darkStart - 1 / 24, j1 = a0 < a1 ? n.jd[a1] : n.darkEnd + 1 / 24;
    const x = (jd) => L + ((jd - j0) / (j1 - j0)) * (w - L - R), y = (alt) => bottom - (Math.max(0, alt) / 90) * (bottom - top);
    shadeNight(g, n, x, top, bottom, j0, j1);
    shadeClouds(g, x, top, bottom, j0, j1);
    const nm = isNight();
    g.fillStyle = css("--accent"); g.globalAlpha = nm ? 0.1 : 0.18; g.fillRect(x(e.obsStart), top, x(e.obsEnd) - x(e.obsStart), bottom - top);
    g.globalAlpha = nm ? 0.2 : 0.35; g.fillRect(x(e.pred.ingress), top, x(e.pred.egress) - x(e.pred.ingress), bottom - top); g.globalAlpha = 1;
    g.strokeStyle = css("--yellow"); g.setLineDash([2, 3]);
    [e.protStart, e.protEnd].forEach((t) => { g.beginPath(); g.moveTo(x(t), top); g.lineTo(x(t), bottom); g.stroke(); });
    g.setLineDash([]);
    g.strokeStyle = css("--line"); g.fillStyle = css("--muted"); g.font = "12px Segoe UI, system-ui, sans-serif"; g.textAlign = "right";
    for (const a of [0, 30, 60, 90]) { g.globalAlpha = 0.6; g.beginPath(); g.moveTo(L, y(a)); g.lineTo(w - R, y(a)); g.stroke(); g.globalAlpha = 1; g.fillText(a + "°", L - 4, y(a) + 4); }
    hourTicks(g, x, j0, j1, top, bottom, h - 8);
    const i0 = Math.max(0, Core.indexOf(n, j0)), i1 = Math.min(n.n - 1, Core.indexOf(n, j1));
    const line = (arr, color, dash, width) => { g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash); g.beginPath(); for (let i = i0; i <= i1; i++) { const X = x(n.jd[i]), Y = y(arr(i)); i === i0 ? g.moveTo(X, Y) : g.lineTo(X, Y); } g.stroke(); g.setLineDash([]); g.lineWidth = 1; };
    line((i) => Core.horizonLimit(tr.az[i], S.cfg), css("--bad"), [6, 4], 1.5);
    line((i) => n.moonAlt[i], css("--muted"), [2, 4], 1.5);
    line((i) => tr.alt[i], css("--text"), [], 2.5);
    if (e.flip.meridian) { g.strokeStyle = css("--muted"); g.setLineDash([4, 4]); g.beginPath(); g.moveTo(x(e.flip.meridian), top); g.lineTo(x(e.flip.meridian), bottom); g.stroke(); g.setLineDash([]); }
    if (e.flip.flip) {
      g.fillStyle = css("--warn"); g.globalAlpha = 0.35; g.fillRect(x(e.flip.flip), top, Math.max(2, x(e.flip.flipLatest + S.cfg.mount.flip_duration_min / 1440) - x(e.flip.flip)), bottom - top); g.globalAlpha = 1;
      if (e.flip.bottomStart) { g.strokeStyle = css("--orange"); g.setLineDash([1, 3]); [e.flip.bottomStart, e.flip.bottomEnd].forEach((t) => { g.beginPath(); g.moveTo(x(t), top); g.lineTo(x(t), bottom); g.stroke(); }); g.setLineDash([]); }
    }
    if (e.flip.flip) { const fx = x(e.flip.flip); g.fillStyle = css("--warn"); g.beginPath(); g.moveTo(fx, bottom - 2); g.lineTo(fx - 6, bottom - 12); g.lineTo(fx + 6, bottom - 12); g.fill(); }
    nowLine(g, x, j0, j1, top, bottom, false);
    g.textAlign = "left"; g.fillStyle = css("--muted"); g.font = "12px Segoe UI, system-ui, sans-serif";
    g.fillText("— target   - - horizon   ··· Moon   ▒ observe / transit", L + 6, top + 13);
  }

  function renderDetail() {
    const e = S.sel, box = $("detail");
    $("chartCard").hidden = !e;
    if (!e) { stop3D(); box.innerHTML = `<div class="empty">Select a transit to see its charts and send it to NINA.</div>`; return; }
    const p = e.planet, pr = e.pred, inPlan = S.plan.schedule.includes(e);
    const raH = p.ra / 15, rah = Math.floor(raH), ram = Math.floor((raH - rah) * 60), ras = ((raH - rah) * 60 - ram) * 60;
    const dd = Math.abs(p.dec), dg = Math.floor(dd), dm = Math.floor((dd - dg) * 60), ds = ((dd - dg) * 60 - dm) * 60;
    const coord = `${String(rah).padStart(2, "0")}h ${String(ram).padStart(2, "0")}m ${ras.toFixed(1)}s  ${p.dec < 0 ? "−" : "+"}${dg}° ${String(dm).padStart(2, "0")}′ ${ds.toFixed(0)}″`;
    box.innerHTML = `
      <h3>${esc(p.name)} ${inPlan ? '<span class="tag plan">in plan</span>' : ""} ${badges(p, e)}</h3>
      <div class="muted">${esc(coord)} (J2000) · V ${p.vmag.toFixed(2)} · depth ${p.depthPpt.toFixed(1)} ppt</div>
      <div class="row actions">
        <button class="primary" id="btnFrame" title="Send the coordinates to NINA's Framing Assistant (F)">Frame in NINA</button>
        <button id="btnSlew" title="Slew the mount and plate-solve to centre (asks first)">Slew &amp; centre</button>
        <button id="btnSeqTarget" title="Set the target of NINA's loaded sequence (container #${S.app.seqIndex})">Set sequence target</button>
        <button id="btnCopy" title="Copy name, RA and Dec (degrees, J2000)">Copy coordinates</button>
      </div>
      <div class="kv">
        <div><b>${hm(pr.ingress)}–${hm(pr.egress)}</b><span>ingress – egress</span></div>
        <div><b>${hm(pr.tc)}</b><span>mid-transit ${pr.fromSchedule ? "(scheduler)" : `±${pr.sigmaMin.toFixed(1)} min`}</span></div>
        <div><b>${hm(e.obsStart)}–${hm(e.obsEnd)}</b><span>observe (${e.pre}+${e.post} min baseline)</span></div>
        <div><b>${pr.fromSchedule ? "–" : pr.staleness.toFixed(3)}</b><span>staleness (target &lt; 0.083)</span></div>
        <div><b>${e.snr.toFixed(0)}</b><span>predicted SNR</span></div>
        <div><b>${e.score.toFixed(1)}</b><span>score</span></div>
        <div><b>${e.minAlt.toFixed(0)}°</b><span>lowest altitude</span></div>
        <div><b>${e.moonUp ? e.moonSep.toFixed(0) + "°" : "Moon down"}</b><span>Moon separation</span></div>
        <div><b>${e.flip.status === "none" ? "none" : `${hm(e.flip.flip)}–${hm(e.flip.flipLatest + S.cfg.mount.flip_duration_min / 1440)}`}</b><span>meridian flip${e.flip.status === "in_transit" ? " (mid-transit)" : ""}</span></div>
        ${S.app.weather ? `<div title="${e.cloud ? esc(cloudTitle(e.cloud)) : "No forecast for this window yet"}"><b>${e.cloud ? `<span class="cl ${Core.cloudClass(e.cloud.mean)}">${Math.round(e.cloud.mean)}%</span>${e.cloud.nModels > 1 ? ` <small>±${Math.round(e.cloud.spread / 2)}</small>` : ""}` : "–"}</b><span>cloud (${e.cloud ? e.cloud.nModels + " model" + (e.cloud.nModels === 1 ? "" : "s") : "no forecast"})</span></div>` : ""}
      </div>
      ${logPanel(e)}
      ${e.warnings.length ? `<ul class="warns">${e.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
      <div class="hint chartjump">Charts for this transit are <a href="#chartCard">below the table</a>.</div>
      ${afterNight(e)}
      ${predTable(e)}
      <div class="row">
        <a href="https://exoplanetarchive.ipac.caltech.edu/overview/${encodeURIComponent(p.host || p.name)}" target="_blank" rel="noopener">Archive page ↗</a>
      </div>
      <div class="hint" style="margin-top:8px">${pr.fromSchedule ? "Times from the ExoClock scheduler" : `Epoch ${pr.epoch} from the ${Core.SOURCE_NAMES[p.ephemSource || "nasa"]} reference`} · duration ${pr.durMin.toFixed(0)} min · noise ${e.noise.toFixed(2)} ppt/min</div>`;
    wireLogPanel(e); wireAfterNight(e);
    $("btnFrame").onclick = () => ninaFrame(e, false);
    $("btnSlew").onclick = () => ninaFrame(e, true);
    $("btnSeqTarget").onclick = () => ninaSetTarget(e);
    $("btnCopy").onclick = () => { navigator.clipboard?.writeText(`${p.name}\t${p.ra.toFixed(5)}\t${p.dec.toFixed(5)}`).then(() => toast("Copied name, RA and Dec (degrees, J2000).")).catch(() => toast("Clipboard not available.")); };
    requestAnimationFrame(() => drawAltChart(e));
  }
  function logPanel(e) {
    const it = logFor(e) || {}, d = lastObservedDays(e.planet, e.pred.tc);
    return `<div class="logpanel"><div class="row" style="margin-top:0"><b>Log</b>
      ${Object.entries(LOG_STATUS).map(([k, v]) => `<button class="seg ${it.status === k ? "on" : ""}" data-st="${k}" aria-pressed="${it.status === k}">${v}</button>`).join("")}
      <label class="chk"><input type="checkbox" id="logAavso" ${it.aavso ? "checked" : ""}> AAVSO</label>
      <label class="chk"><input type="checkbox" id="logExo" ${it.exoclock ? "checked" : ""}> ExoClock</label></div>
      <input id="logNote" placeholder="Note (e.g. clouds after egress, timing ±0.6 min)" value="${esc(it.note || "")}">
      ${d != null ? `<div class="hint">You logged another transit of this planet ${Math.abs(d)} days ${d >= 0 ? "earlier" : "later"}.</div>` : ""}</div>`;
  }
  function wireLogPanel(e) {
    const box = document.querySelector("#detail .logpanel"); if (!box) return;
    box.querySelectorAll("button[data-st]").forEach((b) => (b.onclick = () => { const cur = (logFor(e) || {}).status; logSet(e, { status: cur === b.dataset.st ? null : b.dataset.st }); renderNight(); }));
    $("logAavso").onchange = () => { logSet(e, { aavso: $("logAavso").checked }); renderNight(); };
    $("logExo").onchange = () => { logSet(e, { exoclock: $("logExo").checked }); renderNight(); };
    $("logNote").onchange = () => { logSet(e, { note: $("logNote").value.trim() }); renderNight(); };
  }
  function predTable(e) {
    const src = e.planet.ephemSource || "nasa";
    if (e.pred.fromSchedule) return `<div class="hint">Not in the NASA catalogue – planned from the ExoClock scheduler's times (rounded to the minute; no uncertainty published).</div>`;
    if (!e.alts || !e.alts.length) return listsLoaded() ? `<div class="hint">Ephemeris: ${Core.SOURCE_NAMES[src]} (no other source for this planet).</div>` : "";
    const row = (name, tc, sg, d, used) => `<tr><td>${name}${used ? " <b>(used)</b>" : ""}</td><td>${hm(tc)}</td><td>${sg == null ? "–" : "±" + sg.toFixed(1)}</td><td>${d == null ? "–" : (d >= 0 ? "+" : "") + d.toFixed(1)}</td></tr>`;
    return `<table class="preds"><thead><tr><th>Ephemeris</th><th>Mid-transit</th><th>1σ min</th><th>Δ min</th></tr></thead><tbody>
      ${row(Core.SOURCE_NAMES[src], e.pred.tc, e.pred.sigmaMin, null, true)}${e.alts.map((a) => row(Core.SOURCE_NAMES[a.source], a.tc, a.sigmaMin, a.deltaMin, false)).join("")}</tbody></table>`;
  }
  function select(e) { S.sel = e; const i = S.plan.events.indexOf(e); renderNight(); const tr = $("rankTable").querySelector(`tr[data-i="${i}"]`); tr?.scrollIntoView({ block: "nearest" }); }

  // ------------------------------------------------------------------ exports
  function planJSON() {
    const P = S.plan, n = P.night;
    return JSON.stringify({ generated_utc: new Date().toISOString(), app: "transit-planner", site: S.cfg.site, night: S.date,
      dark_start_utc: Core.isoUTC(n.darkStart), dark_end_utc: Core.isoUTC(n.darkEnd), catalogue: S.catMeta,
      events: P.events.map((e) => ({ ...Core.eventToJSON(e), cloud_mean_pct: e.cloud ? Math.round(e.cloud.mean) : null, cloud_model_spread_pct: e.cloud ? Math.round(e.cloud.spread) : null, log_status: (logFor(e) || {}).status || null })), schedule: P.schedule.map((e) => e.planet.name), rejected: P.rejected }, null, 2);
  }
  function planCSV() {
    const cols = ["planet", "vmag", "depth_ppt", "obs_start_utc", "ingress_utc", "tc_utc", "egress_utc", "obs_end_utc", "tc_sigma_min", "staleness", "snr", "min_alt_deg", "score", "ra_deg", "dec_deg"];
    const rows = S.plan.events.map(Core.eventToJSON).map((o) => cols.map((c) => (typeof o[c] === "string" && o[c].includes(",") ? `"${o[c]}"` : o[c])).join(","));
    return [cols.join(","), ...rows].join("\n");
  }

  // ------------------------------------------------------------------ week
  async function planWeek() {
    if (!siteReady() || !S.planets.length) { toast("Set your site and load a catalogue first."); $("weekTable").querySelector("tbody").innerHTML = `<tr><td colspan="9" class="empty" style="text-align:center">Set your site and load a catalogue first – see the <button data-go="tonight">Night plan</button> tab.</td></tr>`; return; }
    S.weekFor = S.date + "|" + $("weekNights").value + "|" + S.weekCache.size;
    const nNights = +$("weekNights").value, tb = $("weekTable").querySelector("tbody"), prog = $("weekProg");
    $("btnWeek").disabled = true; prog.classList.add("on"); tb.innerHTML = "";
    const rows = [];
    for (let k = 0; k < nNights; k++) {
      const d = Core.addDays(S.date, k);
      const key = d + JSON.stringify(S.cfg) + S.planets.length;
      let P = S.weekCache.get(key);
      if (!P) { await new Promise((r) => setTimeout(r, 0)); P = Core.planNight(S.planets, d, S.cfg); S.weekCache.set(key, P); }
      annotateClouds(P);
      prog.firstElementChild.style.width = `${(100 * (k + 1)) / nNights}%`;
      const value = P.schedule.reduce((a, e) => a + e.score, 0);
      // Expected value: each planned transit's score × the chance its window is clear (1 − mean cloud).
      const expected = P.nightCloud ? P.schedule.reduce((a, e) => a + e.score * (1 - (e.cloud ? e.cloud.mean : P.nightCloud.mean) / 100), 0) : null;
      rows.push({ d, P, value, expected, rank: expected ?? value });
    }
    const best = Math.max(...rows.map((r) => r.rank));
    tb.innerHTML = rows.map(({ d, P, value }) => {
      const n = P.night, b = P.events[0];
      const dayName = new Date(d + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" });
      const isBest = rows.find((r) => r.d === d).rank === best && best > 0;
      const ex = rows.find((r) => r.d === d).expected;
      return `<tr data-d="${d}" class="${P.events.length ? "" : "zero"}" title="Open the plan for ${dayName}"><td>${dayName}</td><td>${n.darkStart ? ((n.darkEnd - n.darkStart) * 24).toFixed(1) : "0"}</td><td class="moontd">${nightMoon(n).html}</td><td>${P.events.length}</td><td>${b ? esc(b.planet.name) + " " + badges(b.planet) : "–"}</td><td>${b ? b.score.toFixed(1) : "–"}</td><td style="text-align:left;white-space:normal">${P.schedule.map((e) => `${hm(e.obsStart)} ${esc(e.planet.name)}`).join(" · ") || "–"}</td><td class="wx">${cloudCell(P.nightCloud)}</td><td class="valcell ${isBest ? "best" : ""}"><span class="vbar" style="width:${best > 0 ? Math.round((70 * (ex ?? value)) / Math.max(best, value)) : 0}px"></span>${ex != null ? `${ex.toFixed(0)} <small class="muted">of ${value.toFixed(0)}</small>` : value.toFixed(0)}${isBest ? " ★" : ""}</td><td class="open">Open ›</td></tr>`;
    }).join("");
    prog.classList.remove("on"); $("btnWeek").disabled = false;
    S.weekFor = S.date + "|" + nNights + "|" + S.weekCache.size;
  }

  // ------------------------------------------------------------------ settings
  const FIELDS = [
    ["Site", [["site.name", "Name", "text"], ["site.latitude", "Latitude (° N)", "number", 0.0001], ["site.longitude", "Longitude (° E, west negative)", "number", 0.0001], ["site.elevation_m", "Elevation (m)", "number", 1], ["site.timezone", "Time zone", "text"]]],
    ["Horizon", [["horizon.min_altitude_deg", "Minimum altitude, all directions (°)", "number", 1], ["horizon.mask", "Obstructions: one “azimuth altitude” pair per line (optional)", "mask"]]],
    ["Night & transit", [["night.sun_max_altitude_deg", "Dark when Sun below (°)", "select", [-12, -15, -18]], ["transit.baseline_ideal_min", "Ideal baseline each side (min)", "number", 5], ["transit.baseline_min_min", "Minimum baseline each side (min)", "number", 5], ["moon.min_separation_deg", "Minimum Moon separation (°)", "number", 1]]],
    ["Mount (meridian flip)", [["mount.flip_minutes_after_meridian_min", "Flip from (min after meridian)", "number", 1], ["mount.flip_minutes_after_meridian_max", "Must flip by (min after meridian)", "number", 1], ["mount.flip_duration_min", "Flip + recentre takes (min)", "number", 1], ["transit.flip_guard_min", "Keep flip this far from transit (min)", "number", 1],
      ["mount.allow_flip_in_transit", "Allow flip during the flat bottom of a transit", "bool"], ["mount.flip_bottom_margin_min", "…keep this much flat bottom each side (min)", "number", 1], ["mount.flip_in_transit_penalty", "…score multiplier for those", "number", 0.05]]],
    ["Photometry (calibrate after first transit)", [["photometry.aperture_cm", "Aperture (cm)", "number", 0.1], ["photometry.ref_vmag", "Reference V mag", "number", 0.1], ["photometry.ref_ppt_per_min", "Noise at reference mag (ppt/min)", "number", 0.1], ["photometry.noise_floor_ppt_per_min", "Systematics floor (ppt/min)", "number", 0.1], ["photometry.min_transit_snr", "Minimum transit SNR", "number", 1], ["photometry.vmag_bright_limit", "Brightest host V", "number", 0.1], ["photometry.vmag_faint_limit", "Faintest host V", "number", 0.1]]],
    ["Project targets", [["projects.ephemeris_order", "Ephemeris to use", "order"], ["projects.exoclock_weight.alert", "Weight: ExoClock Alert", "number", 0.1], ["projects.exoclock_weight.high", "Weight: ExoClock High", "number", 0.1], ["projects.exoclock_weight.medium", "Weight: ExoClock Medium", "number", 0.1], ["projects.exoclock_weight.low", "Weight: ExoClock Low", "number", 0.1], ["projects.exoclock_weight.ttv", "Weight: ExoClock TTVs", "number", 0.1], ["projects.epw_weight", "Weight: Exoplanet Watch only", "number", 0.1], ["projects.none_weight", "Weight: neither list", "number", 0.1]]],
    ["Cloud forecast", [["app.weather", "Use cloud forecast (sends your site, rounded to ~1 km, to Open-Meteo)", "bool"]]],
    ["Reduction (EXOTIC on the Mac)", [["app.aavsoCode", "AAVSO observer code", "text"], ["app.aavsoFilter", "AAVSO filter code", "text"], ["app.exoticDir", "Data folder base", "text"], ["app.binning", "Binning", "text"], ["app.imageScale", "Image scale (″/px)", "text"], ["app.exposure", "Exposure (s)", "text"]]],
    ["NINA & catalogue", [["app.ninaHost", "NINA host", "text"], ["app.ninaPort", "NINA Advanced API port", "number", 1], ["app.seqIndex", "Sequence target container index", "number", 1], ["app.mirrorURL", "Catalogue mirror URL", "text"], ["app.epwMirrorURL", "Exoplanet Watch mirror URL", "text"]]],
  ];
  const HELP = {
    "site.latitude": "Decimal degrees, north positive (e.g. 51.5 for London)",
    "site.longitude": "Decimal degrees, east positive – west of Greenwich is negative (e.g. -0.1)",
    "site.timezone": "IANA name, e.g. Europe/London – times in the app are shown in this zone",
    "horizon.min_altitude_deg": "Targets must stay above this altitude for the whole observation",
    "horizon.mask": "Raise the limit where trees or houses block the view. Import from NINA fills this from your horizon file",
    "night.sun_max_altitude_deg": "-12 nautical, -15, or -18 astronomical darkness",
    "transit.baseline_ideal_min": "Out-of-transit time wanted before ingress and after egress",
    "transit.baseline_min_min": "Transits with less baseline than this either side are left out",
    "mount.flip_minutes_after_meridian_min": "NINA's 'Minutes after meridian' – earliest the flip can happen",
    "mount.flip_minutes_after_meridian_max": "NINA's 'Max. minutes after meridian' – latest the flip can happen",
    "mount.flip_duration_min": "Time lost to the flip, plate solve and re-centre",
    "transit.flip_guard_min": "Don't allow a flip within this many minutes of ingress or egress",
    "mount.allow_flip_in_transit": "Allow a flip between 2nd and 3rd contact – reduce the two halves separately",
    "photometry.ref_ppt_per_min": "Your measured scatter at the reference magnitude – calibrate from your first light curve",
    "photometry.min_transit_snr": "Transits predicted below this signal-to-noise are left out",
    "projects.ephemeris_order": "Which source's prediction to use when several have the planet",
    "app.aavsoFilter": "From aavso.org/filters – e.g. TR for an Optolong R (tri-colour red), CV/CR for photometric V/R",
    "app.exoticDir": "Folder on the Mac where you copy each night's data; inits.json points to <base>/<planet>/<date>/lights, flats, darks, biases",
    "app.imageScale": "Arc-seconds per pixel (from a plate solve)",
    "app.seqIndex": "Which target container in the loaded NINA sequence 'Set sequence target' fills (0 = first)",
  };
  const PLACEHOLDER = { "site.latitude": "e.g. 51.5", "site.longitude": "e.g. -0.1", "site.timezone": "Europe/London" };
  const ORDERS = [["exoclock,epw,nasa", "ExoClock → Exoplanet Watch → NASA"], ["epw,exoclock,nasa", "Exoplanet Watch → ExoClock → NASA"], ["nasa", "NASA Archive only"]];
  const getPath = (o, p) => p.split(".").reduce((a, k) => a?.[k], o);
  const setPath = (o, p, v) => { const ks = p.split("."); const last = ks.pop(); ks.reduce((a, k) => (a[k] ??= {}), o)[last] = v; };
  const root = () => JSON.parse(JSON.stringify({ ...S.cfg, app: S.app }));
  function renderSettings() {
    const r = root();
    setDirty(false);
    $("settingsForm").innerHTML = FIELDS.map(([title, fs]) => `<fieldset><legend>${title}</legend>${fs.map(([path, label, type, extra]) => {
      const v = getPath(r, path), id = "f_" + path.replace(/\./g, "_"), help = HELP[path] ? ` title="${esc(HELP[path])}"` : "";
      const lab = (cls = "") => `<label${cls}${help}>`;
      if (type === "mask") return `${lab(' class="wide"')}${label}<textarea id="${id}" placeholder="e.g.\n90 45\n180 30">${(v || []).map((p) => p.join(" ")).join("\n")}</textarea></label>`;
      if (type === "order") return `${lab()}${label}<select id="${id}">${ORDERS.map(([k, t]) => `<option value="${k}" ${k === (v || []).join(",") ? "selected" : ""}>${t}</option>`).join("")}</select></label>`;
      if (type === "bool") return `${lab()}${label}<select id="${id}"><option value="1" ${v ? "selected" : ""}>Yes</option><option value="0" ${!v ? "selected" : ""}>No</option></select></label>`;
      if (type === "select") return `${lab()}${label}<select id="${id}">${extra.map((o) => `<option ${o === v ? "selected" : ""}>${o}</option>`).join("")}</select></label>`;
      return `${lab()}${label}<input id="${id}" type="${type}" ${extra ? `step="${extra}"` : ""} ${PLACEHOLDER[path] ? `placeholder="${PLACEHOLDER[path]}"` : ""} value="${esc(v ?? "")}"></label>`;
    }).join("")}</fieldset>`).join("");
  }
  function setDirty(on) { S.dirty = on; const b = $("btnSave"); b.classList.toggle("dirty", on); b.textContent = on ? "Save changes" : "Save"; }
  function saveSettings() {
    const r = root(); let bad = null;
    for (const [, fs] of FIELDS) for (const [path, label, type] of fs) {
      const el = $("f_" + path.replace(/\./g, "_")); let v = el.value.trim();
      if (type === "number" || type === "select") { v = v === "" ? null : Number(v); if (v != null && !Number.isFinite(v)) bad = label; }
      if (type === "order") v = v.split(",");
      if (type === "bool") v = v === "1";
      if (type === "mask") { v = v.split(/\n|;/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(/[\s,:]+/).map(Number)); if (v.some((p) => p.length !== 2 || p.some((x) => !Number.isFinite(x)))) bad = label; }
      setPath(r, path, v);
    }
    if (bad) { toast(`Check “${esc(bad)}”.`, 5000); return false; }
    if (r.site.latitude != null && (r.site.latitude < -90 || r.site.latitude > 90)) { toast("Latitude must be between −90 and 90."); return false; }
    try { Intl.DateTimeFormat("en-GB", { timeZone: r.site.timezone }); } catch { toast("Unknown time zone – use a name like Europe/London."); return false; }
    S.app = r.app; delete r.app; S.cfg = Core.mergeConfig(Core.DEFAULTS, r);
    store.set("cfg", S.cfg); store.set("app", S.app); S.weekCache.clear();
    setDirty(false); renderCatalog(); rebuildComb(); applyLists();
    if (S.app.weather) fetchWeather(false); else setWxStatus("");
    toast(!siteReady() ? "Settings saved – enter your latitude and longitude to plan." : !S.planets.length ? 'Settings saved. Next: <b>load the planet catalogue</b> on the Catalogue tab.' : "Settings saved – the plan has been updated.", 5000); return true;
  }

  // ------------------------------------------------------------------ NINA
  function ninaURL(path, params = {}) {
    const q = new URLSearchParams(); for (const [k, v] of Object.entries(params)) if (v !== "" && v != null) q.set(k, v);
    const qs = q.toString(); return `http://${S.app.ninaHost || "localhost"}:${S.app.ninaPort || 1888}/v2/api${path}${qs ? "?" + qs : ""}`;
  }
  function setNinaPill(state, text) { $("ninaDot").className = "dot" + (state === "ok" ? " live" : state === "bad" ? " bad" : state === "blind" ? " demo" : ""); $("ninaText").textContent = text; }
  async function ninaTest(quiet) {
    try {
      const j = await (await fetch(ninaURL("/version"), { cache: "no-store" })).json();
      S.nina = { mode: "cors", version: j.Response ?? "" }; setNinaPill("ok", `NINA: connected (API ${S.nina.version})`); return true;
    } catch {
      try { await fetch(ninaURL("/version"), { mode: "no-cors", cache: "no-store" }); S.nina = { mode: "blind" }; setNinaPill("blind", "NINA: reachable, replies blocked"); if (!quiet) toast("NINA answered, but the browser can't read its replies. Commands will still be sent; importing settings needs the single-file version.", 8000); return true; }
      catch { S.nina = { mode: null }; setNinaPill("bad", "NINA: not reachable"); if (!quiet) toast(`Can't reach NINA at ${esc(S.app.ninaHost)}:${S.app.ninaPort}. Is NINA running with the Advanced API plugin enabled?`, 8000); return false; }
    }
  }
  async function ninaCall(path, params) {
    if (!S.nina.mode && !(await ninaTest())) return null;
    if (S.nina.mode === "blind") { await fetch(ninaURL(path, params), { mode: "no-cors", cache: "no-store" }); return { Success: true, blind: true }; }
    const j = await (await fetch(ninaURL(path, params), { cache: "no-store" })).json();
    if (!j.Success) throw new Error(j.Error || "NINA refused the request");
    return j;
  }
  async function ninaFrame(e, slew) {
    const p = e.planet;
    try {
      if (slew && !(await confirmDlg(`Slew the mount to <b>${esc(p.name)}</b> and centre it with a plate solve?`))) return;
      if (!(await ninaCall("/framing/set-coordinates", { RAangle: p.ra, DecAngle: p.dec }))) return;
      if (slew) { await ninaCall("/framing/slew", { slew_option: "Center" }); toast(`Slewing to ${esc(p.name)} and centring…`); }
      else toast(`${esc(p.name)} sent to NINA's Framing Assistant.`);
    } catch (err) { toast(`NINA: ${esc(err.message)}. The Framing Assistant must have been opened once this session.`, 8000); }
  }
  async function ninaSetTarget(e) {
    const p = e.planet;
    try {
      if (await ninaCall("/sequence/set-target", { name: p.name, ra: p.ra, dec: p.dec, rotation: 0, index: S.app.seqIndex })) toast(`Sequence target #${S.app.seqIndex} set to ${esc(p.name)}.`);
    } catch (err) { toast(`NINA: ${esc(err.message)}. Load a sequence with a target container in NINA first.`, 8000); }
  }
  async function ninaImport() {
    if (!(await ninaTest())) return;
    if (S.nina.mode !== "cors") { toast("The browser can't read NINA's replies here, so settings can't be imported. Use the single-file version or enter them by hand.", 8000); return; }
    try {
      const prof = (await ninaCall("/profile/show", { active: true })).Response;
      const a = prof.AstrometrySettings || {}, m = prof.MeridianFlipSettings || {};
      const changes = [];
      if (Number.isFinite(a.Latitude) && Number.isFinite(a.Longitude)) { S.cfg.site.latitude = a.Latitude; S.cfg.site.longitude = a.Longitude; changes.push(`site ${a.Latitude.toFixed(3)}, ${a.Longitude.toFixed(3)}`); }
      if (Number.isFinite(a.Elevation)) S.cfg.site.elevation_m = a.Elevation;
      if (Number.isFinite(m.MinutesAfterMeridian)) { S.cfg.mount.flip_minutes_after_meridian_min = m.MinutesAfterMeridian; changes.push(`flip ${m.MinutesAfterMeridian}–${m.MaxMinutesAfterMeridian} min`); }
      if (Number.isFinite(m.MaxMinutesAfterMeridian)) S.cfg.mount.flip_minutes_after_meridian_max = m.MaxMinutesAfterMeridian;
      try {
        const hz = (await ninaCall("/profile/horizon")).Response;
        if (hz && hz.Azimuths && hz.Azimuths.length) {
          const step = Math.max(1, Math.ceil(hz.Azimuths.length / 72));
          S.cfg.horizon.mask = hz.Azimuths.filter((_, i) => i % step === 0).map((az, i) => [Math.round(az * 10) / 10, Math.round(hz.Altitudes[i * step] * 10) / 10]);
          changes.push(`horizon (${S.cfg.horizon.mask.length} points)`);
        }
      } catch { /* no horizon file in profile */ }
      store.set("cfg", S.cfg); S.weekCache.clear(); renderSettings(); renderCatalog(); replan(); renderLists();
      toast(changes.length ? `Imported from NINA: ${changes.join(", ")}.` : "NINA's profile had nothing to import.", 6000);
    } catch (err) { toast(`Couldn't read NINA's profile: ${esc(err.message)}`, 7000); }
  }

  // ------------------------------------------------------------------ wiring
  const TABS = ["tonight", "week", "catalog", "log", "settings", "help"];
  function showTab(t) {
    const was = document.querySelector("nav button.active")?.dataset.tab;
    if (was === "settings" && t !== "settings" && S.dirty) toast("Your settings changes aren't saved yet – go back to <b>Settings</b> and press <b>Save changes</b>.", 7000);
    document.querySelectorAll("nav button").forEach((b) => { b.classList.toggle("active", b.dataset.tab === t); b.setAttribute("aria-current", b.dataset.tab === t ? "page" : "false"); });
    document.querySelectorAll("main section").forEach((s) => s.classList.toggle("active", s.id === "tab-" + t));
    if (t === "settings" && !S.dirty) renderSettings();
    if (t === "log") renderLog();
    if (t === "week" && siteReady() && S.planets.length && !$("btnWeek").disabled && S.weekFor !== S.date + "|" + $("weekNights").value + "|" + S.weekCache.size) planWeek();
    if (t === "tonight") requestAnimationFrame(() => S.plan && (drawGantt(), S.sel && drawAltChart(S.sel)));
  }
  function setNightMode(on) { document.documentElement.classList.toggle("night", on); store.set("night", on); $("btnNight").setAttribute("aria-pressed", on); if (S.plan) { drawGantt(); T3.key = null; if (S.sel) drawAltChart(S.sel); } updateHeaderSky(); }

  function init() {
    S.sessAlerts = store.get("sessAlerts", false);
    $("btnSession").onclick = openSession; $("sessClose").onclick = closeSession; $("sessAlerts").onclick = toggleAlerts;
    $("sessFull").onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $("session").requestFullscreen?.()).catch?.(() => {});
    $("sessPick").onchange = () => { S.sessPick = $("sessPick").value; renderSession(false); };
    document.querySelectorAll(".wxprompt button[data-wx]").forEach((b) => (b.onclick = () => (b.dataset.wx === "on" ? enableWeather() : (store.set("wxDismissed", true), setWxStatus()))));
    $("findForm").onsubmit = (ev) => { ev.preventDefault(); searchPlanet(); };
    $("findNights").onchange = () => $("findInput").value.trim() && searchPlanet();
    $("findInput").addEventListener("focus", () => { if ($("findList").options.length !== S.planets.length) $("findList").innerHTML = S.planets.map((p) => `<option value="${esc(p.name)}">`).join(""); });
    $("findResult").onclick = (ev) => {
      const tr = ev.target.closest("tr[data-f]"); if (!tr) return;
      const x = S.findRows[+tr.dataset.f]; if (!x || !x.event) { toast(x ? esc(x.reason) : ""); return; }
      const key = Core.logKey(x.event.planet.name, x.event.pred.tc);
      if (S.cfg.projects.show !== "all" && !x.event.planet.wanted && listsLoaded()) { $("showFilter").value = "all"; $("showFilter").dispatchEvent(new Event("change")); }
      setDate(x.date); showTab("tonight");
      const e = S.plan.events.find((y) => Core.logKey(y.planet.name, y.pred.tc) === key);
      if (e) select(e); else toast("That transit isn't in the night's list with the current filter.", 6000);
    };
    rebuildComb();
    $("btnWx").onclick = $("btnWxWeek").onclick = () => (S.app.weather ? fetchWeather(true) : (showTab("settings"), toast("Turn on <b>Use cloud forecast</b> under <b>Cloud forecast</b>, then Save.", 6000)));
    $("btnLogJSON").onclick = () => download("transit-planner-log.json", JSON.stringify({ app: "transit-planner", exported: new Date().toISOString(), log: S.log }, null, 2), "application/json");
    $("btnLogCSV").onclick = () => download("transit-planner-log.csv", logCSV(), "text/csv");
    $("btnLogImport").onclick = () => $("fileLog").click();
    $("fileLog").onchange = (ev) => { const f = ev.target.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => importLog(String(rd.result)); rd.readAsText(f); ev.target.value = ""; };
    $("logTable").querySelector("tbody").onclick = async (ev) => {
      const del = ev.target.closest("button[data-del]");
      if (del) { if (await confirmDlg("Delete this log entry?")) { S.log = S.log.filter((x) => x.key !== del.dataset.del); store.set("log", S.log); renderLog(); if (S.plan) renderNight(); } return; }
      const go = ev.target.closest("button[data-go]"); if (go) { showTab(go.dataset.go); return; }
      const tr = ev.target.closest("tr[data-k]"); if (!tr) return;
      const it = S.log.find((x) => x.key === tr.dataset.k); if (!it) return;
      setDate(it.night); showTab("tonight");
      const e = S.plan && S.plan.events.find((x) => Core.logKey(x.planet.name, x.pred.tc) === it.key);
      if (e) select(e); else toast(`${esc(it.planet)} isn't in that night's plan with the current filters and settings.`, 6000);
    };
    document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
    $("btnNight").onclick = () => setNightMode(!document.documentElement.classList.contains("night"));
    $("btnNight").setAttribute("aria-pressed", document.documentElement.classList.contains("night"));
    $("nightDate").onchange = () => $("nightDate").value && setDate($("nightDate").value);
    $("btnPrev").onclick = () => setDate(Core.addDays(S.date, -1));
    $("btnNext").onclick = () => setDate(Core.addDays(S.date, 1));
    $("btnToday").onclick = () => setDate(defaultDate());
    $("catPill").onclick = () => showTab("catalog");
    $("ninaPill").onclick = () => ninaTest(false);
    $("btnFetchMirror").onclick = () => fetchCatalog([[S.app.mirrorURL, "NASA Archive (weekly copy)"], [nasaURL(), "NASA Exoplanet Archive"]]);
    $("btnFetchNasa").onclick = () => fetchCatalog([[nasaURL(), "NASA Exoplanet Archive"]]);
    $("btnImport").onclick = () => $("fileCSV").click();
    $("fileCSV").onchange = (ev) => ev.target.files[0] && importFile(ev.target.files[0]);
    $("btnDemo").onclick = () => { loadCatalogText(Core.demoCatalog(), { source: "demo", demo: true, date: Date.now() }, false); showTab("tonight"); };
    const drop = $("drop");
    drop.ondragover = (ev) => { ev.preventDefault(); drop.classList.add("over"); };
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = (ev) => { ev.preventDefault(); drop.classList.remove("over"); const f = ev.dataTransfer.files[0]; if (f) importFile(f); };
    $("btnSave").onclick = saveSettings;
    $("settingsForm").addEventListener("input", () => S.dirty || setDirty(true));
    $("settingsForm").addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.tagName === "INPUT") { ev.preventDefault(); saveSettings(); } });
    $("toast").onclick = () => ($("toast").style.display = "none");
    // buttons inside rendered empty states
    document.querySelector("main").addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-go],button[data-filter]"); if (!b || b.closest("#needSetup,#listsTip")) return;
      if (b.dataset.go) showTab(b.dataset.go);
      if (b.dataset.filter) { $("showFilter").value = b.dataset.filter; $("showFilter").dispatchEvent(new Event("change")); }
    });
    $("btnEcImport").onclick = () => $("fileEC").click();
    $("fileEC").onchange = (ev) => { const f = ev.target.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => importExoClock(String(rd.result), "file " + f.name); rd.readAsText(f); ev.target.value = ""; };
    $("btnEcPaste").onclick = () => { $("pasteText").value = ""; $("dlgPaste").showModal(); };
    $("btnPasteNo").onclick = () => $("dlgPaste").close();
    $("btnPasteOk").onclick = () => { const t = $("pasteText").value; $("dlgPaste").close(); if (t.trim()) importExoClock(t, "pasted table"); };
    $("btnEcClear").onclick = async () => { if (!(await confirmDlg("Clear the ExoClock target list? You'll need to import it again."))) return; S.lists.exoclock = null; try { localStorage.removeItem("tp.list.exoclock"); } catch {} applyLists(); };
    $("btnSchImport").onclick = () => $("fileSCH").click();
    $("fileSCH").onchange = (ev) => { const f = ev.target.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => importSchedule(String(rd.result), "file " + f.name); rd.readAsText(f); ev.target.value = ""; };
    $("btnSchClear").onclick = async () => { if (!(await confirmDlg("Clear the imported ExoClock schedule?"))) return; S.lists.schedule = null; try { localStorage.removeItem("tp.list.schedule"); } catch {} applyLists(); };
    $("recTable").querySelector("tbody").onclick = (ev) => { const tr = ev.target.closest("tr[data-r]"); if (!tr) return; const r = S.plan.reconcile[+tr.dataset.r]; if (r.event) select(r.event); else toast(esc(r.reason)); };
    $("btnEpwMirror").onclick = () => fetchEPW([[S.app.epwMirrorURL, "Exoplanet Watch (weekly copy)"], [S.app.epwURL, "Exoplanet Watch"]]);
    $("btnEpwFetch").onclick = () => fetchEPW([[S.app.epwURL, "Exoplanet Watch"]]);
    $("btnEpwImport").onclick = () => $("fileEPW").click();
    $("fileEPW").onchange = (ev) => { const f = ev.target.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => importEPW(String(rd.result), "file " + f.name); rd.readAsText(f); ev.target.value = ""; };
    $("btnEpwClear").onclick = async () => { if (!(await confirmDlg("Clear the Exoplanet Watch list?"))) return; S.lists.epw = null; try { localStorage.removeItem("tp.list.epw"); } catch {} applyLists(); };
    // One filter shared by the Night plan and Week ahead.
    const setFilter = (v) => {
      S.cfg.projects.show = v; store.set("cfg", S.cfg); S.weekCache.clear();
      $("showFilter").value = $("weekFilter").value = v; $("calGrid").innerHTML = ""; replan();
      if ($("tab-week").classList.contains("active")) planWeek();
    };
    $("showFilter").onchange = () => setFilter($("showFilter").value);
    $("weekFilter").onchange = () => setFilter($("weekFilter").value);
    $("listsTip").onclick = (ev) => ev.target.closest("button[data-go]") && showTab("catalog");
    $("btnNinaImport").onclick = ninaImport;
    $("btnWeek").onclick = planWeek;
    $("btnCal").onclick = buildCalendar;
    wireChartCard();
    $("calGrid").onclick = (ev) => { const c = ev.target.closest("button[data-d]"); if (c) { setDate(c.dataset.d); showTab("tonight"); } };
    $("btnExportJSON").onclick = () => S.plan && download(`transit-plan-${S.date}.json`, planJSON(), "application/json");
    $("btnExportCSV").onclick = () => S.plan && download(`transit-plan-${S.date}.csv`, planCSV(), "text/csv");
    $("ganttCanvas").onmousemove = (ev) => { const r = ev.target.getBoundingClientRect(), y = ev.clientY - r.top; ev.target.style.cursor = S.ganttHits.some((h) => y >= h.y0 && y <= h.y1) ? "pointer" : "default"; };
    $("rankTable").querySelector("tbody").onclick = (ev) => { const tr = ev.target.closest("tr[data-i]"); if (tr) select(S.plan.events[+tr.dataset.i]); };
    $("weekTable").querySelector("tbody").onclick = (ev) => { const tr = ev.target.closest("tr[data-d]"); if (tr) { setDate(tr.dataset.d); showTab("tonight"); } };
    $("ganttCanvas").onclick = (ev) => { const r = ev.target.getBoundingClientRect(), y = ev.clientY - r.top; const hit = S.ganttHits.find((h) => y >= h.y0 && y <= h.y1); if (hit) select(hit.e); };
    $("needSetup").onclick = (ev) => {
      const b = ev.target.closest("button"); if (!b) return;
      if (b.dataset.go) showTab(b.dataset.go);
      if (b.dataset.act === "nasa") $("btnFetchMirror").click();
      if (b.dataset.act === "demo") $("btnDemo").click();
      if (b.dataset.act === "ninaImport") ninaImport();
      if (b.id === "btnGeo") navigator.geolocation ? navigator.geolocation.getCurrentPosition((pos) => {
        S.cfg.site.latitude = Math.round(pos.coords.latitude * 1e4) / 1e4; S.cfg.site.longitude = Math.round(pos.coords.longitude * 1e4) / 1e4;
        store.set("cfg", S.cfg); renderCatalog(); replan(); toast("Site set from this device's location – check it in Settings.");
      }, () => toast("Location not available – enter it in Settings.")) : toast("Location not available – enter it in Settings.");
    };
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !$("session").hidden) { closeSession(); return; }
      if (ev.key === "Escape" && $("chartCard").classList.contains("full")) { toggleChartFull(false); return; }
      if (/INPUT|TEXTAREA|SELECT/.test(ev.target.tagName) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (ev.key === "ArrowLeft") $("btnPrev").click();
      else if (ev.key === "ArrowRight") $("btnNext").click();
      else if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && S.plan && S.plan.events.length) {
        ev.preventDefault(); const i = S.plan.events.indexOf(S.sel), j = Math.max(0, Math.min(S.plan.events.length - 1, i + (ev.key === "ArrowDown" ? 1 : -1))); select(S.plan.events[j]);
      } else if (ev.key === "n" || ev.key === "N") $("btnNight").click();
      else if (ev.key === "t" || ev.key === "T") $("btnToday").click();
      else if (ev.key === "s" || ev.key === "S") ($("session").hidden ? openSession() : closeSession());
      else if (ev.key === "/") { ev.preventDefault(); showTab("week"); $("findInput").focus(); }
      else if ((ev.key === "f" || ev.key === "F") && !$("session").hidden && S.sessCurrent) ninaFrame(S.sessCurrent, false);
      else if ((ev.key === "f" || ev.key === "F") && S.sel && $("btnFrame") && $("tab-tonight").classList.contains("active")) $("btnFrame").click();
      else if (/^[1-6]$/.test(ev.key) && !document.querySelector("dialog[open]")) showTab(TABS[+ev.key - 1]);
    });
    // keep the "now" marker moving
    updateHeaderSky(); setInterval(updateHeaderSky, 60000);
    setInterval(() => { if (S.plan && $("tab-tonight").classList.contains("active") && !document.hidden) { drawGantt(); if (S.sel) drawAltChart(S.sel); } }, 60000);
    window.addEventListener("resize", () => { clearTimeout(init.rz); init.rz = setTimeout(() => S.plan && (drawGantt(), S.sel && drawAltChart(S.sel)), 150); });

    S.date = defaultDate(); $("nightDate").value = S.date;
    const saved = (() => { try { return localStorage.getItem("tp.catalog"); } catch { return null; } })();
    let loaded = false;
    if (saved && S.catMeta) { try { loadCatalogText(JSON.parse(saved), S.catMeta, false); loaded = true; } catch { /* corrupt cache */ } }
    if (!loaded) { applyLists(false); renderCatalog(); replan(); }
    renderLists();
    if (S.app.weather) fetchWeather(false);
    setInterval(() => { if (S.app.weather && S.forecast && Date.now() - S.forecast.fetched > 3 * 3600e3) fetchWeather(false); }, 15 * 60e3);
    ninaTest(true);
    if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  document.addEventListener("DOMContentLoaded", init);
  return { S, T3, Core, replan, setDate, ninaTest, planJSON };
})();

  // ================================================================== visuals (inlined into app.js by build.py)
  const reduceMotion = () => { try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; } };
  function seeded(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
  function gauss(rnd) { let u = 0, v = 0; while (u === 0) u = rnd(); while (v === 0) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  const hashStr = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
  /** Rp/R★ such that the limb-darkened model's mid-transit depth equals the catalogue depth (k = √depth ignores limb darkening). */
  function geom(p) {
    const depth = Math.max(1e-6, (p.depthPpt || 10) / 1000), b = p.impact ?? 0.5;
    let k = Math.sqrt(depth);
    for (let i = 0; i < 6; i++) { const d = 1 - Core.transitFlux(0, 0, 1, k, b); if (d <= 0) break; k *= Math.sqrt(depth / d); }
    return { k, b, bKnown: p.impact != null };
  }

  // ---------------------------------------------------------------- Moon phase icon (inline SVG)
  function moonIcon(illum, waxing, size = 16) {
    const r = size / 2 - 1, c = size / 2, rx = Math.abs(1 - 2 * illum) * r;
    const lit = isNight() ? "#ff7a5c" : "#e6e9f0", dark = isNight() ? "#2a0000" : "#3a4360";
    // lit limb on the right when waxing (northern hemisphere); terminator is a half-ellipse
    const s1 = waxing ? 1 : 0, s2 = illum < 0.5 ? (waxing ? 0 : 1) : (waxing ? 1 : 0);
    return `<svg class="moonico" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><circle cx="${c}" cy="${c}" r="${r}" fill="${dark}"/>` +
      (illum > 0.01 ? `<path d="M ${c} ${c - r} A ${r} ${r} 0 0 ${s1} ${c} ${c + r} A ${rx} ${r} 0 0 ${s2} ${c} ${c - r} Z" fill="${lit}"/>` : "") + `</svg>`;
  }
  function nightMoon(n) {
    const mid = n.jd[Math.floor(n.n / 2)], ph = Core.moonPhase(mid);
    return { illum: ph.illum, waxing: ph.waxing, html: `${moonIcon(ph.illum, ph.waxing)} <b>${Math.round(ph.illum * 100)}%</b>` };
  }

  // ---------------------------------------------------------------- chart card: view switcher, full screen
  const VIEW_LABEL = { alt: "Altitude", lc: "Expected light curve", sky: "Sky 3D", orbit: "Orbit 3D" };
  const chartFull = () => $("chartCard").classList.contains("full");
  /** Chart height: tall in the card, the whole window in full screen. */
  function chartH() {
    const vh = window.innerHeight || 800;
    return chartFull() ? Math.max(320, vh - ($("chartCard").querySelector("h2").offsetHeight + ($("chartTime").hidden ? 0 : 56) + 70)) : Math.round(Math.min(560, Math.max(380, vh * 0.55)));
  }
  function wireChartCard() {
    document.querySelectorAll("#chartCard .vtabs button").forEach((b) => (b.onclick = () => { S.view = b.dataset.v; store.set("view", S.view); if (S.sel) drawAltChart(S.sel); }));
    $("btnChartFull").onclick = () => toggleChartFull(!chartFull());
    $("altCanvas").onclick = skyClick;
    $("chartSlider").oninput = () => { S.chartT = +$("chartSlider").value; T3.onTime?.(S.chartT); };
    $("btnChartNow").onclick = () => setChartTime(Core.jdFromMs(nowMs()));
    $("btnChartMid").onclick = () => S.sel && setChartTime(S.sel.pred.tc);
  }
  function toggleChartFull(on) {
    $("chartCard").classList.toggle("full", on); document.body.classList.toggle("chart-full", on);
    $("btnChartFull").setAttribute("aria-pressed", on); $("btnChartFull").textContent = on ? "✕" : "⤢";
    $("btnChartFull").title = on ? "Leave full screen (Esc)" : "Full screen (Esc to leave)";
    if (S.sel) { T3.key = null; drawAltChart(S.sel); }
  }
  function setChartTime(jd) {
    const sl = $("chartSlider"); jd = Math.max(+sl.min, Math.min(+sl.max, jd));
    sl.value = jd; S.chartT = jd; T3.onTime?.(jd);
  }
  function drawAltChart(e) {
    const cv = $("altCanvas"); if (!cv || !S.plan) return;
    cancelAnimationFrame(S.orbitRAF);
    let v = S.view || "alt"; if (!VIEW_LABEL[v]) v = S.view = "alt";
    document.querySelectorAll("#chartCard .vtabs button").forEach((b) => { b.classList.toggle("on", b.dataset.v === v); b.setAttribute("aria-selected", b.dataset.v === v); });
    $("chartTitle").innerHTML = `${esc(VIEW_LABEL[v])} <span class="muted" style="text-transform:none;letter-spacing:0">· ${esc(e.planet.name)}</span>`;
    const want3D = (v === "sky" || v === "orbit") && gl3D();
    if (want3D) {
      cv.hidden = true; $("glBox").hidden = false;
      if (T3.key === v + "|" + Core.logKey(e.planet.name, e.pred.tc) + "|" + S.date && T3.e === e) { T3.refresh?.(); return; }
      if (v === "sky") sky3D(e); else orbit3D(e);
      return;
    }
    stop3D(); cv.hidden = false; $("glBox").hidden = true; $("chartTime").hidden = true; $("chartOverlay").innerHTML = "";
    cv.style.cursor = v === "sky" ? "pointer" : "default";
    cv.setAttribute("aria-label", `${VIEW_LABEL[v]} – ${e.planet.name}`);
    $("chartHint").textContent = v === "alt" ? "Sunset to sunrise. Shaded: twilight and darkness; blue: observing window, brighter: the transit; yellow dashes: timing uncertainty; red dashes: your horizon limit."
      : v === "lc" ? "Simulated from your noise settings and a limb-darkened model, one hour either side of the observing window. Grey dots: 1-minute frames; white: 10-minute bins; yellow bands: timing uncertainty."
      : "3D view unavailable in this browser – showing a flat version.";
    if (v === "lc") drawLightCurve(e); else if (v === "sky") drawSky(e); else if (v === "orbit") drawOrbit(e); else drawAltitude(e);
  }

  // ---------------------------------------------------------------- expected light curve
  function drawLightCurve(e) {
    const cv = $("altCanvas"), { g, w, h } = setupCanvas(cv, chartH()), p = e.planet, pr = e.pred, { k, b, bKnown } = geom(p), n = S.plan.night;
    g.fillStyle = css("--canvasbg"); g.fillRect(0, 0, w, h);
    const L = 46, R = 10, top = 14, bottom = h - 26, j0 = Math.max(n.jd[0], e.obsStart - 1 / 24), j1 = Math.min(n.jd[n.n - 1], e.obsEnd + 1 / 24), T14 = pr.durMin / 1440;
    const x = (jd) => L + ((jd - j0) / (j1 - j0)) * (w - L - R);
    const depth = 1 - Core.transitFlux(pr.tc, pr.tc, T14, k, b), noise = e.noise / 1000;
    const lo = 1 - depth - 3.2 * noise, hi = 1 + 3.2 * noise, y = (f) => bottom - ((f - lo) / (hi - lo)) * (bottom - top);
    g.fillStyle = css("--panel2"); g.globalAlpha = 0.55;
    g.fillRect(x(j0), top, x(e.obsStart) - x(j0), bottom - top); g.fillRect(x(e.obsEnd), top, x(j1) - x(e.obsEnd), bottom - top); g.globalAlpha = 1;
    // timing-uncertainty bands at ingress/egress, flip span
    g.fillStyle = css("--yellow"); g.globalAlpha = 0.12;
    g.fillRect(x(e.protStart), top, x(pr.ingress) - x(e.protStart), bottom - top); g.fillRect(x(pr.egress), top, x(e.protEnd) - x(pr.egress), bottom - top);
    if (e.flip.flip) { const fx0 = x(e.flip.flip), fx1 = x(e.flip.flipLatest + S.cfg.mount.flip_duration_min / 1440); g.fillStyle = css("--warn"); g.globalAlpha = 0.25; g.fillRect(fx0, top, fx1 - fx0, bottom - top); g.globalAlpha = 1; g.font = "11px Segoe UI, system-ui, sans-serif"; g.textAlign = "center"; g.fillText("flip", (fx0 + fx1) / 2, bottom - 6); }
    g.globalAlpha = 1;
    // axes
    g.strokeStyle = css("--line"); g.fillStyle = css("--muted"); g.font = "12px Segoe UI, system-ui, sans-serif"; g.textAlign = "right";
    for (const f of [1, 1 - depth / 2, 1 - depth]) { g.globalAlpha = 0.5; g.beginPath(); g.moveTo(L, y(f)); g.lineTo(w - R, y(f)); g.stroke(); g.globalAlpha = 1; g.fillText(((f - 1) * 1000).toFixed(1), L - 4, y(f) + 4); }
    g.save(); g.translate(12, (top + bottom) / 2); g.rotate(-Math.PI / 2); g.textAlign = "center"; g.fillText("ppt", 0, 0); g.restore();
    hourTicks(g, x, j0, j1, top, bottom, h - 8);
    // simulated 1-minute points (same pseudo-random noise each time for this transit)
    const rnd = seeded(hashStr(p.name + pr.tc.toFixed(3)));
    g.fillStyle = css("--muted");
    for (let t = e.obsStart; t <= e.obsEnd; t += 1 / 1440) {
      if (e.flip.flip && t >= e.flip.flip && t <= e.flip.flipLatest + S.cfg.mount.flip_duration_min / 1440) continue;
      const f = Core.transitFlux(t, pr.tc, T14, k, b) + gauss(rnd) * noise;
      g.globalAlpha = 0.55; g.fillRect(x(t) - 1.5, y(f) - 1.5, 3, 3);
    }
    g.globalAlpha = 1;
    // 10-minute bins
    g.fillStyle = css("--text");
    const rnd2 = seeded(hashStr(p.name + pr.tc.toFixed(3)));
    for (let t0 = e.obsStart; t0 + 10 / 1440 <= e.obsEnd; t0 += 10 / 1440) {
      let s = 0, n = 0;
      for (let t = t0; t < t0 + 10 / 1440; t += 1 / 1440) { s += Core.transitFlux(t, pr.tc, T14, k, b) + gauss(rnd2) * noise; n++; }
      g.beginPath(); g.arc(x(t0 + 5 / 1440), y(s / n), 3.2, 0, 2 * Math.PI); g.fill();
    }
    // model
    g.strokeStyle = css("--accent"); g.lineWidth = 2.2; g.beginPath();
    for (let i = 0; i <= 400; i++) { const t = j0 + ((j1 - j0) * i) / 400, X = x(t), Y = y(Core.transitFlux(t, pr.tc, T14, k, b)); i ? g.lineTo(X, Y) : g.moveTo(X, Y); }
    g.stroke(); g.lineWidth = 1;
    g.strokeStyle = css("--yellow"); g.setLineDash([3, 3]);
    for (const t of [pr.ingress, pr.tc, pr.egress]) { g.beginPath(); g.moveTo(x(t), top); g.lineTo(x(t), bottom); g.stroke(); }
    g.setLineDash([]);
    g.textAlign = "left"; g.fillStyle = css("--muted");
    g.fillText(`simulated: depth ${(depth * 1000).toFixed(1)} ppt · ${e.noise.toFixed(1)} ppt/min · ${bKnown ? `b = ${b.toFixed(2)}` : "b unknown (0.5 assumed)"}`, L + 6, top + 12);
  }

  // ---------------------------------------------------------------- all-sky dome
  function drawSky(sel) {
    const cv = $("altCanvas"), { g, w, h } = setupCanvas(cv, chartH()), n = S.plan.night, night = isNight();
    g.fillStyle = css("--canvasbg"); g.fillRect(0, 0, w, h);
    const R = Math.min(w, h) / 2 - 22, cx = w / 2, cy = h / 2;
    const P = (alt, az) => { const r = (R * (90 - Math.max(0, alt))) / 90; return [cx - r * Math.sin(az * Core.D2R), cy - r * Math.cos(az * Core.D2R)]; };
    // sky disc
    const grd = g.createRadialGradient(cx, cy, R * 0.1, cx, cy, R);
    grd.addColorStop(0, night ? "#0a0000" : "#0f1730"); grd.addColorStop(1, night ? "#160000" : "#1a2546");
    g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, R, 0, 2 * Math.PI); g.fill();
    // obstruction: area below the usable limit
    g.fillStyle = night ? "#3a0000" : "#3a1f24"; g.globalAlpha = 0.55; g.beginPath();
    for (let az = 0; az <= 360; az += 3) { const [X, Y] = P(Core.horizonLimit(az, S.cfg), az); az ? g.lineTo(X, Y) : g.moveTo(X, Y); }
    for (let az = 360; az >= 0; az -= 3) { const [X, Y] = P(0, az); g.lineTo(X, Y); }
    g.closePath(); g.fill("evenodd"); g.globalAlpha = 1;
    // rings + cardinal points
    g.strokeStyle = css("--line"); g.fillStyle = css("--muted"); g.font = "11px Segoe UI, system-ui, sans-serif"; g.textAlign = "center";
    for (const a of [0, 30, 60]) { g.beginPath(); g.arc(cx, cy, (R * (90 - a)) / 90, 0, 2 * Math.PI); g.stroke(); if (a) g.fillText(a + "°", cx + 2, cy - (R * (90 - a)) / 90 + 12); }
    g.font = "600 13px Segoe UI, system-ui, sans-serif"; g.fillStyle = css("--text");
    for (const [l, az] of [["N", 0], ["E", 90], ["S", 180], ["W", 270]]) { const [X, Y] = P(-8, az); g.fillText(l, X, Y + 4); }
    // tracks
    S.skyHits = [];
    const evs = S.plan.events.slice(0, 15);
    if (!evs.includes(sel)) evs.push(sel);
    for (const e of evs) {
      const tr = e.track, me = e === sel;
      const seg = (a, b, width, color, alpha) => {
        g.strokeStyle = color; g.lineWidth = width; g.globalAlpha = alpha; g.beginPath();
        let started = false;
        for (let i = a; i <= b; i++) { if (tr.alt[i] < 0) { started = false; continue; } const [X, Y] = P(tr.alt[i], tr.az[i]); started ? g.lineTo(X, Y) : (g.moveTo(X, Y), (started = true)); if (i % 3 === 0) S.skyHits.push({ X, Y, e }); }
        g.stroke(); g.globalAlpha = 1; g.lineWidth = 1;
      };
      const ii = Core.indexOf(n, e.pred.ingress), ie = Core.indexOf(n, e.pred.egress);
      seg(e.i0, e.i1, me ? 3 : 1.5, me ? css("--accent") : css("--muted"), me ? 1 : 0.55);
      seg(ii, ie, me ? 6 : 3, me ? css("--accent") : css("--muted"), me ? 1 : 0.7);
      const ic = Core.indexOf(n, e.pred.tc); const [X, Y] = P(tr.alt[ic], tr.az[ic]);
      g.fillStyle = me ? css("--yellow") : css("--muted"); g.beginPath(); g.arc(X, Y, me ? 4.5 : 2.5, 0, 2 * Math.PI); g.fill();
      if (me) { g.fillStyle = css("--text"); g.font = "600 12px Segoe UI, system-ui, sans-serif"; g.textAlign = "left"; g.fillText(e.planet.name, X + 8, Y - 6); }
    }
    // Moon at the selected mid-transit
    const im = Core.indexOf(n, sel.pred.tc), lstM = n.lst[im], m = Core.altAz(n.moonRa[im], n.moonDec[im], lstM, S.cfg.site.latitude);
    if (n.moonAlt[im] > 0) {
      const [X, Y] = P(n.moonAlt[im], m.az), r = 7 + 4 * n.moonIllum[im];
      g.fillStyle = night ? "#ff8060" : "#f2f0d8"; g.globalAlpha = 0.35 + 0.6 * n.moonIllum[im]; g.beginPath(); g.arc(X, Y, r, 0, 2 * Math.PI); g.fill(); g.globalAlpha = 1;
      g.fillStyle = css("--muted"); g.font = "11px Segoe UI, system-ui, sans-serif"; g.textAlign = "center"; g.fillText("Moon", X, Y + r + 12);
    }
    // now
    const now = Core.jdFromMs(nowMs());
    if (now >= n.jd[0] && now <= n.jd[n.n - 1]) {
      const i = Core.indexOf(n, now), [X, Y] = P(sel.track.alt[i], sel.track.az[i]);
      if (sel.track.alt[i] > 0) { g.strokeStyle = css("--text"); g.lineWidth = 2; g.beginPath(); g.arc(X, Y, 7, 0, 2 * Math.PI); g.stroke(); g.lineWidth = 1; }
    }
    g.textAlign = "left"; g.fillStyle = css("--muted"); g.font = "11px Segoe UI, system-ui, sans-serif";
    g.fillText("thick = transit · dot = mid-transit · shaded = below your limit · click a track", 8, h - 8);
  }
  function skyClick(ev) {
    if ((S.view || "alt") !== "sky" || !S.skyHits) return;
    const r = ev.target.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
    let best = null, bd = 14;
    for (const hpt of S.skyHits) { const d = Math.hypot(hpt.X - x, hpt.Y - y); if (d < bd) { bd = d; best = hpt.e; } }
    if (best && best !== S.sel) select(best);
  }

  // ---------------------------------------------------------------- orbit cartoon
  function drawOrbit(e) {
    const cv = $("altCanvas"), { g, w, h } = setupCanvas(cv, chartH()), p = e.planet, { k, b, bKnown } = geom(p), night = isNight();
    const Rs = Math.min(h * 0.36, w * 0.22), cx = w / 2, cy = h / 2 - 8, span = (1 + k) * Rs + 40;
    const tau = Core.ingressMin(e.pred), flat = tau == null ? null : e.pred.durMin - 2 * tau;
    const period = 7000, t0 = performance.now();
    const frame = (now) => {
      if (!$("altCanvas") || (S.view || "alt") !== "orbit" || S.sel !== e) return;
      const ph = reduceMotion() ? 0.35 : ((now - t0) % period) / period, px = cx - span + 2 * span * ph, py = cy + b * Rs;
      g.fillStyle = css("--canvasbg"); g.fillRect(0, 0, w, h);
      const grd = g.createRadialGradient(cx, cy, 0, cx, cy, Rs);
      if (night) { grd.addColorStop(0, "#ff6a4a"); grd.addColorStop(0.75, "#d2402a"); grd.addColorStop(1, "#7a160e"); }
      else { grd.addColorStop(0, "#fff7d6"); grd.addColorStop(0.7, "#ffd27a"); grd.addColorStop(1, "#e08a2e"); }
      g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, Rs, 0, 2 * Math.PI); g.fill();
      g.strokeStyle = css("--muted"); g.setLineDash([4, 5]); g.beginPath(); g.moveTo(cx - span, py); g.lineTo(cx + span, py); g.stroke(); g.setLineDash([]);
      g.fillStyle = night ? "#120000" : "#0b0d12"; g.beginPath(); g.arc(px, py, Math.max(2, k * Rs), 0, 2 * Math.PI); g.fill();
      g.strokeStyle = css("--line"); g.stroke();
      // flux readout
      const half = Math.sqrt(Math.max(1e-9, (1 + k) ** 2 - Math.min(b, 1 + k - 1e-6) ** 2)), f = Core.transitFlux((px - cx) / Rs / half, 0, 2, k, b);
      g.fillStyle = css("--text"); g.font = "600 13px Segoe UI, system-ui, sans-serif"; g.textAlign = "left";
      g.fillText(`${p.name}`, 10, 20);
      g.font = "12px Segoe UI, system-ui, sans-serif"; g.fillStyle = css("--muted");
      g.fillText(`Rp/R★ = ${k.toFixed(3)} · ${bKnown ? `impact b = ${b.toFixed(2)}` : "impact parameter unknown (0.5 drawn)"}`, 10, 38);
      g.fillText(tau == null ? (bKnown ? "grazing – no flat bottom" : "flat bottom unknown without b") : `ingress/egress ≈ ${tau.toFixed(0)} min each · flat bottom ≈ ${flat.toFixed(0)} min`, 10, 54);
      g.textAlign = "right"; g.fillStyle = f < 1 ? css("--accent") : css("--muted"); g.font = "600 14px Segoe UI, system-ui, sans-serif";
      g.fillText(f < 1 ? `−${((1 - f) * 1000).toFixed(1)} ppt` : "out of transit", w - 10, h - 12);
      if (!reduceMotion()) S.orbitRAF = requestAnimationFrame(frame);
    };
    S.orbitRAF = requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- sky-coloured header
  function updateHeaderSky() {
    const hd = document.querySelector("header"); if (!hd) return;
    if (isNight() || !siteReady()) { hd.style.background = ""; hd.removeAttribute("data-sky"); return; }
    const a = Core.sunAltAt(Core.jdFromMs(nowMs()), S.cfg.site.latitude, S.cfg.site.longitude);
    const [c1, c2, name] = a > 6 ? ["#1d3b6e", "#3567a8", "day"] : a > 0 ? ["#25406b", "#b87445", "golden hour"] : a > -6 ? ["#1f2c52", "#8a4b3a", "civil twilight"]
      : a > -12 ? ["#141b36", "#33284d", "nautical twilight"] : a > -18 ? ["#0f1429", "#1b2140", "astronomical twilight"] : ["#0b0d12", "#141821", "night"];
    hd.style.background = `linear-gradient(90deg, ${c1}, ${c2})`;
    hd.dataset.sky = name; hd.title = `Sky now: ${name} (Sun ${a.toFixed(0)}°)`;
  }

  // ---------------------------------------------------------------- 30-night calendar
  async function buildCalendar() {
    if (!siteReady() || !S.planets.length) { toast("Set your site and load a catalogue first."); return; }
    const box = $("calGrid"), btn = $("btnCal"); btn.disabled = true;
    const start = S.date, days = [];
    box.innerHTML = Array.from({ length: 30 }, () => '<div class="calcell skel"></div>').join("");
    for (let k = 0; k < 30; k++) {
      const d = Core.addDays(start, k), key = d + JSON.stringify(S.cfg) + S.planets.length;
      let P = S.weekCache.get(key);
      if (!P) { await new Promise((r) => setTimeout(r, 0)); P = Core.planNight(S.planets, d, S.cfg); S.weekCache.set(key, P); }
      annotateClouds(P);
      const value = P.schedule.reduce((a, e) => a + e.score, 0);
      const expected = P.nightCloud ? P.schedule.reduce((a, e) => a + e.score * (1 - (e.cloud ? e.cloud.mean : P.nightCloud.mean) / 100), 0) : null;
      days.push({ d, P, value, expected });
      box.children[k].classList.add("done");
    }
    const vals = days.map((x) => x.expected ?? x.value), max = Math.max(1, ...vals), min = Math.min(...vals), span = Math.max(1, max - min);
    const dow = (d) => (new Date(d + "T12:00:00Z").getUTCDay() + 6) % 7;
    const pad = dow(days[0].d);
    box.innerHTML = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((x) => `<div class="calhead">${x}</div>`).join("") +
      Array.from({ length: pad }, () => '<div class="calcell empty"></div>').join("") +
      days.map(({ d, P, value, expected }) => {
        const v = expected ?? value, a = v ? 0.15 + 0.85 * ((v - min) / span) : 0, m = nightMoon(P.night), best = P.schedule.slice().sort((x, y) => y.score - x.score)[0];
        const dn = new Date(d + "T12:00:00Z");
        return `<button class="calcell" data-d="${d}" style="--a:${(0.05 + 0.8 * a).toFixed(2)}" title="${esc(nightLabel(d))}: ${P.events.length} transits, plan value ${value.toFixed(0)}${expected != null ? `, expected ${expected.toFixed(0)} with clouds` : ""}">
          <span class="caldate">${dn.getUTCDate()}${dn.getUTCDate() === 1 || d === start ? " " + dn.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) : ""}</span>
          <span class="calmoon">${moonIcon(m.illum, m.waxing, 14)}</span>
          <span class="calval">${v ? v.toFixed(0) : "–"}</span>
          ${P.nightCloud ? `<span class="calcloud cl ${Core.cloudClass(P.nightCloud.mean)}">☁ ${Math.round(P.nightCloud.mean)}%</span>` : ""}
          <span class="calbest">${best ? esc(best.planet.name) : ""}</span></button>`;
      }).join("");
    btn.disabled = false;
  }

  // ---------------------------------------------------------------- small motion touches
  function countUp(root) {
    if (reduceMotion() || !root) return;
    root.querySelectorAll("b").forEach((el) => {
      const m = el.textContent.match(/^(\d+(?:\.\d+)?)(%?)$/); if (!m) return;
      const target = +m[1], dec = (m[1].split(".")[1] || "").length, suf = m[2], t0 = performance.now();
      const step = (t) => { const k = Math.min(1, (t - t0) / 450), e = 1 - (1 - k) ** 3; el.textContent = (target * e).toFixed(dec) + suf; if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
  }
  function fadeIn(el) { if (!el || reduceMotion()) return; el.classList.remove("fade-in"); void el.offsetWidth; el.classList.add("fade-in"); }

  // ---------------------------------------------------------------- session countdown ring
  function ringSVG(frac, pulse) {
    const r = 54, c = 2 * Math.PI * r, off = c * (1 - Math.max(0, Math.min(1, frac)));
    return `<svg class="sess-ring ${pulse ? "pulse" : ""}" viewBox="0 0 128 128" aria-hidden="true"><circle cx="64" cy="64" r="${r}" class="track"/><circle cx="64" cy="64" r="${r}" class="bar" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"/></svg>`;
  }

  // ================================================================== after the night: EXOTIC / AstroImageJ hand-off
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function sexa(v, hours) {
    const sgn = v < 0 ? "-" : "+", a = Math.abs(hours ? v / 15 : v), d = Math.floor(a), m = Math.floor((a - d) * 60), s = ((a - d) * 60 - m) * 60;
    const ss = s.toFixed(hours ? 2 : 1).padStart(hours ? 5 : 4, "0");
    return `${hours ? "" : sgn}${String(d).padStart(2, "0")}:${String(m).padStart(2, "0")}:${ss}`;
  }
  const shq = (path) => (path.startsWith("~/") ? `~/"${path.slice(2)}"` : `"${path}"`);
  const slug = (s) => String(s).replace(/[^A-Za-z0-9._-]+/g, "_");
  const utcDate = (jd) => new Date(Core.msFromJd(jd)).toISOString().slice(0, 10);
  /** a/R★ and inclination for a circular orbit, from T14, P, k and b (only when b is known). */
  function geometryFromDuration(p) {
    if (p.impact == null || !p.depthPpt || !p.period || !p.durationH) return null;
    const k = Math.sqrt(p.depthPpt / 1000), b = p.impact, s = Math.sin((Math.PI * p.durationH) / 24 / p.period);
    const chord2 = (1 + k) ** 2 - b * b; if (chord2 <= 0 || s <= 0) return null;
    const aRs = Math.sqrt(chord2 / (s * s) + b * b);
    return { aRs, inc: Math.acos(b / aRs) * Core.R2D };
  }
  function initsFor(e) {
    const p = e.planet, pr = e.pred, a = S.app, site = S.cfg.site, d = new Date(Core.msFromJd(pr.tc));
    const dir = `${(a.exoticDir || "~/Astro/Transits").replace(/\/+$/, "")}/${slug(p.name)}/${utcDate(pr.tc)}`;
    const k = p.depthPpt ? Math.sqrt(p.depthPpt / 1000) : null, gm = geometryFromDuration(p);
    const notes = [`Planned with Transit Planner (${Core.SOURCE_NAMES[p.ephemSource || "nasa"]} ephemeris).`, "Camera is CMOS (ToupTek-style); EXOTIC's 'CCD' is used for any mono sensor.",
      e.flip.flip ? `Meridian flip between ${Core.isoUTC(e.flip.flip)} and ${Core.isoUTC(e.flip.flipLatest + S.cfg.mount.flip_duration_min / 1440)} UTC${e.flip.status === "in_transit" ? " (mid-transit; halves normalised separately with flipfix.py)" : " (in a baseline)"}.` : "No meridian flip."].join(" ");
    return {
      inits_guide: { "Generated by": "Transit Planner – https://dan-01.github.io/transit-planner/", "Check before running": "Target and comparison pixel positions are placeholders: fill them from your first image (or let EXOTIC plate-solve). Star parameters are blank on purpose: run with -nea and EXOTIC fills them from the NASA Exoplanet Archive." },
      user_info: {
        "Directory with FITS files": `${dir}/lights`, "Directory to Save Plots": `${dir}/exotic`,
        "Directory of Flats": `${dir}/flats`, "Directory of Darks": `${dir}/darks`, "Directory of Biases": `${dir}/biases`,
        "AAVSO Observer Code (blank if none)": a.aavsoCode || "", "Secondary Observer Codes (blank if none)": "",
        "Observation date": `${String(d.getUTCDate()).padStart(2, "0")}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`,
        "Obs. Latitude": (site.latitude >= 0 ? "+" : "") + site.latitude.toFixed(4), "Obs. Longitude": (site.longitude >= 0 ? "+" : "") + site.longitude.toFixed(4),
        "Obs. Elevation (meters)": site.elevation_m ?? 0, "Camera Type (CCD or DSLR)": "CCD", "Pixel Binning": a.binning || "1x1",
        "Filter Name (aavso.org/filters)": a.aavsoFilter || "TR", "Observing Notes": notes,
        "Plate Solution? (y/n)": "y", "Add Comparison Stars from AAVSO? (y/n)": "y",
        "Target Star X & Y Pixel": "[0, 0]", "Comparison Star(s) X & Y Pixel": "[[0, 0], [], [], [], [], [], [], [], [], []]",
        "Demosaic Format": null, "Demosaic Output": null,
      },
      planetary_parameters: {
        "Target Star RA": sexa(p.ra, true), "Target Star Dec": sexa(p.dec, false), "Planet Name": p.name, "Host Star Name": p.host || p.name.replace(/\s+[a-z]$/, ""),
        "Orbital Period (days)": p.period ?? null, "Orbital Period Uncertainty": p.periodErr ?? null,
        "Published Mid-Transit Time (BJD-UTC)": p.t0 ?? null, "Mid-Transit Time Uncertainty": p.t0Err ?? null,
        "Ratio of Planet to Stellar Radius (Rp/Rs)": k != null ? +k.toFixed(5) : null, "Ratio of Planet to Stellar Radius (Rp/Rs) Uncertainty": k != null ? +(k * 0.05).toFixed(5) : null,
        "Ratio of Distance to Stellar Radius (a/Rs)": gm ? +gm.aRs.toFixed(3) : null, "Ratio of Distance to Stellar Radius (a/Rs) Uncertainty": gm ? +(gm.aRs * 0.1).toFixed(3) : null,
        "Orbital Inclination (deg)": gm ? +gm.inc.toFixed(2) : null, "Orbital Inclination (deg) Uncertainty": gm ? 1 : null,
        "Orbital Eccentricity (0 if null)": 0, "Argument of Periastron (deg)": 0,
        "Star Effective Temperature (K)": null, "Star Effective Temperature (+) Uncertainty": null, "Star Effective Temperature (-) Uncertainty": null,
        "Star Metallicity ([FE/H])": null, "Star Metallicity (+) Uncertainty": null, "Star Metallicity (-) Uncertainty": null,
        "Star Surface Gravity (log(g))": null, "Star Surface Gravity (+) Uncertainty": null, "Star Surface Gravity (-) Uncertainty": null,
        "Star Distance (pc)": null, "Star Proper Motion RA (mas/yr)": null, "Star Proper Motion DEC (mas/yr)": null,
      },
      optional_info: {
        "Pre-reduced File:": "", "Pre-reduced File Time Format (BJD_TDB, JD_UTC, MJD_UTC)": "BJD_TDB", "Pre-reduced File Units of Flux (flux, magnitude, millimagnitude)": "flux",
        "Filter Minimum Wavelength (nm)": null, "Filter Maximum Wavelength (nm)": null,
        "Image Scale (Ex: 5.21 arcsecs/pixel)": a.imageScale ? `${a.imageScale} arcsecs/pixel` : null, "Exposure Time (s)": a.exposure ? +a.exposure : null,
      },
    };
  }
  function flipBJD(e) {
    const p = e.planet, bjd = (jd) => Core.utcJdToBjd(jd, p.ra, p.dec).toFixed(5);
    return { ingress: bjd(e.pred.ingress), egress: bjd(e.pred.egress), fs: bjd(e.flip.flip), fe: bjd(e.flip.flipLatest + S.cfg.mount.flip_duration_min / 1440) };
  }
  function afterNight(e) {
    if (e.pred.fromSchedule) return "";
    const p = e.planet, file = `inits_${slug(p.name)}_${utcDate(e.pred.tc)}.json`, mid = e.flip.status === "in_transit";
    const plots = `${(S.app.exoticDir || "~/Astro/Transits").replace(/\/+$/, "")}/${slug(p.name)}/${utcDate(e.pred.tc)}/exotic`;
    const cmd = mid ? (() => { const f = flipBJD(e); return `conda activate exotic
exotic -phot ${file} -nea          # photometry only
python3 flipfix.py ${shq(`${plots}/temp/NormalizedFlux_${p.name}_`)}*.txt \\
  --ingress ${f.ingress} --egress ${f.egress} \\
  --flip-start ${f.fs} --flip-end ${f.fe}
# put the *_flipfixed.txt path in "Pre-reduced File:" then
exotic -pre ${file} -nea`; })() : `conda activate exotic
exotic -red ${file} -nea`;
    return `<details class="after"><summary>After the night – reduce &amp; report</summary>
      <ol class="aftersteps">
        <li><b>Calibrate</b> (optional): PixInsight WBPP with registration and integration turned off, or let EXOTIC use the flats/darks/biases folders.</li>
        <li><b>Reduce on the Mac with EXOTIC</b> – <button id="btnInits">Download inits.json</button>
          <pre class="cmd">${esc(cmd)}</pre>
          ${mid ? `<div class="hint">Mid-transit flip: the field rotates 180° so the two halves have different flat-field and pointing systematics. <a href="https://dan-01.github.io/transit-planner/source/tools/flipfix.py" target="_blank" rel="noopener">flipfix.py</a> normalises each half to its own baseline; times above are BJD<sub>TDB</sub>.</div>` : e.flip.flip ? `<div class="hint">The flip falls in a baseline – EXOTIC's detrending copes; check the residuals around ${hm(e.flip.flip)}.</div>` : ""}
          <div class="hint">Fill the target and comparison pixel positions first (or answer EXOTIC's prompts). Folders follow <code>${esc((S.app.exoticDir || "~/Astro/Transits"))}/${esc(slug(p.name))}/${utcDate(e.pred.tc)}/lights|flats|darks|biases</code> – change the base in Settings.</div></li>
        <li><b>Submit</b>: upload the <code>AAVSO_${esc(p.name)}_….txt</code> report from <code>${esc(plots)}</code> at <a href="https://www.aavso.org/exoplanet-database" target="_blank" rel="noopener">AAVSO</a> (feeds Exoplanet Watch), and the light curve at <a href="https://www.exoclock.space" target="_blank" rel="noopener">ExoClock</a>. Then tick the boxes in the log above.</li>
      </ol>
      <div class="hint">Prefer a GUI? AstroImageJ runs on the Mac, has a meridian-flip option in Multi-plot that fits a separate offset after the flip, and writes AAVSO-format reports.</div>
    </details>`;
  }
  function wireAfterNight(e) {
    const b = $("btnInits"); if (!b) return;
    b.onclick = () => { download(`inits_${slug(e.planet.name)}_${utcDate(e.pred.tc)}.json`, JSON.stringify(initsFor(e), null, 2), "application/json"); toast("inits.json downloaded – fill the pixel positions before running EXOTIC."); };
  }

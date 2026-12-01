  // ================================================================== 3D views (Three.js, embedded)
  const T3 = { r: null, failed: false, scene: null, cam: null, raf: 0, key: null, e: null, ctl: null, onTime: null, refresh: null, tick: null, reset: null, pick: [], dirty: true };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const compass16 = (az) => COMPASS[Math.round((((az % 360) + 360) % 360) / 22.5) % 16];

  function gl3D() {
    if (T3.failed || !window.THREE) return false;
    if (T3.r) return true;
    try {
      const c = document.createElement("canvas");
      if (!(c.getContext("webgl2") || c.getContext("webgl"))) throw new Error("no WebGL");
      T3.r = new THREE.WebGLRenderer({ antialias: true, canvas: c });
    } catch { T3.failed = true; return false; }
    T3.r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    $("glBox").appendChild(T3.r.domElement);
    wireControls(T3.r.domElement);
    return true;
  }
  function wireControls(el) {
    let drag = null, moved = false, pinch = null;
    const pts = new Map();
    el.addEventListener("pointerdown", (ev) => {
      pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
      drag = { x: ev.clientX, y: ev.clientY }; moved = false; try { el.setPointerCapture(ev.pointerId); } catch {}
    });
    el.addEventListener("pointermove", (ev) => {
      if (!pts.has(ev.pointerId) || !T3.ctl) return;
      pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      const c = T3.ctl;
      if (pts.size === 2 && pinch) { const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y); zoom3D(pinch / Math.max(1, d)); pinch = d; moved = true; return; }
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      drag = { x: ev.clientX, y: ev.clientY };
      if (c.inside) { const k = c.fov / (T3.r.domElement.clientHeight || 500); c.lookAz -= dx * k; c.lookAlt = clamp(c.lookAlt + dy * k, -5, 89); }
      else { c.theta -= dx * 0.008; c.phi = clamp(c.phi - dy * 0.008, c.phiMin, c.phiMax); }
      placeCamera();
    });
    const up = (ev) => { if (pts.size === 1 && drag && !moved) pick3D(ev); pts.delete(ev.pointerId); if (pts.size < 2) pinch = null; if (!pts.size) drag = null; };
    el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", (ev) => { if (!T3.ctl) return; ev.preventDefault(); zoom3D(Math.exp(ev.deltaY * 0.001)); }, { passive: false });
    el.addEventListener("dblclick", () => T3.reset?.());
  }
  function zoom3D(f) {
    const c = T3.ctl; if (!c) return;
    if (c.inside) c.fov = clamp(c.fov * f, 25, 110); else if (c.tele) c.fov = clamp(c.fov * f, 0.2, 40); else c.r = clamp(c.r * f, c.rMin, c.rMax);
    placeCamera();
  }
  function placeCamera() {
    const c = T3.ctl; if (!c || !T3.cam) return;
    const fov = c.fov ?? 40;
    if (T3.cam.fov !== fov) { T3.cam.fov = fov; T3.cam.updateProjectionMatrix(); }
    if (c.inside) { T3.cam.position.set(0, 0.35, 0); T3.cam.lookAt(v3(c.lookAlt, c.lookAz)); T3.dirty = true; return; }
    T3.cam.position.set(c.target.x + c.r * Math.sin(c.phi) * Math.sin(c.theta), c.target.y + c.r * Math.cos(c.phi), c.target.z + c.r * Math.sin(c.phi) * Math.cos(c.theta));
    T3.cam.lookAt(c.target); T3.dirty = true;
  }
  function pick3D(ev) {
    if (!T3.pick.length) return;
    const r = T3.r.domElement.getBoundingClientRect(), m = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    const rc = new THREE.Raycaster(); rc.setFromCamera(m, T3.cam);
    const hit = rc.intersectObjects(T3.pick, false).find((h) => h.object.userData.e !== S.sel);
    if (hit && hit.object.userData.e && hit.object.userData.e !== S.sel) select(hit.object.userData.e);
  }
  function size3D() {
    const w = $("chartBox").clientWidth || 800, h = chartH();
    const cur = T3.r.getSize(new THREE.Vector2());
    if (cur.x !== w || cur.y !== h) { T3.r.setSize(w, h); if (T3.cam) { T3.cam.aspect = w / h; T3.cam.updateProjectionMatrix(); } T3.dirty = true; }
  }
  function start3D(kind, e, build) {
    stop3D();
    T3.scene = new THREE.Scene(); T3.cam = new THREE.PerspectiveCamera(40, 1, 0.02, 3000); T3.pick = [];
    size3D(); const s = T3.r.getSize(new THREE.Vector2()); T3.cam.aspect = s.x / s.y; T3.cam.updateProjectionMatrix();
    build(T3.scene);
    placeCamera();
    T3.key = kind + "|" + Core.logKey(e.planet.name, e.pred.tc) + "|" + S.date; T3.e = e;
    T3.refresh = () => { size3D(); T3.dirty = true; };
    let last = performance.now();
    const loop = (now) => {
      T3.raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      if (T3.tick) { T3.tick(dt); T3.dirty = true; }
      if (T3.dirty && T3.scene) {
        // labels that keep the same on-screen size (fraction of the view height) at any zoom or lens
        const k = 2 * Math.tan((T3.cam.fov * Core.D2R) / 2);
        for (const sp of T3.screenLabels || []) { const u = sp.userData.screen; sp.scale.set(u.f * u.ratio * k, u.f * k, 1); }
        T3.r.render(T3.scene, T3.cam); T3.dirty = false;
      }
    };
    T3.dirty = true; T3.raf = requestAnimationFrame(loop);
  }
  function stop3D() {
    cancelAnimationFrame(T3.raf); T3.raf = 0;
    Object.assign(T3, { key: null, e: null, onTime: null, tick: null, reset: null, refresh: null, ctl: null, pick: [], screenLabels: [] });
    if (T3.scene) {
      T3.scene.traverse((o) => { o.geometry?.dispose(); const m = o.material; (Array.isArray(m) ? m : m ? [m] : []).forEach((mm) => { mm.map?.dispose(); mm.dispose(); }); });
      T3.scene = null;
    }
  }
  function pal() {
    const n = isNight();
    return { bg: css("--canvasbg"), ground: n ? "#140000" : "#161d2b", grid: css("--line"), text: css("--text"), muted: css("--muted"), accent: css("--accent"),
      yellow: css("--yellow"), bad: n ? "#8a1a10" : "#e0584f", good: css("--good"), moon: n ? "#ff8060" : "#f2f0d8", twilight: n ? "#0a0000" : "#24365e" };
  }
  /** Text that always faces the camera. size = height in world units. */
  function label3D(text, color, size = 0.5, bg = null, screen = false) {
    const px = 48, font = `600 ${px}px Segoe UI, system-ui, sans-serif`, c = document.createElement("canvas"), g = c.getContext("2d");
    g.font = font; const w = Math.ceil(g.measureText(text).width) + 24, h = px + 20; c.width = w; c.height = h;
    if (bg) { g.fillStyle = bg; g.globalAlpha = 0.75; g.beginPath(); g.roundRect ? g.roundRect(0, 0, w, h, 12) : g.rect(0, 0, w, h); g.fill(); g.globalAlpha = 1; }
    g.font = font; g.fillStyle = color; g.textBaseline = "middle"; g.fillText(text, 12, h / 2 + 2);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.minFilter = THREE.LinearFilter;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true, sizeAttenuation: !screen }));
    sp.scale.set((size * w) / h, size, 1); sp.renderOrder = 10;
    if (screen) { sp.userData.screen = { f: size, ratio: w / h }; (T3.screenLabels ||= []).push(sp); }
    return sp;
  }
  function line3D(pts, color, opacity = 1, dashed = false) {
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    const m = dashed ? new THREE.LineDashedMaterial({ color, dashSize: 0.35, gapSize: 0.25, transparent: true, opacity }) : new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
    const l = new THREE.Line(g, m); if (dashed) l.computeLineDistances(); return l;
  }
  function tube3D(pts, radius, color, opacity = 1) {
    if (pts.length < 2) return null;
    const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), Math.min(400, Math.max(8, pts.length * 2)), radius, 8, false);
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: opacity >= 1 }));
  }
  function overlayHTML(html) { $("chartOverlay").innerHTML = html; }

  // ---------------------------------------------------------------- 3D sky dome
  const RD = 10;
  const v3 = (alt, az, r = RD) => { const a = alt * Core.D2R, z = az * Core.D2R; return new THREE.Vector3(r * Math.cos(a) * Math.sin(z), r * Math.sin(a), -r * Math.cos(a) * Math.cos(z)); };
  function nightSpan(n) {
    let a0 = 0, a1 = n.n - 1; while (a0 < n.n - 1 && n.sunAlt[a0] > 0) a0++; while (a1 > 0 && n.sunAlt[a1] > 0) a1--;
    return a0 < a1 ? [a0, a1] : [0, n.n - 1];
  }
  function sky3D(e) {
    const n = S.plan.night, cfg = S.cfg, P = pal(), [s0, s1] = nightSpan(n);
    start3D("sky", e, (sc) => {
      sc.background = new THREE.Color(P.bg);
      const ground = new THREE.Mesh(new THREE.CircleGeometry(RD * 1.22, 96), new THREE.MeshBasicMaterial({ color: P.ground }));
      ground.rotation.x = -Math.PI / 2; ground.position.y = -0.02; sc.add(ground);
      // compass rose on the ground
      sc.add(line3D(Array.from({ length: 181 }, (_, i) => v3(0, i * 2)), P.grid));
      for (let az = 0; az < 360; az += 15) sc.add(line3D([v3(0, az, RD), v3(0, az, RD * (az % 90 ? 1.04 : 1.08))], P.muted, 0.8));
      for (const [l, az] of [["N", 0], ["E", 90], ["S", 180], ["W", 270]]) { const sp = label3D(l, P.text, 1.1); sp.position.copy(v3(0, az, RD * 1.18)); sc.add(sp); }
      // below your limit: a red wall from the horizon up to the limit (mask or minimum altitude)
      const wall = [], lim = (az) => Core.horizonLimit(((az % 360) + 360) % 360, cfg);
      // shade the dome itself between the horizon and the limit, so it reads as "this part of the sky is out"
      for (let az = 0; az < 360; az += 3) for (let j = 0; j < 8; j++) {
        const L1 = lim(az), L2 = lim(az + 3), f0 = j / 8, f1 = (j + 1) / 8;
        const a = v3(L1 * f0, az), b = v3(L1 * f1, az), c = v3(L2 * f0, az + 3), d = v3(L2 * f1, az + 3);
        wall.push(a, b, c, b, d, c);
      }
      const wg = new THREE.BufferGeometry().setFromPoints(wall);
      sc.add(new THREE.Mesh(wg, new THREE.MeshBasicMaterial({ color: P.bad, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false })));
      sc.add(tube3D(Array.from({ length: 181 }, (_, i) => v3(lim(i * 2), i * 2)), 0.05, P.bad));
      // usable sky: a faint green cap above the limit
      const cap = [], N = 12;
      for (let az = 0; az < 360; az += 4) for (let j = 0; j < N; j++) {
        const L1 = lim(az), L2 = lim(az + 4), f0 = j / N, f1 = (j + 1) / N;
        const p = (L, az2, f) => v3(L + (90 - L) * f, az2, RD * 0.999);
        const a = p(L1, az, f0), b = p(L1, az, f1), c = p(L2, az + 4, f0), d = p(L2, az + 4, f1);
        cap.push(a, b, c, b, d, c);
      }
      sc.add(new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(cap), new THREE.MeshBasicMaterial({ color: P.good, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false })));
      // altitude rings + azimuth spokes
      for (const alt of [30, 60]) { sc.add(line3D(Array.from({ length: 181 }, (_, i) => v3(alt, i * 2)), P.grid, 0.6)); const sp = label3D(alt + "°", P.muted, 0.35); sp.position.copy(v3(alt + 1.5, 135)); sc.add(sp); }
      for (let az = 0; az < 360; az += 45) sc.add(line3D(Array.from({ length: 31 }, (_, i) => v3(i * 3, az)), P.grid, 0.35));
      // meridian (where the mount flips)
      const merPts = [...Array.from({ length: 46 }, (_, i) => v3(i * 2, 180, RD * 0.99)), ...Array.from({ length: 45 }, (_, i) => v3(88 - i * 2, 0, RD * 0.99))];
      sc.add(tube3D(merPts, 0.025, P.yellow, 0.6));
      const mer = label3D("meridian – the mount flips after crossing it", P.yellow, 0.36); mer.position.copy(v3(cfg.site.latitude > 0 ? 22 : 70, 180).add(new THREE.Vector3(0, 0.6, 0))); sc.add(mer);
      const zl = label3D("zenith", P.muted, 0.35); zl.position.set(0, RD + 0.5, 0); sc.add(zl);
      const minL = Math.min(...Array.from({ length: 36 }, (_, i) => lim(i * 10))), ll = label3D(`below your limit (${minL.toFixed(0)}°${cfg.horizon.mask && cfg.horizon.mask.length ? " + obstructions" : ""})`, P.bad, 0.36);
      ll.position.copy(v3(minL / 2, 200, RD * 1.01)); sc.add(ll);
      // tracks: the selected transit, plus the other transits in tonight's plan
      const evs = [e, ...S.plan.schedule.filter((x) => x !== e)];
      for (const ev of evs) {
        const me = ev === e, tr = ev.track, ii = Core.indexOf(n, ev.pred.ingress), ie = Core.indexOf(n, ev.pred.egress);
        const runs = (a, b) => { const out = []; let cur = []; for (let i = Math.max(a, s0); i <= Math.min(b, s1); i++) { if (tr.alt[i] > 0) cur.push(v3(tr.alt[i], tr.az[i], RD * 0.995)); else if (cur.length) { out.push(cur); cur = []; } } if (cur.length) out.push(cur); return out; };
        const layers = me ? [[s0, s1, 0.035, P.muted, 0.8], [ev.i0, ev.i1, 0.075, P.accent, 0.55], [ii, ie, 0.14, P.accent, 1]] : [[ev.i0, ev.i1, 0.04, P.muted, 0.6], [ii, ie, 0.08, P.muted, 0.9]];
        for (const [a, b, r, col, op] of layers) for (const run of runs(a, b)) { const m = tube3D(run, r, col, op); if (m) sc.add(m); }
        // a fat invisible tube along the observing window makes the track easy to click
        for (const run of runs(ev.i0, ev.i1)) { if (run.length < 2) continue; const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(run), Math.min(200, run.length * 2), 0.4, 6, false), new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide })); m.userData = { e: ev, mid: run[Math.floor(run.length / 2)] }; sc.add(m); T3.pick.push(m); }
        const ic = Core.indexOf(n, ev.pred.tc);
        if (!me && tr.alt[ic] > 0) { const sp = label3D(ev.planet.name, P.muted, 0.38); sp.position.copy(v3(tr.alt[ic] + 2.5, tr.az[ic])); sc.add(sp); }
      }
      // hour marks and direction on the selected track
      const tr = e.track;
      const placed = [];
      for (let ms = Math.ceil(Core.msFromJd(n.jd[s0]) / 3600000) * 3600000; Core.jdFromMs(ms) <= n.jd[s1]; ms += 3600000) {
        const i = Core.indexOf(n, Core.jdFromMs(ms)); if (tr.alt[i] < 1) continue;
        const at = v3(tr.alt[i], tr.az[i]), dot = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 8), new THREE.MeshBasicMaterial({ color: P.text })); dot.position.copy(at); sc.add(dot);
        if (placed.some((q) => q.distanceTo(at) < 1.6)) continue; // keep labels apart where the track bunches up near the zenith
        placed.push(at); const sp = label3D(hm(Core.jdFromMs(ms) + 1 / 86400), P.text, 0.5, P.bg); sp.position.copy(v3(tr.alt[i], tr.az[i], RD * 1.07)); sc.add(sp);
      }
      const ia = Math.min(e.i1, s1), ib = Math.max(s0, ia - 3);
      if (tr.alt[ia] > 0 && tr.alt[ib] > 0) {
        const from = v3(tr.alt[ib], tr.az[ib]), to = v3(tr.alt[ia], tr.az[ia]), cone = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.6, 16), new THREE.MeshBasicMaterial({ color: P.accent }));
        cone.position.copy(to); cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize()); sc.add(cone);
      }
      const ic = Core.indexOf(n, e.pred.tc), nameL = label3D(e.planet.name, P.accent, 0.5, P.bg); nameL.position.copy(v3(tr.alt[ic] + 4, tr.az[ic])); if (tr.alt[ic] > 0) sc.add(nameL);
      // markers that follow the time slider
      const tgt = new THREE.Mesh(new THREE.SphereGeometry(0.26, 20, 14), new THREE.MeshBasicMaterial({ color: P.text })); sc.add(tgt);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.04, 8, 32), new THREE.MeshBasicMaterial({ color: P.text })); sc.add(ring);
      const moon = new THREE.Mesh(new THREE.SphereGeometry(0.5, 24, 16), new THREE.MeshBasicMaterial({ color: P.moon, transparent: true })); sc.add(moon);
      let moonL = null;
      const bgDark = new THREE.Color(P.bg), bgTw = new THREE.Color(P.twilight);
      T3.onTime = (jd) => {
        const i = Core.indexOf(n, jd), alt = tr.alt[i], az = tr.az[i];
        tgt.visible = ring.visible = alt > 0;
        tgt.position.copy(v3(Math.max(0, alt), az)); ring.position.copy(tgt.position); ring.lookAt(0, 0, 0);
        const m = Core.altAz(n.moonRa[i], n.moonDec[i], n.lst[i], cfg.site.latitude), mAlt = n.moonAlt[i], ill = n.moonIllum[i];
        moon.visible = mAlt > 0; moon.position.copy(v3(Math.max(0, mAlt), m.az)); moon.material.opacity = 0.35 + 0.65 * ill;
        if (moonL) { sc.remove(moonL); moonL.material.map.dispose(); moonL.material.dispose(); }
        moonL = label3D(`Moon ${Math.round(ill * 100)}%`, P.muted, 0.36); moonL.position.copy(v3(Math.max(0, mAlt) + 2.6, m.az)); moonL.visible = mAlt > 0; sc.add(moonL);
        const sun = n.sunAlt[i]; sc.background = bgDark.clone().lerp(bgTw, clamp((sun + 18) / 18, 0, 1));
        const phase = jd < e.obsStart ? `${fmtDur(Core.msFromJd(e.obsStart - jd))} before imaging starts` : jd <= e.pred.ingress ? "baseline before ingress" : jd <= e.pred.egress ? "in transit" : jd <= e.obsEnd ? "baseline after egress" : "after the observation";
        $("chartTimeLabel").textContent = hm(jd);
        $("skyNow").innerHTML = alt > 0
          ? `<b>${esc(e.planet.name)}</b> at ${hm(jd)}: altitude <b>${alt.toFixed(0)}°</b>, azimuth ${az.toFixed(0)}° (${compass16(az)}) · ${phase}${alt < Core.horizonLimit(az, cfg) ? ' · <span style="color:var(--bad)">below your limit</span>' : ""}`
          : `<b>${esc(e.planet.name)}</b> is below the horizon at ${hm(jd)}`;
        $("skyNow").innerHTML += `<br><span class="muted">Moon ${mAlt > 0 ? `${mAlt.toFixed(0)}° up, ${Math.round(ill * 100)}% lit` : "down"} · Sun ${sun.toFixed(0)}°</span>`;
        T3.dirty = true;
      };
      // time slider: sunset → sunrise
      const sl = $("chartSlider"); sl.min = n.jd[s0]; sl.max = n.jd[s1]; $("chartTime").hidden = false;
      const now = Core.jdFromMs(nowMs()), t0 = S.chartT && S.chartT >= n.jd[s0] && S.chartT <= n.jd[s1] && T3.lastE === e ? S.chartT : now >= n.jd[s0] && now <= n.jd[s1] ? now : e.pred.tc;
      T3.lastE = e;
      // camera: behind you, looking towards where the target transits
      const azc = tr.az[ic] ?? 180;
      const altc = Math.max(0, tr.alt[ic] ?? 45);
      const modes = {
        garden: () => ({ inside: true, lookAz: azc, lookAlt: clamp(altc * 0.55, 12, 50), fov: 85 }),
        outside: () => ({ target: new THREE.Vector3(0, 2, 0), theta: Math.atan2(-Math.sin(azc * Core.D2R), Math.cos(azc * Core.D2R)), phi: 0.72, r: 31, rMin: 6, rMax: 70, phiMin: 0.02, phiMax: 1.52 }),
        above: () => ({ target: new THREE.Vector3(0, 0, 0), theta: 0, phi: 0.02, r: 34, rMin: 6, rMax: 70, phiMin: 0.02, phiMax: 1.52 }),
      };
      const setMode = (m) => { S.skyMode = m; store.set("skyMode", m); T3.ctl = modes[m](); placeCamera(); document.querySelectorAll("#chartOverlay button[data-o]").forEach((b) => b.classList.toggle("on", b.dataset.o === m)); };
      T3.reset = () => setMode(S.skyMode || "garden");
      overlayHTML(`<div id="skyNow"></div><div class="ovl-btns"><button data-o="garden" title="Stand in the garden and look around: drag to look, scroll to zoom">In the garden</button><button data-o="outside" title="The whole dome from outside">Outside</button><button data-o="above" title="Looking straight down, north up">From above</button></div>`);
      document.querySelectorAll("#chartOverlay button[data-o]").forEach((b) => (b.onclick = () => setMode(b.dataset.o)));
      S.skyMode ??= store.get("skyMode", "garden");
      T3.reset();
      setTimeout(() => setChartTime(t0), 0);
    });
    $("chartHint").innerHTML = "<b>In the garden</b>: what you'd see looking up from the scope – drag to look around, scroll or pinch to zoom. <b>Outside</b> / <b>From above</b>: the whole sky as a dome with you in the middle. <b>Green</b> = sky you can use; <b>red</b> = below your altitude limit or obstructions; yellow line = the meridian. Thick blue = the transit, thinner = the baselines, dots = whole hours, the arrow = direction of travel. Click another transit's track to select it; double-click to reset the view. Move the time slider to see where the target and the Moon are at any moment.";
  }

  // ---------------------------------------------------------------- 3D orbit
  function orbitGeom(p) {
    const { k, b, bKnown } = geom(p), s = p.period && p.durationH ? Math.sin((Math.PI * p.durationH) / 24 / p.period) : 0, chord2 = (1 + k) ** 2 - b * b;
    const aRs = s > 0 && chord2 > 0 ? Math.sqrt(chord2 / (s * s) + b * b) : 8;
    return { k, b, bKnown, aRs, inc: Math.acos(Math.min(1, b / aRs)) * Core.R2D };
  }
  function fluxAt(d, k) {
    if (d >= 1 + k) return 1;
    const r = Math.min(d, 1), mu = Math.sqrt(1 - r * r), I = 1 - 0.4 * (1 - mu) - 0.25 * (1 - mu) ** 2, Im = 1 - 0.4 / 3 - 0.25 / 6;
    return 1 - (Core.overlapArea(d, k) / Math.PI) * (I / Im);
  }
  function orbit3D(e) {
    const p = e.planet, P = pal(), night = isNight(), G = orbitGeom(p), a = G.aRs, ci = Math.cos(G.inc * Core.D2R), si = Math.sin(G.inc * Core.D2R);
    const pos = (ph) => new THREE.Vector3(a * Math.sin(ph), -a * ci * Math.cos(ph), a * si * Math.cos(ph));
    const proj = (ph) => (Math.cos(ph) > 0 ? Math.hypot(a * Math.sin(ph), a * ci * Math.cos(ph)) : Infinity);
    const phW = Math.asin(Math.min(1, (1.8 + G.k) / a));
    $("chartTime").hidden = true;
    let ph = -phW * 1.4, paused = reduceMotion();
    start3D("orbit", e, (sc) => {
      sc.background = new THREE.Color(P.bg);
      // star with limb darkening (brightness falls towards the edge as seen from the camera)
      const star = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), new THREE.ShaderMaterial({
        uniforms: { c0: { value: new THREE.Color(night ? "#ff6a4a" : "#fff4d6") }, c1: { value: new THREE.Color(night ? "#5a0c06" : "#c8641e") } },
        vertexShader: "varying vec3 vN; void main(){ vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: "uniform vec3 c0; uniform vec3 c1; varying vec3 vN; void main(){ float mu = clamp(vN.z, 0.0, 1.0); float I = 1.0 - 0.4*(1.0-mu) - 0.25*(1.0-mu)*(1.0-mu); gl_FragColor = vec4(mix(c1, c0, I), 1.0); }",
      }));
      sc.add(star);
      const light = new THREE.PointLight(night ? "#ff7050" : "#fff2d0", 3, 0, 0); sc.add(light); sc.add(new THREE.AmbientLight("#ffffff", 0.12));
      // orbit
      sc.add(line3D(Array.from({ length: 361 }, (_, i) => pos((i * Math.PI) / 180)), P.muted, 0.8));
      // the column of starlight heading to Earth: a planet inside it transits
      const L = a * 1.5, col = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, L, 64, 1, true), new THREE.MeshBasicMaterial({ color: P.accent, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }));
      col.rotation.x = Math.PI / 2; col.position.z = L / 2; sc.add(col);
      const losLine = line3D([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, L)], P.accent, 0.5, true); sc.add(losLine);
      const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.5, 16), new THREE.MeshBasicMaterial({ color: P.accent })); arrow.position.z = L; arrow.rotation.x = Math.PI / 2; sc.add(arrow);
      const el = label3D("to Earth", P.accent, 0.04, null, true); el.position.set(0, 0.6, L); sc.add(el);
      // impact parameter: the planet's closest approach below the star's centre, seen from Earth
      sc.add(line3D([new THREE.Vector3(0, 0, 1.02), new THREE.Vector3(0, -G.b, a * si)], P.yellow, 0.9, true));
      const bl = label3D(`b = ${G.b.toFixed(2)}${G.bKnown ? "" : " (assumed)"}`, P.yellow, 0.034, null, true); bl.center.set(0, 0.5); bl.position.set(1.15, -G.b, a * si * 0.6); sc.add(bl);
      // planet
      const planet = new THREE.Mesh(new THREE.SphereGeometry(G.k, 32, 24), new THREE.MeshStandardMaterial({ color: night ? "#803020" : "#9aa8c0", emissive: night ? "#200404" : "#1c2230", roughness: 1, metalness: 0 })); sc.add(planet);
      const pl = label3D(p.name, P.text, 0.034, P.bg, true); pl.center.set(0.5, -0.6); sc.add(pl);
      T3.tick = (dt) => {
        if (!paused) { const near = Math.cos(ph) > 0 && Math.abs(Math.sin(ph)) * a < 1.8 + G.k; ph += dt * ((2 * Math.PI) / 14) * (near ? Math.min(1, 0.35 / a * 4) : 1); if (ph > Math.PI) ph -= 2 * Math.PI; }
        const v = pos(ph); planet.position.copy(v); pl.position.copy(v).add(new THREE.Vector3(0, G.k, 0));
        const head = T3.ctl && T3.ctl.tele && Math.abs(T3.ctl.theta) < 0.05 && Math.abs(T3.ctl.phi - Math.PI / 2) < 0.05; // looking along the line of sight
        arrow.visible = el.visible = losLine.visible = col.visible = !head;
        const f = fluxAt(proj(ph), G.k), fl = $("orbFlux"); if (fl) fl.textContent = f < 1 ? `−${((1 - f) * 1000).toFixed(1)} ppt` : "out of transit";
        drawMiniLC(ph);
      };
      // a distant camera with a long lens, like a telescope: no perspective exaggeration of the planet's size
      const far = a * 12 + 60, tele = (theta, phi) => ({ target: new THREE.Vector3(0, 0, 0), theta, phi, r: far, rMin: far, rMax: far, tele: true, fov: (2 * Math.atan(2.6 / far)) * Core.R2D, phiMin: 0.03, phiMax: Math.PI - 0.03 });
      T3.views = { reset: () => tele(0, Math.PI / 2), earth: () => tele(0, Math.PI / 2),
        side: () => ({ target: new THREE.Vector3(0, 0, 0), theta: Math.PI / 2, phi: Math.PI / 2 - 0.05, r: Math.max(9, a * 2.4), rMin: 2.2, rMax: a * 8 + 20, phiMin: 0.03, phiMax: Math.PI - 0.03 }),
        top: () => ({ target: new THREE.Vector3(0, 0, 0), theta: 0.3, phi: 0.35, r: Math.max(9, a * 3), rMin: 2.2, rMax: a * 8 + 20, phiMin: 0.03, phiMax: Math.PI - 0.03 }) };
      T3.reset = () => { T3.ctl = T3.views.reset(); placeCamera(); };
      T3.reset();
    });
    const tau = Core.ingressMin(e.pred), flat = tau == null ? null : e.pred.durMin - 2 * tau;
    overlayHTML(`<b>${esc(p.name)}</b> · R<sub>p</sub>/R<sub>★</sub> ${G.k.toFixed(3)} · b ${G.b.toFixed(2)}${G.bKnown ? "" : " <span class=\"muted\">(unknown – 0.5 drawn)</span>"} · a/R<sub>★</sub> ${G.aRs.toFixed(1)} · i ${G.inc.toFixed(1)}°
      <br><span class="muted">${tau == null ? (G.bKnown ? "grazing – no flat bottom" : "flat-bottom length unknown without b") : `ingress/egress ≈ ${tau.toFixed(0)} min · flat bottom ≈ ${flat.toFixed(0)} min`} · seen from Earth: <b id="orbFlux"></b></span>
      <br><canvas id="miniLC" width="260" height="70"></canvas>
      <div class="ovl-btns"><button data-o="earth">Earth's view</button><button data-o="side">Side view</button><button data-o="top">Whole orbit</button><button data-o="pause">${paused ? "Play" : "Pause"}</button></div>`);
    document.querySelectorAll("#chartOverlay button").forEach((b) => (b.onclick = () => {
      if (b.dataset.o === "pause") { paused = !paused; b.textContent = paused ? "Play" : "Pause"; return; }
      T3.ctl = T3.views[b.dataset.o](); placeCamera();
    }));
    // small light curve of the transit, with the planet's current position
    const mini = { pts: Array.from({ length: 161 }, (_, i) => { const x = -phW + (2 * phW * i) / 160; return [x, fluxAt(proj(x), G.k)]; }) };
    mini.min = Math.min(...mini.pts.map((q) => q[1]));
    function drawMiniLC(phNow) {
      const cv = $("miniLC"); if (!cv) return;
      const g = cv.getContext("2d"), w = cv.width, h = cv.height, X = (x) => 6 + ((x + phW) / (2 * phW)) * (w - 12), Y = (f) => 8 + ((1 - f) / Math.max(1e-6, 1 - mini.min)) * (h - 18);
      g.clearRect(0, 0, w, h); g.strokeStyle = css("--accent"); g.lineWidth = 2; g.beginPath();
      mini.pts.forEach(([x, f], i) => (i ? g.lineTo(X(x), Y(f)) : g.moveTo(X(x), Y(f)))); g.stroke();
      g.fillStyle = css("--muted"); g.font = "11px Segoe UI, system-ui, sans-serif"; g.textAlign = "right"; g.fillText("brightness seen from Earth", w - 6, h - 4); g.textAlign = "left";
      if (Math.cos(phNow) > 0 && Math.abs(phNow) <= phW) { g.fillStyle = css("--yellow"); g.beginPath(); g.arc(X(phNow), Y(fluxAt(proj(phNow), G.k)), 4.5, 0, 2 * Math.PI); g.fill(); }
    }
    $("chartHint").innerHTML = "The planet's orbit drawn to scale in units of the star's radius (a circular orbit fitted to the catalogue's duration, depth and impact parameter). <b>Earth's view</b> is what a perfect telescope would see: the planet crossing the star's face. <b>Side view</b> and <b>Whole orbit</b> show the blue column of starlight heading to Earth – while the planet is inside it, it blocks part of the star. <b>b</b> is how far below the star's centre it crosses – the bigger b, the shorter the flat bottom and the closer to grazing. Drag to turn, scroll to zoom.";
  }

/* ==========================================================================
   DHL/DPD/GLS Label Splitter — Browser-Portierung des Python-Tools (dhl_label_splitter.py)
   Verarbeitung komplett clientseitig mit pdf-lib (Aufteilen) + pdf.js (Vorschau/Autofit).
   ========================================================================== */
(function () {
  'use strict';

  // ----- Konstanten (1:1 aus dem Python-Tool, in PDF-Punkten) -----
  const mm2pt = (mm) => mm * 72 / 25.4;
  const DEFAULT_CROP = { x0: 4.24, y0: 483.99, x1: 595.5, y1: 784.9 };
  const CUT1_MM = 64.0, CUT2_MM = 123.0;
  const QL_W = 62.0, QL_H = 100.0, QL_MLR = 3.0, QL_MTB = 4.0;
  const BRIEF_CROP = { x0: 39.2, y0: 632.29, x1: 282.3, y1: 753.49 };
  const BRIEF_MARGIN = 2.0, BRIEF_ROTATE = 90;
  // DPD (z. B. Vinted Shop2Shop): A6-Label oben links auf A4. Gesucht wird in der
  // oberen linken Viertelseite, Autofit schneidet eng auf den Inhalt zu.
  // Als 1 Etikett hochkant (~0,59); geteilt in 3 Teile, jedes einzeln möglichst groß (~0,93).
  const DPD_REGION_A4 = { x0: 0, y0: 420.9, x1: 297.6, y1: 841.89 };
  const DPD_MARGIN = 2.0;
  // Schnitte an den beiden durchgehenden Trennlinien des DPD-Labels (Anteil der Höhe von oben):
  // 1) unter der Empfängeradresse, 2) unter DPD-Box/2D-Code → Barcode & 2D-Code bleiben ganz.
  const DPD_CUTS = [0.318, 0.594];
  const DPD_SNAP = 0.06; // Suchfenster ± Anteil der Höhe für die Trennlinie
  // Etikett 1 (nur Text, kein Code) darf quer gestreckt werden, damit es bis an den Rand geht
  const DPD_MAX_STRETCH = 1.5;
  // GLS (z. B. Vinted ShopReturnService): A6-Label mit 2D-Code oben und Adressbox darunter.
  // Als 1 Etikett hochkant (~0,73); geteilt in 3 Teile: 2D-Code · Kopf/Absender · Empfänger.
  // Schnitt 1 an der Linie unter dem 2D-Code, Schnitt 2 in der leeren Zeile zwischen
  // Absender und Kunden-ID/Empfänger (dort geht keine Schrift durch).
  const GLS_CUTS = [0.352, 0.533];
  const GLS_GAP = 0.05; // Suchfenster ± Anteil der Höhe für die leere Zeile

  const PRESETS = {
    paket:      { label: 'DHL Paket',      hint: '3 Streifen · 62×100 mm', mode: 'split3' },
    brief:      { label: 'DHL Brief',      hint: '1 Etikett · gedreht',     mode: 'single', rotate: BRIEF_ROTATE, margin: BRIEF_MARGIN, autofit: false },
    briefGross: { label: 'DHL Brief Groß', hint: '1 Etikett · Auto-Zoom',   mode: 'single', rotate: BRIEF_ROTATE, margin: BRIEF_MARGIN, autofit: true },
    dpd:        { label: 'DPD Paket',      hint: '3 Teile · groß · 62×100 mm', mode: 'dpd3', margin: { lr: QL_MLR, tb: QL_MTB } },
    dpdKlein:   { label: 'DPD Paket klein', hint: '1 Etikett · 62×100 mm',  mode: 'single', rotate: 0, margin: DPD_MARGIN, autofit: true, region: 'dpd', suffix: 'DPD' },
    gls:        { label: 'GLS Paket',      hint: '3 Teile · groß · 62×100 mm', mode: 'gls3', margin: { lr: QL_MLR, tb: QL_MTB } },
    glsKlein:   { label: 'GLS Paket klein', hint: '1 Etikett · Auto-Zoom · 62×100 mm', mode: 'gls', margin: { lr: QL_MLR, tb: QL_MTB } },
  };

  let pdfjsReady = false;
  function ensurePdfJs() {
    if (pdfjsReady) return;
    if (window.pdfjsLib) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
      pdfjsReady = true;
    }
  }

  // ----- DOM -----
  let fileBytes = null, fileName = '', activePreset = 'paket';
  const $ = (id) => document.getElementById(id);

  function init() {
    const dz = $('lblDrop'); if (!dz) return;
    const input = $('lblFile');

    dz.addEventListener('click', () => input.click());
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault(); dz.classList.remove('drag');
      const f = e.dataTransfer.files[0]; if (f) loadFile(f);
    });
    input.addEventListener('change', (e) => { const f = e.target.files[0]; if (f) loadFile(f); });

    document.querySelectorAll('.lbl-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        activePreset = btn.dataset.preset;
        document.querySelectorAll('.lbl-preset').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    $('lblProcess').addEventListener('click', process);
  }

  async function loadFile(file) {
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      status('Bitte eine PDF-Datei wählen.', 'err'); return;
    }
    fileBytes = new Uint8Array(await file.arrayBuffer());
    fileName = file.name.replace(/\.pdf$/i, '');
    $('lblDropText').textContent = file.name;
    $('lblDrop').classList.add('has-file');
    $('lblProcess').disabled = false;
    $('lblResults').innerHTML = '';
    status('Bereit zum Aufteilen.', 'ok');
  }

  function status(msg, kind) {
    const el = $('lblStatus');
    el.textContent = msg;
    el.className = 'lbl-status' + (kind ? ' ' + kind : '');
  }

  function reset() {
    fileBytes = null; fileName = '';
    const input = $('lblFile'); if (input) input.value = '';
    $('lblDrop').classList.remove('has-file');
    $('lblDropText').textContent = 'Label-PDF hierher ziehen';
    $('lblProcess').disabled = true;
    $('lblResults').innerHTML = '';
    status('Ziehe ein DHL-, DPD- oder GLS-Label-PDF hier rein.');
  }

  // ----- detect label area (Paket) -----
  function detectCrop(page) {
    const { width, height } = page.getSize();
    const mb = page.getMediaBox ? page.getMediaBox() : { x: 0, y: 0, width, height };
    if (Math.abs(width - 595.28) < 5 && Math.abs(height - 841.89) < 5) return { ...DEFAULT_CROP };
    return { x0: mb.x, y0: mb.y, x1: mb.x + mb.width, y1: mb.y + mb.height };
  }

  // ----- Suchbereich DPD: A4 → obere linke Viertelseite, sonst ganze Seite -----
  function dpdRegion(page) {
    const { width, height } = page.getSize();
    const isA4 = Math.abs(width - 595.28) < 5 && Math.abs(height - 841.89) < 5;
    if (isA4) return { ...DPD_REGION_A4 };
    return { x0: 0, y0: 0, x1: width, y1: height };
  }

  // ----- Autofit: engster Inhalts-Crop via pdf.js Raster -----
  async function autofitCrop(region, pad = 4, dpi = 200) {
    try {
      ensurePdfJs();
      if (!window.pdfjsLib) return region;
      const doc = await pdfjsLib.getDocument({ data: fileBytes.slice() }).promise;
      const page = await doc.getPage(1);
      const H = page.getViewport({ scale: 1 }).height;
      const scale = dpi / 72;
      const vp = page.getViewport({ scale });
      const cv = document.createElement('canvas');
      cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      await page.render({ canvasContext: ctx, viewport: vp }).promise;

      const sx = Math.max(0, Math.floor(region.x0 * scale));
      const ex = Math.min(cv.width, Math.ceil(region.x1 * scale));
      const syTop = Math.max(0, Math.floor((H - region.y1) * scale));
      const syBot = Math.min(cv.height, Math.ceil((H - region.y0) * scale));
      const w = ex - sx, h = syBot - syTop;
      if (w <= 0 || h <= 0) return region;
      const data = ctx.getImageData(sx, syTop, w, h).data;
      let minX = w, minY = h, maxX = -1, maxY = -1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) {
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < 0) return region;
      const cx0 = Math.max(region.x0, region.x0 + minX / scale - pad);
      const cx1 = Math.min(region.x1, region.x0 + (maxX + 1) / scale + pad);
      const yTop = Math.min(region.y1, region.y1 - minY / scale + pad);
      const yBot = Math.max(region.y0, region.y1 - (maxY + 1) / scale - pad);
      return { x0: cx0, y0: yBot, x1: cx1, y1: yTop };
    } catch (e) { return region; }
  }

  // ----- Seite 1 einmal rastern (für Linien-Suche und Autofit der DPD-Teile) -----
  async function rasterPage(dpi = 200) {
    ensurePdfJs();
    if (!window.pdfjsLib) return null;
    const doc = await pdfjsLib.getDocument({ data: fileBytes.slice() }).promise;
    const page = await doc.getPage(1);
    const H = page.getViewport({ scale: 1 }).height;
    const scale = dpi / 72;
    const vp = page.getViewport({ scale });
    const cv = document.createElement('canvas');
    cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return { ctx, W: cv.width, Hpx: cv.height, H, scale };
  }

  function regionPixels(r, region) {
    const sx = Math.max(0, Math.floor(region.x0 * r.scale));
    const ex = Math.min(r.W, Math.ceil(region.x1 * r.scale));
    const sy = Math.max(0, Math.floor((r.H - region.y1) * r.scale));
    const ey = Math.min(r.Hpx, Math.ceil((r.H - region.y0) * r.scale));
    const w = ex - sx, h = ey - sy;
    if (w <= 0 || h <= 0) return null;
    return { data: r.ctx.getImageData(sx, sy, w, h).data, w, h, sx, sy };
  }

  // Durchgehende Linien finden. axis 'h' → y-Werte (PDF-pt), axis 'v' → x-Werte (PDF-pt)
  function findRules(r, region, axis, minFill = 0.85) {
    const px = r && regionPixels(r, region);
    if (!px) return [];
    const { data, w, h } = px;
    const n = axis === 'h' ? h : w, m = axis === 'h' ? w : h;
    const dark = (x, y) => { const i = (y * w + x) * 4; return data[i] < 128 && data[i + 1] < 128 && data[i + 2] < 128; };
    const rules = [];
    let runStart = -1;
    for (let a = 0; a <= n; a++) {
      let cnt = 0;
      if (a < n) for (let b = 0; b < m; b++) if (axis === 'h' ? dark(b, a) : dark(a, b)) cnt++;
      const isRule = a < n && cnt / m >= minFill;
      if (isRule && runStart < 0) runStart = a;
      if (!isRule && runStart >= 0) {
        const mid = (runStart + a - 1) / 2;
        rules.push(axis === 'h' ? region.y1 - mid / r.scale : region.x0 + mid / r.scale);
        runStart = -1;
      }
    }
    return rules;
  }

  // Ziel-Position auf die nächste gefundene Linie im Fangbereich ziehen
  function snap(target, rules, tol) {
    let best = null;
    for (const v of rules) if (Math.abs(v - target) <= tol && (best === null || Math.abs(v - target) < Math.abs(best - target))) best = v;
    return best === null ? target : best;
  }

  // Engster Inhalts-Crop innerhalb eines Bereichs (auf schon gerasterter Seite)
  function tightCrop(r, region, pad = 2) {
    const px = r && regionPixels(r, region);
    if (!px) return region;
    const { data, w, h } = px;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    if (maxX < 0) return region;
    return {
      x0: Math.max(region.x0, region.x0 + minX / r.scale - pad),
      x1: Math.min(region.x1, region.x0 + (maxX + 1) / r.scale + pad),
      y1: Math.min(region.y1, region.y1 - minY / r.scale + pad),
      y0: Math.max(region.y0, region.y1 - (maxY + 1) / r.scale - pad),
    };
  }

  // Ein Teil möglichst groß auf 62×100 mm: hochkant oder 90° gedreht, je nachdem was größer wird
  async function buildPiece(srcPage, p, margin, name, stretch = 0) {
    const { PDFDocument, degrees } = PDFLib;
    const cw = p.x1 - p.x0, ch = p.y1 - p.y0;
    const lw_pt = mm2pt(QL_W), lh_pt = mm2pt(QL_H);
    // Ränder wie bei den DHL-Streifen (3 mm seitlich, 4 mm oben/unten): die druckt der
    // QL-700 vollständig; mit 2 mm wurde bei randvollen Teilen etwas abgeschnitten.
    const sw_pt = mm2pt(QL_W - 2 * margin.lr), sh_pt = mm2pt(QL_H - 2 * margin.tb);
    const ox = mm2pt(margin.lr), oy = mm2pt(margin.tb);
    const s0 = Math.min(sw_pt / cw, sh_pt / ch);
    const s90 = Math.min(sw_pt / ch, sh_pt / cw);
    const doc = await PDFDocument.create();
    const emb = await doc.embedPage(srcPage, { left: p.x0, bottom: p.y0, right: p.x1, top: p.y1 });
    const pg = doc.addPage([lw_pt, lh_pt]);
    if (stretch && s90 >= s0) {
      // Gedreht und in beiden Richtungen bis an den Rand: entlang (xs) und quer (ys) getrennt.
      // Nur für Teile ohne Barcode/2D-Code, Verzerrung auf maxStretch begrenzt.
      let xs = sh_pt / cw, ys = sw_pt / ch;
      if (ys / xs > stretch) ys = xs * stretch;
      if (xs / ys > stretch) xs = ys * stretch;
      const cx = ox + (sw_pt - ch * ys) / 2;
      const cy = oy + (sh_pt - cw * xs) / 2;
      pg.drawPage(emb, { x: cx + ch * ys, y: cy, xScale: xs, yScale: ys, rotate: degrees(90) });
    } else if (s90 > s0) {
      const sc = s90;
      const cx = ox + (sw_pt - ch * sc) / 2;
      const cy = oy + (sh_pt - cw * sc) / 2;
      pg.drawPage(emb, { x: cx + ch * sc, y: cy, xScale: sc, yScale: sc, rotate: degrees(90) });
    } else {
      const sc = s0;
      const cx = ox + (sw_pt - cw * sc) / 2;
      const cy = oy + (sh_pt - ch * sc) / 2;
      pg.drawPage(emb, { x: cx, y: cy, xScale: sc, yScale: sc });
    }
    return { name, bytes: await doc.save() };
  }

  // ----- DPD in 3 Teile auf 62×100 mm, jedes Teil so groß wie möglich -----
  // 1 Kopf + Empfänger + Absender/Depot (komplett) · 2 DPD-Box + 2D-Code · 3 Routing + Barcode
  async function buildDpd3(srcPage, margin) {
    const r = await rasterPage();
    const crop = r ? tightCrop(r, dpdRegion(srcPage), 4) : await autofitCrop(dpdRegion(srcPage));
    const ch = crop.y1 - crop.y0;
    const hRules = findRules(r, crop, 'h');
    const [cut1, cut2] = DPD_CUTS.map((f) => snap(crop.y1 - f * ch, hRules, DPD_SNAP * ch));

    const pieces = [
      { x0: crop.x0, x1: crop.x1, y1: crop.y1, y0: cut1, tag: 'Adressen', stretch: DPD_MAX_STRETCH },
      { x0: crop.x0, x1: crop.x1, y1: cut1, y0: cut2, tag: '2D-Code' },
      { x0: crop.x0, x1: crop.x1, y1: cut2, y0: crop.y0, tag: 'Barcode' },
    ];
    const out = [];
    for (let i = 0; i < pieces.length; i++) {
      const p = r ? tightCrop(r, pieces[i]) : pieces[i];
      out.push(await buildPiece(srcPage, p, margin, `${fileName}_DPD_${i + 1}_${pieces[i].tag}.pdf`, pieces[i].stretch || 0));
    }
    return out;
  }

  // ----- GLS: ganze Seite eng zuschneiden, als 1 Etikett möglichst groß (QL-Ränder) -----
  async function buildGls(srcPage, margin) {
    const { width, height } = srcPage.getSize();
    const page = { x0: 0, y0: 0, x1: width, y1: height };
    const r = await rasterPage();
    const crop = r ? tightCrop(r, page, 2) : await autofitCrop(page);
    return [await buildPiece(srcPage, crop, margin, `${fileName}_GLS.pdf`)];
  }

  // Mitte der längsten leeren Strecke in [yLo, yHi] (PDF-pt) → dort schneiden, ohne Schrift zu treffen.
  // Längste Strecke statt erste leere Zeile: gedrehte Schrift hat zwischen den Buchstaben
  // auch einzelne leere Zeilen, ein Schnitt dort würde mitten durch das Wort gehen.
  function emptiestRow(r, region, yLo, yHi) {
    const px = r && regionPixels(r, { ...region, y0: yLo, y1: yHi });
    if (!px) return (yLo + yHi) / 2;
    const { data, w, h } = px;
    const counts = [];
    for (let y = 0; y < h; y++) {
      let cnt = 0;
      for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; if (data[i] < 200) cnt++; }
      counts.push(cnt);
    }
    const min = Math.min(...counts);
    let bestStart = 0, bestLen = 0, start = -1;
    for (let y = 0; y <= h; y++) {
      const empty = y < h && counts[y] <= min; // nur Rahmenlinien, keine Schrift
      if (empty && start < 0) start = y;
      if (!empty && start >= 0) {
        if (y - start > bestLen) { bestLen = y - start; bestStart = start; }
        start = -1;
      }
    }
    return yHi - (bestStart + (bestLen - 1) / 2) / r.scale;
  }

  // ----- GLS in 3 Teile auf 62×100 mm, jedes Teil so groß wie möglich -----
  async function buildGls3(srcPage, margin) {
    const { width, height } = srcPage.getSize();
    const page = { x0: 0, y0: 0, x1: width, y1: height };
    const r = await rasterPage();
    const crop = r ? tightCrop(r, page, 2) : await autofitCrop(page);
    const ch = crop.y1 - crop.y0;
    const hRules = findRules(r, crop, 'h');
    const cut1 = snap(crop.y1 - GLS_CUTS[0] * ch, hRules, DPD_SNAP * ch);
    const t2 = crop.y1 - GLS_CUTS[1] * ch;
    const cut2 = r ? emptiestRow(r, crop, t2 - GLS_GAP * ch, t2 + GLS_GAP * ch) : t2;

    const pieces = [
      // knapp über der Linie enden, sonst zieht die Linie den Code-Zuschnitt auf volle Breite
      { x0: crop.x0, x1: crop.x1, y1: crop.y1, y0: cut1 + 1.5, tag: '2D-Code' },
      { x0: crop.x0, x1: crop.x1, y1: cut1, y0: cut2, tag: 'Absender', stretch: DPD_MAX_STRETCH },
      { x0: crop.x0, x1: crop.x1, y1: cut2, y0: crop.y0, tag: 'Empfaenger', stretch: DPD_MAX_STRETCH },
    ];
    const out = [];
    for (let i = 0; i < pieces.length; i++) {
      const p = r ? tightCrop(r, pieces[i]) : pieces[i];
      out.push(await buildPiece(srcPage, p, margin, `${fileName}_GLS_${i + 1}_${pieces[i].tag}.pdf`, pieces[i].stretch || 0));
    }
    return out;
  }

  // ----- split3 (Paket) -----
  async function buildSplit3(srcPage, crop) {
    const { PDFDocument } = PDFLib;
    const x0 = crop.x0, y0 = crop.y0, x1 = crop.x1, y1 = crop.y1;
    const lh = y1 - y0;
    const cut1 = x0 + mm2pt(CUT1_MM), cut2 = x0 + mm2pt(CUT2_MM);
    const strips = [[x0, cut1], [cut1, cut2], [cut2, x1]];
    const lw_pt = mm2pt(QL_W), lh_pt = mm2pt(QL_H);
    const sw_pt = mm2pt(QL_W - 2 * QL_MLR), sh_pt = mm2pt(QL_H - 2 * QL_MTB);
    const ox = mm2pt(QL_MLR), oy = mm2pt(QL_MTB);
    const out = [];
    for (let i = 0; i < strips.length; i++) {
      const [sx0, sx1] = strips[i];
      const sw = sx1 - sx0;
      const doc = await PDFDocument.create();
      const emb = await doc.embedPage(srcPage, { left: sx0, bottom: y0, right: sx1, top: y1 });
      const pg = doc.addPage([lw_pt, lh_pt]);
      const sc = Math.min(sw_pt / sw, sh_pt / lh);
      const cx = ox + (sw_pt - sw * sc) / 2;
      const cy = i < 2 ? oy + (sh_pt - lh * sc) : oy + (sh_pt - lh * sc) / 2;
      pg.drawPage(emb, { x: cx, y: cy, xScale: sc, yScale: sc });
      out.push({ name: `${fileName}_Streifen_${i + 1}.pdf`, bytes: await doc.save() });
    }
    return out;
  }

  // ----- single (Brief / Brief Groß), rotate 90 -----
  async function buildSingle(srcPage, crop, rotate, margin, suffix = 'Brief') {
    const { PDFDocument, degrees } = PDFLib;
    const cw = crop.x1 - crop.x0, ch = crop.y1 - crop.y0;
    const lw_pt = mm2pt(QL_W), lh_pt = mm2pt(QL_H);
    const sw_pt = mm2pt(QL_W - 2 * margin), sh_pt = mm2pt(QL_H - 2 * margin);
    const ox = mm2pt(margin), oy = mm2pt(margin);
    const effW = (rotate === 90 || rotate === 270) ? ch : cw;
    const effH = (rotate === 90 || rotate === 270) ? cw : ch;
    const sc = Math.min(sw_pt / effW, sh_pt / effH);

    const doc = await PDFDocument.create();
    const emb = await doc.embedPage(srcPage, { left: crop.x0, bottom: crop.y0, right: crop.x1, top: crop.y1 });
    const pg = doc.addPage([lw_pt, lh_pt]);

    if (rotate === 90) {
      const cx = ox + (sw_pt - ch * sc) / 2;
      const cy = oy + (sh_pt - cw * sc) / 2;
      pg.drawPage(emb, { x: cx + ch * sc, y: cy, xScale: sc, yScale: sc, rotate: degrees(90) });
    } else if (rotate === 270) {
      const cx = ox + (sw_pt - ch * sc) / 2;
      const cy = oy + (sh_pt - cw * sc) / 2;
      pg.drawPage(emb, { x: cx, y: cy + cw * sc, xScale: sc, yScale: sc, rotate: degrees(270) });
    } else {
      const cx = ox + (sw_pt - cw * sc) / 2;
      const cy = oy + (sh_pt - ch * sc) / 2;
      pg.drawPage(emb, { x: cx, y: cy, xScale: sc, yScale: sc });
    }
    return [{ name: `${fileName}_${suffix}.pdf`, bytes: await doc.save() }];
  }

  // ----- Hauptablauf -----
  async function process() {
    if (!fileBytes) return;
    if (!window.PDFLib) { status('PDF-Bibliothek lädt noch – kurz warten und erneut klicken.', 'err'); return; }
    const preset = PRESETS[activePreset];
    status('Wird verarbeitet …');
    $('lblProcess').disabled = true;
    try {
      const srcDoc = await PDFLib.PDFDocument.load(fileBytes.slice(), { ignoreEncryption: true });
      const srcPage = srcDoc.getPage(0);
      let outputs;
      if (preset.mode === 'split3') {
        outputs = await buildSplit3(srcPage, detectCrop(srcPage));
      } else if (preset.mode === 'dpd3') {
        outputs = await buildDpd3(srcPage, preset.margin);
      } else if (preset.mode === 'gls3') {
        outputs = await buildGls3(srcPage, preset.margin);
      } else if (preset.mode === 'gls') {
        outputs = await buildGls(srcPage, preset.margin);
      } else {
        let crop = preset.region === 'dpd' ? dpdRegion(srcPage) : { ...BRIEF_CROP };
        if (preset.autofit) crop = await autofitCrop(crop);
        outputs = await buildSingle(srcPage, crop, preset.rotate, preset.margin, preset.suffix);
      }
      await renderResults(outputs);
      status(`Fertig — ${outputs.length} Etikett${outputs.length > 1 ? 'en' : ''} erstellt.`, 'ok');
    } catch (e) {
      console.error(e);
      status('Fehler beim Verarbeiten: ' + (e.message || e), 'err');
    } finally {
      $('lblProcess').disabled = false;
    }
  }

  // ----- Ergebnis-Karten + Vorschau -----
  async function renderResults(outputs) {
    const wrap = $('lblResults');
    wrap.innerHTML = '';
    const bar = document.createElement('div');
    bar.className = 'lbl-allbar';
    let barHtml = '';
    if (outputs.length > 1) {
      barHtml += `<button class="btn-add" id="lblPrintAll">Alle drucken</button>
                  <button class="btn btn-secondary" id="lblDlAll">Alle herunterladen</button>`;
    }
    barHtml += `<button class="btn btn-secondary lbl-reset" id="lblReset">↺ Zurücksetzen</button>`;
    bar.innerHTML = barHtml;
    wrap.appendChild(bar);
    if (outputs.length > 1) {
      bar.querySelector('#lblPrintAll').addEventListener('click', () => printAll(outputs));
      bar.querySelector('#lblDlAll').addEventListener('click', () => outputs.forEach((o) => download(o)));
    }
    bar.querySelector('#lblReset').addEventListener('click', reset);
    const grid = document.createElement('div');
    grid.className = 'lbl-grid';
    wrap.appendChild(grid);

    for (const o of outputs) {
      const card = document.createElement('div');
      card.className = 'lbl-card';
      card.innerHTML = `
        <div class="lbl-prev"><canvas></canvas></div>
        <div class="lbl-name">${o.name}</div>
        <div class="lbl-actions">
          <button class="btn-add lbl-print">Drucken</button>
          <button class="btn btn-secondary lbl-dl">Download</button>
        </div>`;
      grid.appendChild(card);
      card.querySelector('.lbl-print').addEventListener('click', () => printPdf(o.bytes));
      card.querySelector('.lbl-dl').addEventListener('click', () => download(o));
      renderPreview(o.bytes, card.querySelector('canvas'));
    }
  }

  async function renderPreview(bytes, canvas) {
    try {
      ensurePdfJs();
      if (!window.pdfjsLib) return;
      const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
      const page = await doc.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const scale = 190 / base.width;
      const vp = page.getViewport({ scale });
      canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    } catch (e) { /* preview optional */ }
  }

  // ----- Download / Drucken -----
  function download(o) {
    const url = URL.createObjectURL(new Blob([o.bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url; a.download = o.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function printPdf(bytes) {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    iframe.src = url;
    iframe.onload = () => { try { iframe.contentWindow.focus(); iframe.contentWindow.print(); } catch (e) {} };
    document.body.appendChild(iframe);
    setTimeout(() => { iframe.remove(); URL.revokeObjectURL(url); }, 60000);
  }

  async function mergePdfs(outputs) {
    const { PDFDocument } = PDFLib;
    const merged = await PDFDocument.create();
    for (const o of outputs) {
      const d = await PDFDocument.load(o.bytes);
      const pages = await merged.copyPages(d, d.getPageIndices());
      pages.forEach((p) => merged.addPage(p));
    }
    return await merged.save();
  }

  // Alle Etiketten in EIN mehrseitiges PDF zusammenführen und in einem Job drucken
  // (mehrere getrennte Druckdialoge blockieren sich gegenseitig → nur der erste käme).
  async function printAll(outputs) {
    try {
      const bytes = await mergePdfs(outputs);
      printPdf(bytes);
    } catch (e) {
      console.error(e);
      printPdf(outputs[0].bytes);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();


(() => {
'use strict';
const $ = s => document.querySelector(s);
const PARSE_VER = 7;
const FONTS = { literata: "'Literata', Georgia, serif", georgia: "Georgia, 'Times New Roman', serif", sans: "'Inter', system-ui, -apple-system, sans-serif" };

// run the PDF engine on a background thread; if this browser refuses, fall back to running it on the page
const PDF_WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
const workerReady = (async () => {
  try {
    const src = URL.createObjectURL(new Blob(['try{importScripts(' + JSON.stringify(PDF_WORKER_URL) + ');postMessage("pr-ok")}catch(e){postMessage("pr-no")}'], { type: 'text/javascript' }));
    const w = await new Promise(res => {
      let wk; try { wk = new Worker(src); } catch (e) { res(null); return; }
      const t = setTimeout(() => { wk.terminate(); res(null); }, 20000);
      wk.addEventListener('message', function on(e) { if (e.data === 'pr-ok' || e.data === 'pr-no') { clearTimeout(t); wk.removeEventListener('message', on); if (e.data === 'pr-ok') res(wk); else { wk.terminate(); res(null); } } });
      wk.addEventListener('error', () => { clearTimeout(t); wk.terminate(); res(null); });
    });
    if (w) { pdfjsLib.GlobalWorkerOptions.workerPort = w; return 'background'; }
  } catch (e) {}
  await new Promise(res => { const sc = document.createElement('script'); sc.src = PDF_WORKER_URL; sc.onload = sc.onerror = res; document.head.appendChild(sc); });
  try { pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL; } catch (e) {}
  return 'page';
})();

/* ---------------- storage helpers ---------------- */
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};
let idbP = null;
function idb() {
  if (!idbP) idbP = new Promise(res => {
    try {
      const r = indexedDB.open('pocket-reader', 1);
      r.onupgradeneeded = () => { const d = r.result; ['files', 'cache', 'books'].forEach(n => { if (!d.objectStoreNames.contains(n)) d.createObjectStore(n); }); };
      r.onsuccess = () => res(r.result); r.onerror = () => res(null); r.onblocked = () => res(null);
    } catch (e) { res(null); }
  });
  return idbP;
}
async function iop(store, mode, fn) {
  const d = await idb(); if (!d) return undefined;
  return new Promise(res => {
    try { const req = fn(d.transaction(store, mode).objectStore(store)); req.onsuccess = () => res(req.result); req.onerror = () => res(undefined); }
    catch (e) { res(undefined); }
  });
}
const iget = (s, k) => iop(s, 'readonly', o => o.get(k));
const iput = (s, k, v) => iop(s, 'readwrite', o => o.put(v, k));
const idel = (s, k) => iop(s, 'readwrite', o => o.delete(k));
const iall = s => iop(s, 'readonly', o => o.getAll());

/* ---------------- cloud (claude) ---------------- */
let DB = null, UID = null, ASSETS = null;
const coll = () => DB.collection('data/users/' + UID);
const writing = {};
function plain(m) {
  const o = { title: m.title, fileName: m.fileName, size: m.size, para: m.para || 0, page: m.page || 1, pct: m.pct || 0, added: m.added || 0, opened: m.opened || 0, updated: m.updated || 0 };
  if (m.assetId) o.assetId = m.assetId;
  if (m.mode) o.mode = m.mode;
  if (m.pendText) { o.pendText = m.pendText; o.pendPg = m.pendPg || 1; }
  return o;
}
async function dbWrite(m) {
  if (!DB) return;
  const id = m.id;
  if (writing[id]) { writing[id].dirty = true; return; }
  writing[id] = { dirty: false };
  try {
    do { writing[id].dirty = false; await coll().doc(id).set(plain(state.books.get(id) || m)); } while (writing[id].dirty);
  } catch (e) { /* stays saved locally */ }
  finally { delete writing[id]; }
}
async function initCloud() {
  try {
    if (!window.claude || typeof window.claude.use !== 'function') return;
    const [db, user, assets] = await Promise.all([claude.use('db'), claude.use('user'), claude.use('assets')]);
    ASSETS = assets || null;
    if (!db || !user) return;
    const id = await user.id();
    if (!id) return;
    DB = db; UID = id;
    $('#syncNote').textContent = 'Your books and reading position sync across your devices.';
    let first = true;
    coll().onSnapshot(snap => {
      const seen = new Set();
      snap.docs.forEach(d => {
        const r = d.data(); if (!r) return;
        seen.add(d.id);
        const loc = state.books.get(d.id);
        if (!loc || (r.updated || 0) > (loc.updated || 0)) {
          const m = Object.assign({}, loc || {}, r, { id: d.id });
          if (state.book && state.book.id === d.id) { // don't jump while reading; keep only file pointers
            if (r.assetId) state.book.assetId = r.assetId;
            return;
          }
          state.books.set(d.id, m); iput('books', d.id, m);
        } else if (loc && !loc.assetId && r.assetId) { loc.assetId = r.assetId; iput('books', d.id, loc); }
      });
      if (first && !snap.metadata.fromCache) {
        first = false;
        state.books.forEach((m, id) => { if (!seen.has(id)) { dbWrite(m); maybeUpload(m); } });
      }
      renderLibrary();
    }, () => {});
  } catch (e) {}
}
async function maybeUpload(m) {
  if (!ASSETS || m.assetId || m._uploading || !m.size || m.size > 20 * 1024 * 1024) return;
  const buf = await iget('files', m.id); if (!buf) return;
  m._uploading = true;
  try {
    const a = await ASSETS.upload(new Blob([buf], { type: 'application/pdf' }));
    const cur = state.books.get(m.id) || m;
    cur.assetId = a.id; await saveMeta(cur, true);
  } catch (e) {} finally { m._uploading = false; }
}

/* ---------------- state ---------------- */
const state = {
  books: new Map(), book: null, pdf: null, parsed: null, cum: null, chunks: [], chunk: 0, page: 0, pages: 1,
  pageNum: 1, mode: 'text', W: 0, imgUrls: {}
};
function revokeImgs() { Object.values(state.imgUrls).forEach(u => { try { if (u) URL.revokeObjectURL(u); } catch (e) {} }); state.imgUrls = {}; }
state.preview = false;
const settings = Object.assign({ fs: 19, font: 'literata', lh: '1.6', margin: '24', theme: 'light' }, ls.get('pr:settings', {}));
function saveSettings() { ls.set('pr:settings', settings); }
function applySettings() {
  document.body.dataset.theme = settings.theme;
  const f = $('#flow');
  f.style.setProperty('--fs', settings.fs + 'px');
  f.style.setProperty('--lh', settings.lh);
  f.style.setProperty('--rf', FONTS[settings.font] || FONTS.literata);
  document.querySelectorAll('#fsSeg button').forEach(b => b.classList.toggle('on', +b.dataset.fs === +settings.fs));
  document.querySelectorAll('#setSheet .seg[data-key]').forEach(seg => {
    const k = seg.dataset.key, v = k === 'mode' ? state.mode : String(settings[k]);
    seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  });
  const meta = document.querySelector('meta[name=theme-color]');
}

/* ---------------- UI helpers ---------------- */
function busy(on, text) { $('#busy').classList.toggle('hidden', !on); if (text) $('#busyText').textContent = text; }
let toastT;
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.add('hidden'), 2600); }
function openSheet(id) { closeSheets(); $('#scrim').classList.remove('hidden'); $(id).classList.remove('hidden'); }
function closeSheets() { $('#scrim').classList.add('hidden'); document.querySelectorAll('.sheet').forEach(s => s.classList.add('hidden')); }
function dialog(title, msg, buttons) {
  $('#dlgTitle').textContent = title; $('#dlgMsg').textContent = msg;
  const box = $('#dlgBtns'); box.innerHTML = '';
  buttons.forEach(b => {
    if (b.pickFor) {
      const el = document.createElement('label'); el.className = 'btn ' + (b.cls || ''); el.style.textAlign = 'center'; el.textContent = b.label;
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'application/pdf,.pdf'; inp.className = 'pick';
      inp.onchange = e => { const f = e.target.files && e.target.files[0]; closeSheets(); if (f) handleFile(f, b.pickFor); };
      el.appendChild(inp); box.appendChild(el); return;
    }
    const el = document.createElement('button'); el.className = 'btn ' + (b.cls || ''); el.textContent = b.label; el.onclick = () => { closeSheets(); b.fn && b.fn(); }; box.appendChild(el);
  });
  openSheet('#dlgSheet');
}
$('#scrim').onclick = closeSheets;
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); }
function ago(t) {
  if (!t) return 'Not started';
  const s = (Date.now() - t) / 1000;
  if (s < 90) return 'Read just now';
  if (s < 3600) return 'Read ' + Math.round(s / 60) + ' min ago';
  if (s < 86400) return 'Read ' + Math.round(s / 3600) + ' h ago';
  const d = Math.round(s / 86400); return 'Read ' + (d === 1 ? 'yesterday' : d + ' days ago');
}

/* ---------------- library ---------------- */
function renderLibrary() {
  const list = [...state.books.values()].sort((a, b) => (b.opened || b.added || 0) - (a.opened || a.added || 0));
  const box = $('#books'); box.innerHTML = '';
  $('#empty').classList.toggle('hidden', list.length > 0);
  list.forEach(m => {
    const row = document.createElement('div');
    row.className = 'book'; row.setAttribute('role', 'button');
    const pct = Math.round((m.pct || 0) * 100);
    row.innerHTML = `<div class="cover"></div><div class="binfo"><div class="btitle"></div><div class="bmeta"></div><div class="prog"><i style="width:${pct}%"></i></div></div><button class="bmore" aria-label="Options">⋯</button>`;
    row.querySelector('.cover').textContent = (m.title || '?').trim().charAt(0).toUpperCase();
    row.querySelector('.btitle').textContent = m.title;
    row.querySelector('.bmeta').textContent = (m.opened ? pct + '% · ' : '') + ago(m.opened);
    row.onclick = e => { if (e.target.closest('.bmore')) return; openBook(m.id); };
    row.querySelector('.bmore').onclick = () => bookMenu(m);
    box.appendChild(row);
  });
}
function bookMenu(m) {
  dialog(m.title, Math.round((m.pct || 0) * 100) + '% read', [
    { label: 'Highlights', fn: () => openHL(m.id) },
    { label: 'Start from the beginning', fn: async () => { m.para = 0; m.page = 1; m.pct = 0; m.updated = Date.now(); await saveMeta(m, true); renderLibrary(); } },
    { label: 'Remove from library', cls: 'danger', fn: () => dialog('Remove this book?', 'Your reading position and the stored copy of the PDF will be deleted. The original file on your phone is not touched.', [
      { label: 'Remove', cls: 'danger', fn: () => removeBook(m) }, { label: 'Cancel' }]) },
    { label: 'Cancel' }
  ]);
}
async function removeBook(m) {
  state.books.delete(m.id);
  await Promise.all([idel('books', m.id), idel('files', m.id), idel('cache', m.id)]);
  try { await iop('cache', 'readwrite', o => o.delete(IDBKeyRange.bound(m.id + ':img:', m.id + ':img:\uffff'))); } catch (e) {}
  await idel('cache', 'hl:' + m.id); delete HL.cache[m.id];
  if (DB) { try { await coll().doc(m.id).delete(); } catch (e) {} try { await hlRef(m.id).delete(); } catch (e) {} }
  if (ASSETS && m.assetId) { try { await ASSETS.delete(m.assetId); } catch (e) {} }
  renderLibrary();
}
async function saveMeta(m, cloudNow) {
  state.books.set(m.id, m);
  const copy = Object.assign({}, m); delete copy._uploading;
  await iput('books', m.id, copy);
  if (cloudNow) dbWrite(m);
}

$('#fileIn').addEventListener('change', e => {
  const file = e.target.files && e.target.files[0];
  if (file) handleFile(file, null);
  try { e.target.value = ''; } catch (err) {}
});
async function handleFile(file, forId) {
  if (!/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name)) { toast('Please choose a PDF file'); return; }
  busy(true, 'Opening ' + file.name + '…');
  try {
    const buf = await file.arrayBuffer();
    const id = forId || ('b' + hash(file.name + '|' + file.size));
    const m = state.books.get(id) || { id, title: file.name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim(), fileName: file.name, size: file.size, added: Date.now(), para: 0, page: 1, pct: 0, updated: 0 };
    m.size = file.size;
    await iput('files', id, buf);
    await saveMeta(m, true);
    renderLibrary();
    maybeUpload(m);
    await openBook(id, buf);
  } catch (err) { busy(false); toast('Could not open that file'); }
}

/* ---------------- PDF text extraction ---------------- */
function median(a) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }
const MAX_IMGS = 600;
function findImages(opList) {
  const O = pdfjsLib.OPS, out = [];
  if (!opList) return out;
  let ctm = [1, 0, 0, 1, 0, 0]; const stack = [];
  const mul = (m, t) => [m[0] * t[0] + m[2] * t[1], m[1] * t[0] + m[3] * t[1], m[0] * t[2] + m[2] * t[3], m[1] * t[2] + m[3] * t[3], m[0] * t[4] + m[2] * t[5] + m[4], m[1] * t[4] + m[3] * t[5] + m[5]];
  const paints = new Set([O.paintImageXObject, O.paintInlineImageXObject, O.paintImageMaskXObject, O.paintJpegXObject].filter(v => v != null));
  const fn = opList.fnArray, ar = opList.argsArray;
  for (let k = 0; k < fn.length; k++) {
    const f = fn[k];
    if (f === O.save) stack.push(ctm);
    else if (f === O.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (f === O.transform) ctm = mul(ctm, ar[k]);
    else if (f === O.paintFormXObjectBegin) { stack.push(ctm); const m = ar[k] && ar[k][0]; if (m && m.length === 6) ctm = mul(ctm, m); }
    else if (f === O.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (paints.has(f)) {
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]);
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      out.push({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
    }
  }
  return out;
}
function mergeRects(rs, tol) {
  let changed = true; rs = rs.slice();
  while (changed) {
    changed = false;
    for (let i = 0; i < rs.length && !changed; i++) for (let j = i + 1; j < rs.length; j++) {
      const a = rs[i], b = rs[j];
      if (a.x0 - tol <= b.x1 && b.x0 - tol <= a.x1 && a.y0 - tol <= b.y1 && b.y0 - tol <= a.y1) {
        rs[i] = { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
        rs.splice(j, 1); changed = true; break;
      }
    }
  }
  return rs;
}
async function cropImages(pg, rects, saveImg, startKey) {
  const maxW = Math.max(...rects.map(r => r.x1 - r.x0));
  const scale = Math.max(1.5, Math.min(3, 1200 / Math.max(1, maxW)));
  const vp = pg.getViewport({ scale });
  const cv = document.createElement('canvas'); cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
  const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  await pg.render({ canvasContext: ctx, viewport: vp }).promise;
  let key = startKey;
  for (const r of rects) {
    const q = vp.convertToViewportRectangle([r.x0, r.y0, r.x1, r.y1]);
    const X = Math.max(0, Math.floor(Math.min(q[0], q[2]))), Y = Math.max(0, Math.floor(Math.min(q[1], q[3])));
    const W = Math.min(cv.width - X, Math.ceil(Math.abs(q[2] - q[0]))), H = Math.min(cv.height - Y, Math.ceil(Math.abs(q[3] - q[1])));
    if (W < 8 || H < 8) continue;
    const c2 = document.createElement('canvas'); c2.width = W; c2.height = H;
    c2.getContext('2d').drawImage(cv, X, Y, W, H, 0, 0, W, H);
    const blob = await new Promise(res => c2.toBlob(res, 'image/jpeg', 0.86));
    if (!blob) continue;
    await saveImg(key, blob);
    r.key = key++; r.ar = H / W; r.wpt = r.x1 - r.x0;
    c2.width = c2.height = 0;
  }
  cv.width = cv.height = 0;
  return key;
}
// Preparing a book = reading each page (slow, one by one) + putting the book together (quick).
function newExtraction(pdf) { return { pdf, pages: {}, imgs: {}, imgKey: 0, recovered: new Set(), done: 0 }; }
async function parsePdf(pdf, bookId, onProg, saveImg, list) {
  const NP = pdf.numPages;
  if (!list) { list = []; for (let n = 1; n <= NP; n++) list.push(n); }
  const ex = newExtraction(pdf);
  for (let i = 0; i < list.length; i++) { await extractPage(ex, list[i], saveImg); onProg(i + 1, list.length); await new Promise(r => setTimeout(r, 0)); }
  return assemble(ex, list);
}
async function extractPage(ex, n, saveImg) {
  if (ex.pages[n]) return;
  const recovered = ex.recovered; let imgKey = ex.imgKey;
  {
    const pg = await ex.pdf.getPage(n);
    let opList = null;
    try { opList = await pg.getOperatorList(); } catch (e) {}
    const tc = await pg.getTextContent();
    // glyphs whose text mapping is broken come through as \u0000; keep their raw codes so we can repair them later
    const nul = []; let ni = 0;
    if (opList) {
      const O = pdfjsLib.OPS;
      for (let k = 0; k < opList.fnArray.length; k++) {
        const f = opList.fnArray[k];
        if (f !== O.showText && f !== O.showSpacedText) continue;
        const a = opList.argsArray[k] && opList.argsArray[k][0];
        if (Array.isArray(a)) for (const g of a) if (g && typeof g === 'object' && g.unicode === '\u0000' && g.originalCharCode != null) nul.push(g.originalCharCode);
      }
    }
    const fonts = {};
    const fi = name => {
      if (fonts[name]) return fonts[name];
      let b = false, i = false;
      try {
        if (pg.commonObjs.has(name)) {
          const f = pg.commonObjs.get(name), nm = (f && f.name) || '';
          b = !!(f && (f.bold || f.black)) || /bold|black|heavy|semibold|demi/i.test(nm);
          i = !!(f && f.italic) || /italic|oblique/i.test(nm);
        }
      } catch (e) {}
      return (fonts[name] = { b, i });
    };
    const lines = []; let cur = null;
    for (const it of tc.items) {
      if (typeof it.str !== 'string' || !it.str) continue;
      const tr = it.transform, size = Math.hypot(tr[2], tr[3]) || it.height || 10, x = tr[4], y = tr[5];
      let txt = it.str;
      if (txt.indexOf('\u0000') >= 0) txt = txt.replace(/\u0000/g, () => { const c = nul[ni++]; if (c == null || c < 32) return ''; const ch = String.fromCodePoint(c); if (c >= 128) recovered.add(ch); return ch; });
      if (!txt) continue;
      const f = fi(it.fontName), nc = txt.trim().length;
      const sameLine = cur && Math.abs(y - cur.y) < Math.max(size, cur.size) * 0.55 && x >= cur.x1 - size * 2;
      const sup = sameLine && size < cur.size * 0.8 && nc > 0 && nc <= 3 && (y - cur.y) > cur.size * 0.18;
      let h = esc(txt);
      if (sup) h = '<sup>' + h + '</sup>'; else { if (f.i && nc) h = '<i>' + h + '</i>'; if (f.b && nc) h = '<b>' + h + '</b>'; }
      if (sameLine) {
        const gap = x - cur.x1;
        if (gap > size * 2.5) { cur.preGap = cur.s; cur.preGapH = cur.h; }   // remember text before a wide gap (contents lines)
        if (gap > size * 0.12 && !/\s$/.test(cur.s) && !/^\s/.test(txt)) { cur.s += ' '; cur.h += ' '; }
        cur.s += txt; cur.h += h; cur.x1 = Math.max(cur.x1, x + (it.width || 0));
        if (!sup && size > cur.size && nc > 1) cur.size = size;
      } else {
        if (cur) lines.push(cur);
        cur = { s: txt, h, x0: x, x1: x + (it.width || 0), y, size, bc: 0, nc: 0 };
      }
      if (!sup) { cur.nc += nc; if (f.b) cur.bc += nc; }
    }
    if (cur) lines.push(cur);
    lines.forEach(l => {
      if (l.preGap != null) {
        l.gapTail = l.s.slice(l.preGap.length).replace(/\s+/g, ' ').trim();
        l.gapPre = l.preGap.replace(/\s+/g, ' ').trim();
        l.gapPreH = l.preGapH.replace(/\s+/g, ' ').replace(/<\/b>(\s*)<b>/g, '$1').replace(/<\/i>(\s*)<i>/g, '$1').trim();
        delete l.preGap; delete l.preGapH;
      }
      l.s = l.s.replace(/\s+/g, ' ').trim();
      l.h = l.h.replace(/\s+/g, ' ').replace(/<\/b>(\s*)<b>/g, '$1').replace(/<\/i>(\s*)<i>/g, '$1').replace(/<\/b>(\s*)<b>/g, '$1').trim();
    });
    const pl = lines.filter(l => l.s);

    // images on this page
    let rects = [];
    const vb = pg.view, pw = vb[2] - vb[0], ph = vb[3] - vb[1];
    const pageChars = pl.reduce((a, l) => a + l.s.length, 0);
    if (imgKey < MAX_IMGS) {
      rects = mergeRects(findImages(opList).map(r => ({ x0: Math.max(r.x0, vb[0]), y0: Math.max(r.y0, vb[1]), x1: Math.min(r.x1, vb[2]), y1: Math.min(r.y1, vb[3]) }))
        .filter(r => r.x1 > r.x0 && r.y1 > r.y0), 3)
        .filter(r => (r.x1 - r.x0) > pw * 0.12 && (r.y1 - r.y0) > ph * 0.05)
        .filter(r => !(((r.x1 - r.x0) * (r.y1 - r.y0)) > pw * ph * 0.8 && pageChars > 300));
      if (rects.length) {
        try { imgKey = await cropImages(pg, rects, saveImg, imgKey); } catch (e) { rects = []; }
        rects = rects.filter(r => r.key != null);
      }
    }
    // drop text that sits inside a figure (labels, axis numbers) — it's in the picture already
    const inside = l => rects.some(r => { const cy = l.y + l.size * 0.35; return l.x0 >= r.x0 - 2 && l.x1 <= r.x1 + 2 && cy >= r.y0 && cy <= r.y1; });
    ex.pages[n] = rects.length ? pl.filter(l => !inside(l)) : pl;
    ex.imgs[n] = rects.sort((a, b) => (b.y0 + b.y1) - (a.y0 + a.y1));
    pg.cleanup();
  }
  ex.imgKey = imgKey; ex.done++;
}
async function assemble(ex, list) {
  const pdf = ex.pdf, NP = pdf.numPages, N = list.length, recovered = ex.recovered, imgKey = ex.imgKey;
  // work on copies, so the same pages can be put together again later
  const pages = list.map(n => (ex.pages[n] || []).map(l => Object.assign({}, l)));
  const pageImgs = list.map(n => (ex.imgs[n] || []).map(r => Object.assign({}, r)));

  // repair text whose glyphs were mapped to the wrong characters (e.g. Word small caps exports):
  // try each constant shift back into A–Z / a–z and keep the one that reads most like English
  if (recovered.size) {
    const rc = [...recovered];
    const cls = '[' + rc.map(c => '\\u{' + c.codePointAt(0).toString(16) + '}').join('') + ']';
    const runRe = new RegExp(cls + '+(?:[ \u00a0]+' + cls + '+)*', 'gu');
    const runs = []; pages.forEach(ls => ls.forEach(l => { const m = l.s.match(runRe); if (m) runs.push(...m); }));
    const codes = rc.map(c => c.codePointAt(0)), lo = Math.min(...codes), hi = Math.max(...codes);
    const WORDS = new Set('the of and to in a is that for it as was with be by on not he i this are or his from at which but have an had they you were their one all we can her has there been if more when will would who so no my me what about time out up into than them do its our just like then now only how over also after back first where much your trade market trading moment years day way new'.split(' '));
    const BIG = new Set('th he in er an re on at en nd ti es or te of ed is it al ar st to nt ng se ha as ou io le ve co me de hi ri ro ic ne ea ra ce li ch ll be ma si om ur'.split(' '));
    const shift = (str, k, base) => str.replace(new RegExp(cls, 'gu'), c => String.fromCharCode(c.codePointAt(0) - k).toLowerCase());
    let best = null;
    for (const base of [0x41, 0x61]) {
      for (let k = hi - (base + 25); k <= lo - base; k++) {
        const txt = runs.map(r => shift(r, k, base)).join(' ');
        const words = txt.split(/\s+/).filter(Boolean);
        let sc = 0; words.forEach(w => { if (WORDS.has(w)) sc += 3; });
        for (let i = 0; i < txt.length - 1; i++) if (BIG.has(txt.slice(i, i + 2))) sc += 1;
        const letters = txt.replace(/\s/g, '').length || 1;
        const vow = (txt.match(/[aeiou]/g) || []).length / letters;
        if (vow < 0.2 || vow > 0.6) sc -= 5;
        if (!best || sc > best.sc) best = { k, sc, letters };
      }
    }
    const ok = best && best.sc >= Math.max(2, best.letters * 0.25);
    pages.forEach(ls => ls.forEach(l => {
      if (!runRe.test(l.s)) return; runRe.lastIndex = 0;
      if (ok) {
        l.s = l.s.replace(runRe, r => shift(r, best.k));
        l.h = l.h.replace(runRe, r => '<span class="sc">' + shift(r, best.k) + '</span>');
      } else { l.s = l.s.replace(runRe, '').trim(); l.h = l.h.replace(runRe, '').trim(); }
      runRe.lastIndex = 0;
    }));
  }
  // contents pages: "Chapter name .......... 12" → title + page number, each on its own line
  const leaderRe = /\s*(?:[.·…_][ \u00a0]?){4,}\s*([0-9]{1,4}|[ivxlcdm]{1,7})?\s*$/i;
  pages.forEach(ls => ls.forEach(l => {
    const m = l.s.match(leaderRe);
    if (m && m.index > 0) {
      l.toc = m[1] || '';
      l.s = l.s.slice(0, m.index).trim();
      const hm = l.h.match(/\s*(?:[.·…_][ \u00a0]?){4,}[\s\S]*$/);
      l.h = hm ? l.h.slice(0, hm.index).trim() : esc(l.s);
      l.h = l.h.replace(/<(b|i)>([^<]*)$/, '<$1>$2</$1>');
    }
    if (/(?:\.\s?){8,}/.test(l.s)) { l.s = l.s.replace(/(?:\.\s?){8,}/g, ' … '); l.h = l.h.replace(/(?:\.\s?){8,}/g, ' … '); }
  }));

  // contents pages without dotted lines: title, a wide gap, then a page number at the right edge.
  // Only on pages where at least 4 lines (and a good share of the page) look like that.
  pages.forEach((ls, pi) => {
    if (!ls.length || ls.some(l => l.toc != null)) return;
    const maxX = Math.max(...ls.map(l => l.x1));
    const isEntry = l => l.gapTail != null && /^([0-9]{1,4}|[ivxlcdm]{1,7})$/i.test(l.gapTail) && l.gapPre.length >= 2 &&
      l.s.endsWith(l.gapTail) && l.x1 >= maxX - l.size * 2;
    const entries = ls.filter(isEntry);
    if (entries.length < 4 || entries.length < ls.length * 0.3) return;
    const drop = new Set();
    ls.forEach((l, i) => {
      if (!isEntry(l)) return;
      l.toc = l.gapTail; l.s = l.gapPre; l.h = l.gapPreH.replace(/<(b|i)>([^<]*)$/, '<$1>$2</$1>');
      // a title that wrapped: the line just above (no page number, starting at or left of this one) belongs to it
      const p = ls[i - 1];
      if (p && !drop.has(p) && p.toc == null && !isEntry(p) && p.y - l.y > 0 && p.y - l.y < l.size * 1.6 && p.x0 <= l.x0 + 1 && p.x1 <= l.x1) {
        l.s = p.s + ' ' + l.s; l.h = p.h + ' ' + l.h; l.x0 = p.x0; drop.add(p);
      }
    });
    if (drop.size) pages[pi] = ls.filter(l => !drop.has(l));
  });

  // strip running headers / footers / page numbers
  const norm = s => s.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  // page numbers: digits, lowercase roman numerals, or uppercase ones of 2+ letters (a lone big "M" or "I" is a drop cap, not a page number)
  const isNum = (s, raw) => /^[\s#\-–—|.·]*$/.test(s) || /^[ivxlcdm]{1,7}$/.test(raw) || /^[IVXLCDM]{2,7}$/.test(raw) || /^page #( of #)?$/.test(s);
  const freq = new Map();
  pages.forEach(ls => { new Set([...ls.slice(0, 2), ...ls.slice(-2)].map(l => norm(l.s))).forEach(k => freq.set(k, (freq.get(k) || 0) + 1)); });
  const lim = Math.max(3, N * 0.2);
  for (let pi = 0; pi < N; pi++) {
    const ls = pages[pi];
    pages[pi] = ls.filter((l, li) => {
      if (li >= 2 && li < ls.length - 2) return true;
      const k = norm(l.s);
      if (isNum(k, l.s) && l.size < 40) return false;
      return !(N >= 6 && freq.get(k) >= lim && l.s.length < 120);
    });
  }

  // body font size (weighted by characters)
  const sizes = []; pages.forEach(ls => ls.forEach(l => { const w = Math.min(40, Math.ceil(l.s.length / 10)); for (let i = 0; i < w; i++) sizes.push(Math.round(l.size * 10) / 10); }));
  const body = median(sizes) || 10;
  const OPENERS = new Set('if in it is its into imagine instead ideally indeed initially interestingly inevitably increasingly ironically immediately importantly individually identifying investing investors investment international instinctively inside interest an and as at all also after again about above across actually already although always among another any anyone anything around amazingly arguably apparently admittedly accordingly ask asked'.split(' '));
  // drop caps: a huge first letter set beside the opening lines belongs at the start of the top line next to it
  pages.forEach((ls, pi) => {
    const drop = [];
    ls.forEach(l => {
      if (l.size < body * 1.8 || !/^[A-Z0-9“"‘']{1,2}$/.test(l.s)) return;
      let tgt = null;
      ls.forEach(c => {
        if (c === l || c.size > body * 1.4) return;
        if (c.x0 >= l.x1 - 3 && c.x0 <= l.x1 + l.size && c.y > l.y - 2 && c.y < l.y + l.size * 1.1 && (!tgt || c.y > tgt.y)) tgt = c;
      });
      if (tgt) {
        // "I"/"A" are words by themselves: "I once…" vs "If you…"
        const fw = ((tgt.s.match(/^[\p{L}'’]+/u) || [''])[0]).toLowerCase();
        const joined = (l.s + fw).toLowerCase();
        const sep = /^[IA]$/.test(l.s) && fw.length > 0 && !OPENERS.has(joined) && !/^(it'?s|in(to)?|is|if|it|as|at|an|am)$/.test(joined);
        const gap = sep ? ' ' : '';
        tgt.s = l.s + gap + tgt.s; tgt.h = esc(l.s) + gap + tgt.h; tgt.x0 = l.x0; drop.push(l);
      }
    });
    if (drop.length) pages[pi] = ls.filter(l => !drop.includes(l));
  });
  // heading levels: the larger the type, the higher the level
  const hsz = new Set(); pages.forEach(ls => ls.forEach(l => { if (l.size > body * 1.15 && l.s.length < 160) hsz.add(Math.round(l.size * 2) / 2); }));
  const levels = [...hsz].sort((a, b) => b - a);
  const lvlOf = size => { const i = levels.indexOf(Math.round(size * 2) / 2); return i < 0 ? 3 : Math.min(3, i + 1); };
  const endsSent = s => /[.!?:;"”’»)\]…]$/.test(s);
  const allBold = l => l.nc > 0 && l.bc >= l.nc * 0.9;

  const paras = []; let cur = null; let chars = 0;
  const flush = () => {
    if (cur && cur.s.trim()) {
      cur.s = cur.s.trim();
      if (cur.t === 'h') delete cur.h;
      else {
        cur.h = cur.h.trim();
        if (cur.h === esc(cur.s)) delete cur.h;
      }
      paras.push(cur); chars += cur.s.length;
    }
    cur = null;
  };
  for (let pi = 0; pi < N; pi++) {
    const ls = pages[pi], imgs = pageImgs[pi]; let ii = 0;
    const pushImg = r => { flush(); paras.push({ t: 'img', k: r.key, ar: Math.round(r.ar * 1000) / 1000, w: Math.round(r.wpt), pg: list[pi] }); };
    if (!ls.length) { imgs.forEach(pushImg); continue; }
    const isBody = l => Math.abs(l.size - body) <= body * 0.15;
    const gaps = [];
    for (let i = 1; i < ls.length; i++) if (isBody(ls[i]) && isBody(ls[i - 1])) { const d = ls[i - 1].y - ls[i].y; if (d > 0 && d < body * 3) gaps.push(d); }
    const spacing = median(gaps) || body * 1.25;
    const bl = ls.filter(isBody);
    const minX = bl.length ? Math.min(...bl.map(l => l.x0)) : Math.min(...ls.map(l => l.x0));
    const maxX1 = bl.length ? Math.max(...bl.map(l => l.x1)) : Math.max(...ls.map(l => l.x1));
    for (let li = 0; li < ls.length; li++) {
      const l = ls[li], prev = li > 0 ? ls[li - 1] : null;
      while (ii < imgs.length && (imgs[ii].y0 + imgs[ii].y1) / 2 > l.y) pushImg(imgs[ii++]);
      if (l.toc != null) { flush(); paras.push({ t: 'p', s: l.s, h: l.h, toc: l.toc, pg: list[pi] }); chars += l.s.length; continue; }
      const gapPrev = prev ? prev.y - l.y : 0;
      const bigHead = l.size > body * 1.15 && l.s.length < 160;
      const boldHead = !bigHead && allBold(l) && l.s.length < 90 && !/[.,;:]$/.test(l.s) && Math.abs(l.size - body) <= body * 0.2 &&
        (!cur || cur.t === 'h' || cur.t === 'img' || !prev || endsSent(prev.s) || gapPrev > spacing * 1.45);
      if (bigHead || boldHead) {
        const lv = bigHead ? lvlOf(l.size) : 4;
        if (cur && cur.t === 'h' && cur.l === lv && cur.pg === list[pi] && prev && gapPrev > 0 && gapPrev < l.size * 1.5) { cur.s += ' ' + l.s; continue; }
        flush(); cur = { t: 'h', l: lv, s: l.s, pg: list[pi] }; continue;
      }
      const small = l.size < body * 0.88;
      let np = !cur || cur.t !== 'p';
      if (!np) {
        if (prev) {
          if (gapPrev > spacing * 1.45) np = true;
          else if (!!cur.sm !== small) np = true;
          else if (endsSent(prev.s) && l.x0 > minX + body * 0.8 && l.x0 < minX + body * 6) np = true;
          else if (endsSent(prev.s) && prev.x1 < maxX1 - body * 3) np = true;
        } else if (endsSent(cur.s) && l.x0 > minX + body * 0.8 && l.x0 < minX + body * 6) np = true;
      }
      if (np) { flush(); cur = { t: 'p', s: l.s, h: l.h, pg: list[pi] }; if (small) cur.sm = 1; }
      else if (/[A-Za-zÀ-ÿ]-$/.test(cur.s) && /^[a-zà-ÿ]/.test(l.s)) { cur.s = cur.s.slice(0, -1) + l.s; cur.h = cur.h.replace(/-((?:<\/[bi]>)*)$/, '$1') + l.h; }
      else { cur.s += ' ' + l.s; cur.h += ' ' + l.h; }
    }
    while (ii < imgs.length) pushImg(imgs[ii++]);
  }
  flush();

  // table of contents from PDF outline, falling back to detected headings
  let toc = [];
  if (ex.outline) toc = ex.outline.map(t => Object.assign({}, t));
  else try {
    const ol = await pdf.getOutline();
    if (ol && ol.length) {
      const walk = async (items, depth) => {
        for (const it of items) {
          let pg = null;
          try {
            let d = it.dest; if (typeof d === 'string') d = await pdf.getDestination(d);
            if (d && d[0] != null) pg = (typeof d[0] === 'number' ? d[0] : await pdf.getPageIndex(d[0])) + 1;
          } catch (e) {}
          if (pg) toc.push({ title: it.title || '', pg, depth });
          if (it.items && it.items.length && depth < 2) await walk(it.items, depth + 1);
        }
      };
      await walk(ol, 0);
    }
    ex.outline = toc.map(t => Object.assign({}, t));
  } catch (e) {}
  const firstParaOnPage = pg => { let lo = 0, hi = paras.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (paras[mid].pg < pg) lo = mid + 1; else hi = mid; } return Math.min(lo, Math.max(0, paras.length - 1)); };
  toc = toc.map(t => Object.assign(t, { para: firstParaOnPage(t.pg) }));
  if (!toc.length) {
    const hs = []; paras.forEach((p, i) => { if (p.t === 'h' && p.l <= 3) hs.push({ title: p.s, pg: p.pg, depth: Math.max(0, p.l - 1 - (levels.length > 2 ? 1 : 0)), para: i }); });
    if (hs.length <= 400) toc = hs;
  }
  return { v: PARSE_VER, paras, toc, numPages: NP, chars, nimg: imgKey };
}

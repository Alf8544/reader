
/* ---------------- opening a book ---------------- */
async function getBytes(m) {
  let buf = await iget('files', m.id);
  if (buf) return buf;
  if (m.assetId) {
    try {
      busy(true, 'Downloading your book…');
      const r = await fetch('/_blob/' + m.assetId);
      if (r.ok) { buf = await r.arrayBuffer(); iput('files', m.id, buf); return buf; }
    } catch (e) {}
  }
  return null;
}
let bgJob = null;
function setParsed(parsed) {
  state.parsed = parsed;
  const P = parsed.paras, cum = new Float64Array(P.length + 1);
  for (let i = 0; i < P.length; i++) cum[i + 1] = cum[i] + (P[i].t === 'img' ? 400 : P[i].s.length + 1);
  state.cum = cum;
  const chunks = []; let s = 0, cc = 0;
  for (let i = 0; i < P.length; i++) {
    if (i > s && ((P[i].t === 'h' && P[i].l <= 2 && i - s >= 12) || cc > 25000)) { chunks.push([s, i]); s = i; cc = 0; }
    cc += P[i].t === 'img' ? 1500 : P[i].s.length;
  }
  chunks.push([s, Math.max(s + 1, P.length)]);
  state.chunks = chunks;
}
async function loadCachedImgs(id, parsed) {
  revokeImgs();
  for (const p of parsed.paras) if (p.t === 'img' && state.imgUrls[p.k] == null) {
    const blob = await iget('cache', id + ':img:' + p.k);
    state.imgUrls[p.k] = blob ? URL.createObjectURL(blob) : '';
  }
}
function locateIn(parsed, text, pg) { const r = locateText(text, pg || 1, parsed.paras); return r ? r.a[0] : null; }
const PREVIEW_PAGES = 10;
async function openBook(id, bufIn) {
  const m = state.books.get(id); if (!m) return;
  busy(true, 'Opening ' + m.title + '…');
  try {
    if (bgJob && bgJob.id === id && !bufIn) { bgJob.watch = true; busy(true, 'Finishing ' + m.title + '… ' + bgJob.pct + '%'); await bgJob.promise; }
    const buf = bufIn || await getBytes(m);
    if (!buf) {
      busy(false);
      dialog('Choose the PDF again', 'This book’s file isn’t stored on this device yet. Pick “' + (m.fileName || m.title) + '” and you’ll continue where you left off.', [
        { label: 'Choose file', cls: 'primary', pickFor: id }, { label: 'Cancel' }]);
      return;
    }
    if (state.pdf && !(bgJob && bgJob.pdf === state.pdf)) { try { state.pdf.destroy(); } catch (e) {} }
    state.pdf = null;
    await workerReady;
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)), isEvalSupported: false }).promise;
    const NP = pdf.numPages;
    let cached = await iget('cache', id), parsed, startPara = m.para || 0, target = 1;
    state.preview = false;
    if (cached && cached.v === PARSE_VER) {
      await loadCachedImgs(id, cached); parsed = cached;
      if (m.pendText) { const r = locateIn(cached, m.pendText, m.pendPg); if (r != null) startPara = m.para = r; delete m.pendText; delete m.pendPg; }
    } else {
      // remember the spot by its words, since paragraph numbers change when a book is prepared again
      if (cached && cached.paras && cached.paras[m.para] && !m.pendText) { const p = cached.paras[m.para]; m.pendText = (p.s || '').slice(0, 80); m.pendPg = p.pg; }
      cached = null;
      target = Math.max(1, Math.min(NP, m.pendPg || m.page || 1));
      revokeImgs();
      if (NP <= PREVIEW_PAGES + 4) {
        parsed = await parsePdf(pdf, id, (n, N) => busy(true, 'Preparing ' + m.title + '… ' + Math.round(n / N * 100) + '%'), async (k, blob) => { state.imgUrls[k] = URL.createObjectURL(blob); await iput('cache', id + ':img:' + k, blob); });
        await iput('cache', id, parsed);
        if (m.pendText) { const r = locateIn(parsed, m.pendText, m.pendPg); if (r != null) startPara = r; delete m.pendText; delete m.pendPg; }
      } else {
        // read the pages from where you are onwards (then the earlier ones), open as soon as the first few are ready,
        // and let the readable part grow while the rest is prepared in the background
        const ex = newExtraction(pdf), order = [], from = Math.max(1, target - 1);
        for (let n = from; n <= NP; n++) order.push(n);
        for (let n = 1; n < from; n++) order.push(n);
        const urls = state.imgUrls;
        const saver = async (k, blob) => { urls[k] = URL.createObjectURL(blob); await iput('cache', id + ':img:' + k, blob); };
        const first = Math.min(order.length, PREVIEW_PAGES);
        for (let i = 0; i < first; i++) await extractPage(ex, order[i], saver);
        parsed = await assemble(ex, forwardReady(ex, order));
        state.preview = true;
        const r = m.pendText ? locateIn(parsed, m.pendText, m.pendPg) : null;
        startPara = r != null ? r : firstParaIn(parsed.paras, target);
        startFullParse(id, pdf, ex, order, first, saver, urls);
      }
    }
    state.book = m; state.pdf = pdf; setParsed(parsed);
    await loadHL(id, false); if (!state.preview && relocateHL(id)) saveHL(id);
    const P = parsed.paras;
    const textDensity = state.preview ? 999 : parsed.chars / Math.max(1, parsed.numPages);
    state.mode = m.mode || (P.length && textDensity > 250 ? 'text' : 'page');
    $('#bookTitle').textContent = m.title;
    m.opened = Date.now();
    $('#library').classList.add('hidden'); $('#reader').classList.remove('hidden');
    document.body.classList.add('ui-off');
    busy(false);
    applySettings();
    await showMode(startPara, state.preview ? target : (m.page || 1));
    savePos(true);
    if (!state.preview) loadHL(id, true).then(() => { if (state.book && state.book.id === id && !state.preview) { if (relocateHL(id)) saveHL(id); rerenderKeepPage(); } });
    if (state.mode === 'page' && !m.mode && !state.preview && P.length < 5) toast('This PDF looks scanned, so it’s shown as original pages');
  } catch (err) {
    console.error(err); busy(false); toast('Sorry, this PDF could not be opened');
  }
}
function firstParaIn(P, pg) { let lo = 0, hi = P.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (P[mid].pg < pg) lo = mid + 1; else hi = mid; } return Math.min(lo, Math.max(0, P.length - 1)); }
// the pages read so far, from where you started reading onwards without gaps
function forwardReady(ex, order) {
  const list = [];
  for (const n of order) { if (!ex.pages[n] || (list.length && n < list[list.length - 1])) break; list.push(n); }
  return list;
}
function startFullParse(id, pdf, ex, order, startIdx, saver, urls) {
  const job = bgJob = { id, pdf, pct: Math.round(ex.done / order.length * 100), ex, order };
  job.promise = (async () => {
    try {
      for (let i = startIdx; i < order.length; i++) {
        await extractPage(ex, order[i], saver);
        job.pct = Math.round(ex.done / order.length * 100);
        if (job.watch) busy(true, 'Finishing… ' + job.pct + '%');
        if (state.book && state.book.id === id && state.preview) updateLabels();
        await new Promise(r => setTimeout(r, 0));
      }
      const full = await assemble(ex, order.slice().sort((x, y) => x - y));
      await iput('cache', id, full);
      if (state.book && state.book.id === id && state.preview) swapInFull(full, urls);
      else if (state.imgUrls !== urls) Object.values(urls).forEach(u => { try { URL.revokeObjectURL(u); } catch (e) {} });
    } catch (e) { console.error(e); }
    finally { if (bgJob === job) bgJob = null; if (state.pdf !== pdf) { try { pdf.destroy(); } catch (e) {} } }
  })();
}
function pageAtOffset(el, off) {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n, pos = 0;
  while ((n = w.nextNode())) {
    const L = n.nodeValue.length;
    if (pos + L > off) {
      const r = document.createRange(); r.setStart(n, off - pos); r.setEnd(n, Math.min(L, off - pos + 1));
      const rc = r.getClientRects()[0]; if (!rc) break;
      return Math.max(0, Math.floor((rc.left - flow.getBoundingClientRect().left + 2) / state.W));
    }
    pos += L;
  }
  return pageOf(el);
}
// at the end of the readable part: add every page prepared since, keeping your place
let extending = false;
async function extendPreview() {
  const job = bgJob;
  if (extending || !job || !state.preview || !state.book || job.id !== state.book.id) return false;
  const list = forwardReady(job.ex, job.order), P = state.parsed.paras;
  const curMax = P.length ? P[P.length - 1].pg : 0;
  if (!list.length || list[list.length - 1] <= curMax) return false;
  extending = true;
  try {
    // you've read everything up to the end of the old part: continue right after its last paragraph
    const last = P[P.length - 1], lastText = last && last.s ? last.s.slice(0, 80) : null, lastLen = last && last.s ? last.s.length : 0, lastPg = last ? last.pg : 1;
    const interim = await assemble(job.ex, list);
    if (!state.preview || !state.book || job.id !== state.book.id) return false;
    setParsed(interim);
    const r = lastText ? locateIn(interim, lastText, lastPg) : null;
    if (r == null) { goToPara(firstParaIn(interim.paras, lastPg + 1)); return true; }
    if ((interim.paras[r].s || '').length > lastLen + 3) {
      // that paragraph carries on into the new pages: open where the unread part begins
      goToPara(r);
      const el = flow.querySelector('[data-i="' + r + '"]');
      if (el) setPage(pageAtOffset(el, lastLen));
    } else {
      const nx = Math.min(r + 1, interim.paras.length - 1);
      goToPara(nx);
      // if the new text would start partway down a page you've already read, start it on a fresh page instead
      const el = flow.querySelector('[data-i="' + nx + '"]'), pe = flow.querySelector('[data-i="' + r + '"]');
      if (el && pe && pageOf(el) === pageOf(pe, true)) {
        el.style.breakBefore = 'column';
        state.pages = pageOf(flow.lastElementChild, true) + 1;
        setPage(pageOf(el));
      }
    }
    return true;
  } finally { extending = false; }
}
function swapInFull(full, urls) {
  const m = state.book, id = m.id;
  let text = null, pg = null;
  if (state.mode === 'text') { const p = state.parsed.paras[topPara()]; if (p) { text = (p.s || '').slice(0, 80); pg = p.pg; } }
  if (state.imgUrls !== urls) { revokeImgs(); state.imgUrls = urls; }
  state.preview = false;
  setParsed(full);
  if (relocateHL(id)) saveHL(id);
  delete m.pendText; delete m.pendPg;
  if (state.mode === 'text') { const r = text ? locateIn(full, text, pg) : null; goToPara(r != null ? r : firstParaIn(full.paras, pg || 1)); }
  else updateLabels();
  savePos(true);
  loadHL(id, true).then(() => { if (state.book && state.book.id === id) { if (relocateHL(id)) saveHL(id); rerenderKeepPage(); } });
  toast('Whole book ready');
}
function previewWait() { toast('Still preparing the next pages (' + (bgJob ? bgJob.pct : 99) + '% of the book). One moment…'); }
function closeBook() {
  flushSave();
  state.book = null; revokeImgs(); clearSel();
  $('#reader').classList.add('hidden'); $('#library').classList.remove('hidden');
  closeSheets(); renderLibrary();
}
$('#backBtn').onclick = closeBook;

/* ---------------- text mode layout ---------------- */
const flow = $('#flow'), textPage = $('#textPage');
function layoutVars() {
  const m = parseInt(settings.margin, 10);
  const W = Math.floor(textPage.clientWidth);
  state.W = W;
  textPage.style.padding = '0 ' + m + 'px';
  flow.style.width = (W - 2 * m) + 'px';
  flow.style.columnWidth = (W - 2 * m) + 'px';
  flow.style.columnGap = (2 * m) + 'px';
  state.CW = W - 2 * m; state.MH = textPage.clientHeight;
}
function renderChunk(ci) {
  state.chunk = ci;
  const [s, e] = state.chunks[ci], P = state.parsed.paras;
  let h = '';
  for (let i = s; i < e && i < P.length; i++) {
    const p = P[i];
    if (p.t === 'h') { const tg = 'h' + Math.min(4, p.l || 2); h += '<' + tg + ' data-i="' + i + '">' + esc(p.s) + '</' + tg + '>'; }
    else if (p.t === 'img') {
      const url = state.imgUrls[p.k]; if (!url) { h += '<p data-i="' + i + '" class="sm" style="text-align:center;color:var(--muted)">[image]</p>'; continue; }
      const fs = parseFloat(settings.fs) || 19, maxH = state.MH - fs * 2;
      let w = Math.min(state.CW, Math.max(p.w * 1.25, Math.min(state.CW, 160))), ht = w * p.ar;
      if (ht > maxH) { ht = maxH; w = ht / p.ar; }
      h += '<figure data-i="' + i + '"><img src="' + url + '" style="width:' + Math.floor(w) + 'px;height:' + Math.floor(ht) + 'px" alt=""></figure>';
    }
    else if (p.toc != null) h += '<p data-i="' + i + '" class="tl"><span>' + (p.h || esc(p.s)) + '</span><span class="tn">' + esc(p.toc) + '</span></p>';
    else h += '<p data-i="' + i + '"' + (p.sm ? ' class="sm"' : '') + '>' + (p.h || esc(p.s)) + '</p>';
  }
  if (!h) h = '<p data-i="0" style="text-align:center;color:var(--muted)">No text could be extracted from this PDF. Switch to “Original pages” in Aa.</p>';
  flow.innerHTML = h;
  applyMarks(s, e);
  flow.style.transform = 'translateX(0)';
  const last = flow.lastElementChild;
  state.pages = last ? pageOf(last, true) + 1 : 1;
}
function pageOf(el, lastRect) {
  const rs = el.getClientRects(); if (!rs.length) return 0;
  const r = lastRect ? rs[rs.length - 1] : rs[0];
  const base = flow.getBoundingClientRect().left;
  const x = (lastRect ? r.right - 1 : r.left) - base;
  return Math.max(0, Math.floor((x + 2) / state.W));
}
function setPage(p) {
  if (barMode) hideSelBar();
  state.page = Math.max(0, Math.min(state.pages - 1, p));
  flow.style.transform = 'translateX(' + (-state.page * state.W) + 'px)';
  updateLabels();
}
function chunkOfPara(i) { const C = state.chunks; let lo = 0, hi = C.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (C[mid][0] <= i) lo = mid; else hi = mid - 1; } return lo; }
function goToPara(i) {
  const P = state.parsed.paras; i = Math.max(0, Math.min(P.length - 1, i | 0));
  layoutVars();
  renderChunk(chunkOfPara(i));
  const el = flow.querySelector('[data-i="' + i + '"]');
  setPage(el ? pageOf(el) : 0);
}
function topPara() {
  const kids = flow.children; let spanning = null;
  for (const el of kids) {
    const rs = el.getClientRects(); if (!rs.length) continue;
    const base = flow.getBoundingClientRect().left;
    const sp = Math.floor((rs[0].left - base + 2) / state.W);
    if (sp === state.page) return +el.dataset.i;
    if (sp < state.page) spanning = +el.dataset.i; else break;
  }
  return spanning != null ? spanning : state.chunks[state.chunk][0];
}
function nextText() {
  if (state.page < state.pages - 1) setPage(state.page + 1);
  else if (state.chunk < state.chunks.length - 1) { renderChunk(state.chunk + 1); setPage(0); }
  else if (state.preview && state.parsed.paras.length && state.parsed.paras[state.parsed.paras.length - 1].pg < state.pdf.numPages) {
    extendPreview().then(ok => { if (ok) savePos(); else previewWait(); }); return;
  }
  else { toast('You’ve reached the end'); return; }
  savePos();
}
function prevText() {
  if (state.page > 0) setPage(state.page - 1);
  else if (state.chunk > 0) { renderChunk(state.chunk - 1); setPage(state.pages - 1); }
  else { if (state.preview && state.parsed.paras.length && state.parsed.paras[0].pg > 1) previewWait(); return; }
  savePos();
}

/* ---------------- page mode ---------------- */
let renderTask = null, renderToken = 0;
async function renderPdfPage(n) {
  const N = state.pdf.numPages; n = Math.max(1, Math.min(N, n | 0));
  state.pageNum = n; updateLabels();
  const tok = ++renderToken;
  const page = await state.pdf.getPage(n);
  if (tok !== renderToken) return;
  const box = $('#pdfPage'), cv = $('#pdfCanvas');
  const W = box.clientWidth, v1 = page.getViewport({ scale: 1 });
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const vp = page.getViewport({ scale: (W / v1.width) * dpr });
  if (renderTask) { try { renderTask.cancel(); } catch (e) {} }
  const off = document.createElement('canvas'); off.width = Math.floor(vp.width); off.height = Math.floor(vp.height);
  renderTask = page.render({ canvasContext: off.getContext('2d'), viewport: vp });
  try { await renderTask.promise; } catch (e) { return; }
  if (tok !== renderToken) return;
  cv.width = off.width; cv.height = off.height; cv.getContext('2d').drawImage(off, 0, 0);
  cv.style.width = W + 'px'; cv.style.height = (vp.height / dpr) + 'px';
  const boxH = box.clientHeight, ch = vp.height / dpr;
  cv.style.marginTop = ch < boxH ? Math.floor((boxH - ch) / 2) + 'px' : '0';
  box.scrollTop = 0;
}
function nextPage() { if (state.pageNum < state.pdf.numPages) { renderPdfPage(state.pageNum + 1); savePos(); } else toast('You’ve reached the end'); }
function prevPage() { if (state.pageNum > 1) { renderPdfPage(state.pageNum - 1); savePos(); } }

/* ---------------- mode switching & labels ---------------- */
async function showMode(para, pageNum) {
  const text = state.mode === 'text';
  $('#textPage').classList.toggle('hidden', !text);
  $('#pdfPage').classList.toggle('hidden', text);
  applySettings();
  if (text) goToPara(para); else await renderPdfPage(pageNum);
}
function curPara() { return state.mode === 'text' ? topPara() : firstParaOnPage(state.pageNum); }
function firstParaOnPage(pg) { const P = state.parsed.paras; let lo = 0, hi = P.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (P[mid].pg < pg) lo = mid + 1; else hi = mid; } return Math.min(lo, Math.max(0, P.length - 1)); }
function curPct() {
  if (state.mode === 'page') return (state.pageNum - 1) / Math.max(1, state.pdf.numPages - 1);
  if (state.preview) { const p = state.parsed.paras[topPara()]; return ((p ? p.pg : 1) - 1) / Math.max(1, state.pdf.numPages - 1); }
  const t = state.cum[state.cum.length - 1] || 1; return state.cum[topPara()] / t;
}
function chapterFor(i) { const T = state.parsed.toc; let c = null; for (const t of T) { if (t.para <= i) c = t; else break; } return c; }
function updateLabels() {
  if (!state.parsed) return;
  const pct = curPct(), pctTxt = Math.round(pct * 100) + '%';
  let left = '', chap = '';
  if (state.mode === 'text') {
    const i = topPara(); const c = chapterFor(i); chap = c ? c.title : '';
    const T = state.parsed.toc; const nxt = T.find(t => t.para > i);
    const end = nxt ? nxt.para : state.parsed.paras.length;
    const mins = Math.max(1, Math.round((state.cum[end] - state.cum[i]) / 1050));
    left = mins >= 90 ? (Math.floor(mins / 60) + ' h ' + (mins % 60) + ' min left ' + (nxt ? 'in chapter' : 'in book')) : (mins + ' min left ' + (nxt ? 'in chapter' : 'in book'));
  } else {
    left = 'Page ' + state.pageNum + ' of ' + state.pdf.numPages;
    const c = chapterFor(firstParaOnPage(state.pageNum)); chap = c ? c.title : '';
  }
  if (state.preview) { left = 'Preparing the book… ' + (bgJob ? bgJob.pct : 0) + '%'; if (state.mode === 'text') chap = ''; }
  $('#chapLabel').textContent = chap;
  $('#leftLabel').textContent = left; $('#pctLabel').textContent = pctTxt;
  $('#barLeft').textContent = left; $('#barRight').textContent = pctTxt;
  if (!sliding) $('#slider').value = Math.round(pct * 1000);
}

/* ---------------- saving position ---------------- */
let saveT = null;
function savePos(immediate) {
  const m = state.book; if (!m || !state.parsed) return;
  if (state.preview) {
    const p = state.parsed.paras[curPara()];
    m.page = state.mode === 'page' ? state.pageNum : (p ? p.pg : m.page);
    if (state.mode === 'text' && p) { m.pendText = (p.s || '').slice(0, 80); m.pendPg = p.pg; } else { m.pendText = ''; m.pendPg = m.page; }
    if (!m.pendText) delete m.pendText;
    m.pct = (m.page - 1) / Math.max(1, state.pdf.numPages - 1); m.updated = Date.now(); m.opened = Date.now();
    saveMeta(m, false); clearTimeout(saveT); saveT = setTimeout(() => dbWrite(m), immediate ? 50 : 1500);
    return;
  }
  m.para = curPara();
  m.page = state.mode === 'page' ? state.pageNum : (state.parsed.paras[m.para] ? state.parsed.paras[m.para].pg : 1);
  m.pct = curPct(); m.updated = Date.now(); m.opened = Date.now();
  saveMeta(m, false);
  clearTimeout(saveT);
  saveT = setTimeout(() => dbWrite(m), immediate ? 50 : 1500);
}
function flushSave() { if (saveT && state.book) { clearTimeout(saveT); saveT = null; dbWrite(state.book); } }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSave(); });
window.addEventListener('pagehide', flushSave);

/* ---------------- input ---------------- */
function next() { state.mode === 'text' ? nextText() : nextPage(); }
function prev() { state.mode === 'text' ? prevText() : prevPage(); }
function toggleUI(force) { document.body.classList.toggle('ui-off', force != null ? !force : undefined); }
let pd = null;
const stage = $('#stage');
stage.addEventListener('pointerdown', e => { pd = { x: e.clientX, y: e.clientY, t: Date.now(), hadSel: !!selInfo() || !selBar.classList.contains('hidden') }; });
stage.addEventListener('pointercancel', () => { pd = null; });
stage.addEventListener('pointerup', e => {
  if (!pd) return;
  const dx = e.clientX - pd.x, dy = e.clientY - pd.y, dt = Date.now() - pd.t, hadSel = pd.hadSel; pd = null;
  if (selInfo()) return;                       // finishing a text selection
  if (hadSel) { clearSel(); return; }          // a tap just dismisses the selection / highlight menu
  const uiOn = !document.body.classList.contains('ui-off');
  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) { if (uiOn) toggleUI(false); dx < 0 ? next() : prev(); return; }
  if (Math.abs(dx) < 12 && Math.abs(dy) < 12 && dt < 600) {
    if (uiOn) { toggleUI(false); return; }
    const r = stage.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width;
    const fig = e.target && e.target.closest && e.target.closest('figure');
    if (fig && fx >= 0.2 && fx <= 0.8) { openLightbox(fig.querySelector('img').src); return; }
    const mk = e.target && e.target.closest && e.target.closest('mark.hl');
    if (mk && fx >= 0.15 && fx <= 0.85) { markBar(mk.dataset.h); return; }
    const tl = e.target && e.target.closest && e.target.closest('p.tl');
    if (tl && fx >= 0.15 && fx <= 0.85 && jumpFromContents(+tl.dataset.i)) return;
    if (fx < 0.28) prev(); else if (fx > 0.72) next(); else toggleUI(true);
  }
});
document.addEventListener('keydown', e => {
  if ($('#reader').classList.contains('hidden')) return;
  if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); next(); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); prev(); }
  else if (e.key === 'Escape') { closeSheets(); toggleUI(false); $('#lightbox').classList.add('hidden'); $('#hlView').classList.add('hidden'); clearSel(); }
});

function jumpFromContents(i) {
  const P = state.parsed.paras, line = P[i]; if (!line) return false;
  const key = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const k = key(line.s).slice(0, 30); if (k.length < 3) return false;
  let hit = -1, para = -1;
  for (let j = i + 1; j < P.length; j++) {
    const p = P[j]; if (p.toc != null || p.t === 'img') continue;
    const pk = key(p.s).slice(0, 30);
    if (pk.length >= 3 && (pk.startsWith(k) || (k.startsWith(pk) && pk.length >= 6))) { if (p.t === 'h') { hit = j; break; } if (para < 0) para = j; }
  }
  if (hit < 0) hit = para;
  if (hit < 0 && /^\d+$/.test(line.toc) && +line.toc <= state.parsed.numPages && +line.toc > line.pg) hit = firstParaOnPage(+line.toc);
  if (hit < 0) return false;
  goToPara(hit); savePos(); return true;
}
function openLightbox(src) { const lb = $('#lightbox'); $('#lbImg').src = src; lb.classList.remove('zoom', 'hidden'); }
$('#lbImg').onclick = e => { e.stopPropagation(); const lb = $('#lightbox'); lb.classList.toggle('zoom'); $('#lbHint').textContent = lb.classList.contains('zoom') ? 'Drag to look around · tap to fit' : 'Tap the image to zoom'; };
$('#lbClose').onclick = () => $('#lightbox').classList.add('hidden');
let sliding = false;
const slider = $('#slider');
slider.addEventListener('input', () => { sliding = true; $('#barRight').textContent = Math.round(slider.value / 10) + '%'; });
slider.addEventListener('change', () => {
  sliding = false; const f = slider.value / 1000;
  if (state.preview && state.mode === 'text') { previewWait(); updateLabels(); return; }
  if (state.mode === 'page') renderPdfPage(1 + Math.round(f * (state.pdf.numPages - 1)));
  else {
    const target = f * state.cum[state.cum.length - 1]; let lo = 0, hi = state.parsed.paras.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (state.cum[mid] <= target) lo = mid; else hi = mid - 1; }
    goToPara(lo);
  }
  savePos();
});

/* ---------------- highlights ---------------- */
const HL = { cache: {}, writing: {} };
const emptyHL = () => ({ items: [], del: [], updated: 0 });
const hlRef = id => DB.doc('data/users/' + UID + '/meta').collection('highlights').doc(id);
function mergeHL(a, b) {
  a = a || emptyHL(); b = b || emptyHL();
  const del = [...new Set([...(a.del || []), ...(b.del || [])])].slice(-800), ds = new Set(del), map = new Map();
  [...(a.items || []), ...(b.items || [])].forEach(h => { if (h && h.id && !ds.has(h.id)) map.set(h.id, Object.assign({}, map.get(h.id) || {}, h)); });
  const items = [...map.values()].sort((x, y) => ((x.pct || 0) - (y.pct || 0)) || (x.a[0] - y.a[0]) || (x.a[1] - y.a[1]));
  return { items, del, updated: Math.max(a.updated || 0, b.updated || 0) };
}
const sameHL = (a, b) => a.items.length === b.items.length && a.del.length === b.del.length &&
  a.items.every((h, i) => h.id === b.items[i].id && h.a[0] === b.items[i].a[0] && h.a[1] === b.items[i].a[1] && h.v === b.items[i].v);
async function loadHL(id, withCloud) {
  let local = HL.cache[id] || (await iget('cache', 'hl:' + id)) || emptyHL();
  local = mergeHL(local, null); HL.cache[id] = local;
  if (withCloud && DB) {
    try {
      const snap = await hlRef(id).get();
      const cloud = snap.exists ? mergeHL(snap.data(), null) : emptyHL();
      const m = mergeHL(local, cloud);
      if (!sameHL(m, local)) { HL.cache[id] = m; iput('cache', 'hl:' + id, m); }
      if (!sameHL(m, cloud)) hlCloudWrite(id);
    } catch (e) {}
  }
  return HL.cache[id];
}
async function saveHL(id) { const d = HL.cache[id]; if (!d) return; d.updated = Date.now(); await iput('cache', 'hl:' + id, d); hlCloudWrite(id); }
async function hlCloudWrite(id) {
  if (!DB) return;
  if (HL.writing[id]) { HL.writing[id].dirty = true; return; }
  HL.writing[id] = { dirty: false };
  try { do { HL.writing[id].dirty = false; const d = HL.cache[id]; await hlRef(id).set({ items: d.items, del: d.del, updated: d.updated || Date.now() }); } while (HL.writing[id].dirty); }
  catch (e) {} finally { delete HL.writing[id]; }
}
// if the book was prepared with a different version of the reader, find each highlight again by its text
function relocateHL(id) {
  const d = HL.cache[id]; if (!d || !state.parsed) return false;
  let ch = false;
  d.items.forEach(h => { if (h.v === PARSE_VER) return; const r = locateText(h.t, h.pg); if (r) { h.a = r.a; h.b = r.b; } h.v = PARSE_VER; ch = true; });
  return ch;
}
function locateText(text, pg, Pin) {
  const P = Pin || state.parsed.paras, norm = t => (t || '').replace(/\s+/g, ' ').trim();
  const t = norm(text), head = t.slice(0, 40), tail = t.slice(-40);
  const order = []; for (let i = 0; i < P.length; i++) if (P[i].s) order.push(i);
  order.sort((x, y) => Math.abs(P[x].pg - pg) - Math.abs(P[y].pg - pg));
  for (const i of order) {
    const s = norm(P[i].s), k = s.indexOf(head); if (k < 0) continue;
    if (s.indexOf(t, k) === k) return { a: [i, k], b: [i, k + t.length] };
    for (let j = i + 1; j < Math.min(P.length, i + 40); j++) { const e = norm(P[j].s).indexOf(tail); if (e >= 0) return { a: [i, k], b: [j, e + tail.length] }; }
    return { a: [i, k], b: [i, s.length] };
  }
  return null;
}
function applyMarks(s, e) {
  if (state.preview) return;
  const d = state.book && HL.cache[state.book.id]; if (!d) return;
  d.items.forEach(h => {
    if (h.b[0] < s || h.a[0] >= e) return;
    for (let i = Math.max(h.a[0], s); i <= Math.min(h.b[0], e - 1); i++) {
      const el = flow.querySelector('[data-i="' + i + '"]'); if (!el) continue;
      markEl(el, i === h.a[0] ? h.a[1] : 0, i === h.b[0] ? h.b[1] : Infinity, h.id);
    }
  });
}
function markEl(el, st, en, id) {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nodes = []; let pos = 0, n;
  while ((n = w.nextNode())) { const L = n.nodeValue.length; if (pos + L > st && pos < en) nodes.push([n, pos]); pos += L; if (pos >= en) break; }
  nodes.forEach(([node, p0]) => {
    const L = node.nodeValue.length, a = Math.max(0, st - p0), b = Math.min(L, en - p0); if (b <= a) return;
    if (b < L) node.splitText(b);
    if (a > 0) node = node.splitText(a);
    const m = document.createElement('mark'); m.className = 'hl'; m.dataset.h = id;
    node.parentNode.insertBefore(m, node); m.appendChild(node);
  });
}
function selInfo() {
  const sel = window.getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0); if (!flow.contains(r.commonAncestorContainer)) return null;
  const pos = (node, off, isEnd) => {
    let el = node.nodeType === 1 ? node : node.parentElement;
    if (el === flow) {
      const kids = flow.children; el = kids[isEnd ? Math.max(0, off - 1) : Math.min(off, kids.length - 1)];
      return el ? [+el.dataset.i, isEnd ? el.textContent.length : 0] : null;
    }
    el = el && el.closest('[data-i]'); if (!el || !flow.contains(el)) return null;
    const rr = document.createRange(); rr.setStart(el, 0); rr.setEnd(node, off);
    return [+el.dataset.i, rr.toString().length];
  };
  const a = pos(r.startContainer, r.startOffset, false), b = pos(r.endContainer, r.endOffset, true);
  const text = sel.toString().replace(/\s+/g, ' ').trim();
  if (!a || !b || !text) return null;
  return { a, b, text };
}
let lastSel = null, selT = null, barPressed = 0, barMode = null;
const selBar = $('#selBar');
selBar.addEventListener('pointerdown', e => { barPressed = Date.now(); e.preventDefault(); });
selBar.addEventListener('mousedown', e => e.preventDefault());
function showBar(mode, buttons) {
  barMode = mode; selBar.innerHTML = '';
  buttons.forEach(([label, fn]) => { const b = document.createElement('button'); b.textContent = label; b.onclick = ev => { ev.stopPropagation(); fn(); }; selBar.appendChild(b); });
  selBar.classList.remove('hidden');
}
function hideSelBar() { selBar.classList.add('hidden'); barMode = null; }
function copyText(t) {
  try { navigator.clipboard.writeText(t).then(() => toast('Copied'), () => toast('Copying isn’t allowed here')); } catch (e) { toast('Copying isn’t allowed here'); }
}
document.addEventListener('selectionchange', () => {
  if ($('#reader').classList.contains('hidden')) return;
  clearTimeout(selT);
  selT = setTimeout(() => {
    const s = selInfo();
    if (s) {
      lastSel = s;
      if (barMode !== 'sel') showBar('sel', [['Highlight', addHighlight], ['Copy', () => { copyText(lastSel.text); clearSel(); }], ['✕', clearSel]]);
    } else if (barMode === 'sel' && Date.now() - barPressed > 700) hideSelBar();
  }, 150);
});
function clearSel() { try { window.getSelection().removeAllRanges(); } catch (e) {} lastSel = null; hideSelBar(); }
async function addHighlight() {
  const s = selInfo() || lastSel; if (!s || !state.book) return;
  if (state.preview) { clearSel(); toast('You can highlight in a moment, once the whole book is ready (' + (bgJob ? bgJob.pct : 99) + '%)'); return; }
  // snap to whole words
  try {
    const W = /[\p{L}\p{N}'’-]/u;
    const ea = flow.querySelector('[data-i="' + s.a[0] + '"]'), eb = flow.querySelector('[data-i="' + s.b[0] + '"]');
    if (ea) { const t = ea.textContent; let k = s.a[1]; while (k > 0 && W.test(t[k - 1]) && W.test(t[k] || '')) k--; s.text = t.slice(k, s.a[1]) + s.text; s.a = [s.a[0], k]; }
    if (eb) { const t = eb.textContent; let k = s.b[1]; while (k < t.length && W.test(t[k]) && k > 0 && W.test(t[k - 1])) k++; s.text = s.text + t.slice(s.b[1], k); s.b = [s.b[0], k]; }
  } catch (e) {}
  const id = state.book.id, d = HL.cache[id] || (HL.cache[id] = emptyHL()), P = state.parsed.paras, c = chapterFor(s.a[0]);
  d.items.push({ id: 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), a: s.a, b: s.b, t: s.text.slice(0, 4000),
    pg: (P[s.a[0]] || {}).pg || 1, chap: c ? c.title : '', pct: state.cum[s.a[0]] / (state.cum[state.cum.length - 1] || 1), c: Date.now(), v: PARSE_VER });
  HL.cache[id] = mergeHL(d, null);
  clearSel(); rerenderKeepPage(); saveHL(id); toast('Highlighted');
}
function markBar(hid) {
  const id = state.book.id, d = HL.cache[id], h = d && d.items.find(x => x.id === hid); if (!h) return;
  showBar('mark', [['Remove highlight', () => { d.items = d.items.filter(x => x.id !== hid); d.del.push(hid); hideSelBar(); rerenderKeepPage(); saveHL(id); toast('Highlight removed'); }],
    ['Copy', () => { copyText(h.t); hideSelBar(); }], ['✕', hideSelBar]]);
}
function rerenderKeepPage() { if (state.mode !== 'text' || !state.parsed) return; const p = state.page; renderChunk(state.chunk); setPage(p); }
function goToHighlight(h) {
  if (state.mode !== 'text') { renderPdfPage(h.pg); savePos(); return; }
  goToPara(h.a[0]);
  const mk = flow.querySelector('mark[data-h="' + h.id + '"]'); if (mk) setPage(pageOf(mk));
  toggleUI(false); savePos();
}

/* highlights page */
let hlViewBook = null, hlGroups = [];
async function openHL(bookId) {
  hlViewBook = bookId || null; closeSheets(); hideSelBar();
  $('#hlView').classList.remove('hidden'); $('#hlView').scrollTop = 0;
  $('#hlTitle').textContent = bookId ? 'Highlights' : 'All highlights';
  const body = $('#hlBody'); body.innerHTML = '<p class="msg">Loading…</p>';
  const books = bookId ? [state.books.get(bookId)] : [...state.books.values()].sort((a, b) => (b.opened || b.added || 0) - (a.opened || a.added || 0));
  hlGroups = [];
  for (const m of books) { if (!m) continue; const d = await loadHL(m.id, true); if (d.items.length) hlGroups.push([m, d]); }
  renderHL();
}
function renderHL() {
  const body = $('#hlBody'); body.innerHTML = '';
  if (!hlGroups.length) {
    body.innerHTML = '<div class="empty"><div class="big">No highlights yet</div>While reading, press and hold on a word, drag the handles to select the passage, then tap <b>Highlight</b>.</div>';
    return;
  }
  hlGroups.forEach(([m, d]) => {
    if (!hlViewBook) { const t = document.createElement('div'); t.className = 'hl-book'; t.textContent = m.title + ' · ' + d.items.length; body.appendChild(t); }
    else { const t = document.createElement('div'); t.className = 'hl-sub'; t.textContent = m.title + ' · ' + d.items.length + (d.items.length === 1 ? ' highlight' : ' highlights'); body.appendChild(t); }
    d.items.forEach(h => {
      const it = document.createElement('div'); it.className = 'hl-item';
      it.innerHTML = '<div class="hl-text"></div><div class="hl-meta"><span class="hl-where"></span><span><button data-a="copy">Copy</button><button data-a="del">Remove</button></span></div>';
      it.querySelector('.hl-text').textContent = h.t;
      it.querySelector('.hl-where').textContent = (h.chap ? h.chap + ' · ' : '') + Math.round((h.pct || 0) * 100) + '%';
      it.querySelector('.hl-text').onclick = () => openAtHighlight(m.id, h);
      it.querySelector('[data-a=copy]').onclick = () => copyText(h.t);
      it.querySelector('[data-a=del]').onclick = () => dialog('Remove this highlight?', h.t.length > 140 ? h.t.slice(0, 140) + '…' : h.t, [
        { label: 'Remove', cls: 'danger', fn: () => { d.items = d.items.filter(x => x.id !== h.id); d.del.push(h.id); saveHL(m.id); if (!d.items.length) hlGroups = hlGroups.filter(g => g[1] !== d); renderHL(); if (state.book && state.book.id === m.id) rerenderKeepPage(); } },
        { label: 'Cancel' }]);
      body.appendChild(it);
    });
  });
}
async function openAtHighlight(bookId, h) {
  $('#hlView').classList.add('hidden');
  if (!state.book || state.book.id !== bookId) { await openBook(bookId); if (!state.book || state.book.id !== bookId) return; }
  if (state.preview && state.mode === 'text') { previewWait(); return; }
  goToHighlight(h);
}
$('#hlBack').onclick = () => $('#hlView').classList.add('hidden');
$('#hlCopyAll').onclick = () => {
  if (!hlGroups.length) return;
  const out = hlGroups.map(([m, d]) => m.title + '\n\n' + d.items.map(h => '“' + h.t + '”\n— ' + (h.chap ? h.chap + ', ' : '') + Math.round((h.pct || 0) * 100) + '%').join('\n\n')).join('\n\n\n');
  copyText(out);
};
$('#allHlBtn').onclick = () => openHL(null);
$('#hlBtn').onclick = () => { if (state.book) openHL(state.book.id); };

/* ---------------- settings & contents ---------------- */
$('#setBtn').onclick = () => { applySettings(); openSheet('#setSheet'); };
$('#setSheet').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const para = curPara(), pg = state.mode === 'page' ? state.pageNum : (state.parsed.paras[para] || { pg: 1 }).pg;
  if (b.dataset.fs) settings.fs = +b.dataset.fs;
  else if (b.dataset.act === 'fs-') settings.fs = Math.max(13, settings.fs - 1);
  else if (b.dataset.act === 'fs+') settings.fs = Math.min(34, settings.fs + 1);
  else {
    const seg = b.closest('.seg'); const k = seg && seg.dataset.key; if (!k) return;
    if (k === 'mode') {
      state.mode = b.dataset.v; state.book.mode = state.mode;
      await showMode(para, pg); savePos(true); return;
    }
    settings[k] = b.dataset.v;
  }
  saveSettings(); applySettings();
  if (state.mode === 'text') goToPara(para);
  savePos();
});
$('#tocBtn').onclick = () => {
  if (state.preview && state.mode === 'text') { previewWait(); return; }
  const box = $('#tocList'); box.innerHTML = '';
  const T = state.parsed.toc;
  if (!T.length) { box.innerHTML = '<p class="msg">This PDF has no table of contents. Use the slider at the bottom to jump around.</p>'; }
  const cur = chapterFor(curPara());
  T.forEach(t => {
    const a = document.createElement('a'); a.href = '#'; a.className = 'd' + Math.min(2, t.depth) + (t === cur ? ' cur' : '');
    a.textContent = t.title;
    a.onclick = ev => { ev.preventDefault(); closeSheets(); toggleUI(false); if (state.mode === 'text') goToPara(t.para); else renderPdfPage(t.pg); savePos(); };
    box.appendChild(a);
  });
  openSheet('#tocSheet');
  const c = box.querySelector('.cur'); if (c) c.scrollIntoView({ block: 'center' });
};

let rzT;
window.addEventListener('resize', () => {
  if (!state.book) return;
  const para = curPara(), pg = state.pageNum;
  clearTimeout(rzT);
  rzT = setTimeout(() => { state.mode === 'text' ? goToPara(para) : renderPdfPage(pg); }, 200);
});

/* ---------------- boot ---------------- */
(async () => {
  applySettings();
  const stored = await iall('books');
  (stored || []).forEach(m => { if (m && m.id) state.books.set(m.id, m); });
  renderLibrary();
  initCloud();
})();
})();

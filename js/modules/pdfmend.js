/* PdfMend business module: local PDF toolbox + bring-your-own-key AI summaries.
   Flow: choose PDFs on this device -> merge, split by page range, compact the file structure,
   or extract the text that is already in the text layer -> optional AI summary and answers
   -> keep the result locally -> export (Pro).
   Free: merge, split, compact, and basic text extraction (page limited), up to ~20 AI runs per
   month (soft limit). Pro: unlimited AI runs + export.
   PdfMend has no OCR in v1: text extraction only reads an existing text layer. It is a file tool;
   it does not sign, notarize, or certify documents.
   Factory module contract: MODULE = { id, title, order, init(ctx), render(el) }. */
import { makeLimit } from './limit.js';
import { PDFDocument } from '../../vendor/pdflib/pdf-lib.esm.js';

export const MODULE = {
  id: 'pdfmend',
  title: 'PDF tools',
  order: 70,
  async init(ctx) {
    const api = makePdfmend(ctx.config, ctx);
    ctx.pdfmend = api;
    return api;
  },
  render(el) { el.__api.render(el); }
};

const CAPTION = 'AI summaries are informational only. PdfMend does not sign, notarize, or certify documents.';
const SCOPE = 'PdfMend processes PDF files on your device. It has no OCR in v1, so text extraction only reads an existing text layer. It does not sign, notarize, or certify documents, and it is not a substitute for professional or legal review.';
const SENSITIVE = 'PDFs can contain personal or business data. Check your provider policy before sending sensitive content to AI.';

function makeMonthLimit(prefix, max) {
  function monthKey() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
  function getUsage() { try { return parseInt(window.localStorage.getItem(prefix + monthKey()) || '0', 10) || 0; } catch (e) { return 0; } }
  function remaining() { return Math.max(0, max - getUsage()); }
  function recordUsage() { try { window.localStorage.setItem(prefix + monthKey(), String(getUsage() + 1)); } catch (e) {} }
  return { max, getUsage, remaining, recordUsage };
}

export function makePdfmend(config, ctx) {
  const cfg = config || {};
  const pm = cfg.pdfmend || {};
  const maxChars = pm.maxChars || 20000;
  const freePages = pm.freePages || 10;
  const maxFiles = pm.maxFiles || 12;
  const aiLimit = (ctx && ctx.limit) || makeLimit({ prefix: 'pdfmend_ai_', max: 20 });
  const isPro = () => Boolean(ctx && ctx.pro && ctx.pro.isPro && ctx.pro.isPro());
  const apiKey = () => (ctx.settings && ctx.settings.getKey) ? ctx.settings.getKey() : '';
  let jobLog = [];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function bytes(file) { return file.arrayBuffer(); }

  /* ---------- data ---------- */
  async function listJobs() { return (await ctx.db.getAll('jobs')).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 30); }
  async function addJob(rec) {
    const type = String(rec.type || 'unknown').slice(0, 40);
    const id = await ctx.db.add('jobs', { type, inFiles: String(rec.inFiles || '').slice(0, 400), outFiles: String(rec.outFiles || '').slice(0, 400), createdAt: new Date().toISOString() });
    return { ok: true, id };
  }
  async function deleteJob(id) { await ctx.db.remove('jobs', id); return { ok: true }; }

  /* ---------- local PDF operations (Free) ---------- */
  async function merge(files) {
    const list = (files || []).slice(0, maxFiles);
    if (list.length < 2) return { ok: false, error: 'Choose at least two PDF files to merge.' };
    const dest = await PDFDocument.create();
    let total = 0;
    for (const f of list) {
      const src = await PDFDocument.load(await bytes(f));
      const pages = await dest.copyPages(src, src.getPageIndices());
      pages.forEach((p) => dest.addPage(p));
      total += pages.length;
    }
    const out = await dest.save({ useObjectStreams: true });
    return { ok: true, size: out.length, pages: total, files: list.length, bytes: out, name: 'pdfmend-merged.pdf' };
  }
  async function split(file, fromPage, toPage) {
    if (!file) return { ok: false, error: 'Choose a PDF to split.' };
    const doc = await PDFDocument.load(await bytes(file));
    const total = doc.getPageCount();
    const from = Math.max(1, Math.min(total, parseInt(fromPage, 10) || 1));
    const to = Math.max(from, Math.min(total, parseInt(toPage, 10) || total));
    const out = await PDFDocument.create();
    const pages = await out.copyPages(doc, Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i));
    pages.forEach((p) => out.addPage(p));
    const data = await out.save({ useObjectStreams: true });
    return { ok: true, size: data.length, pages: to - from + 1, from, to, total, bytes: data, name: 'pdfmend-pages-' + from + '-' + to + '.pdf' };
  }
  async function compact(file) {
    if (!file) return { ok: false, error: 'Choose a PDF to compact.' };
    const doc = await PDFDocument.load(await bytes(file));
    let removed = 0;
    try { doc.removeUnusedResources(); removed = 1; } catch (e) { removed = 0; }
    const data = await doc.save({ useObjectStreams: true, addDefaultPage: false });
    const before = file.size;
    return {
      ok: true, before, size: data.length, pages: doc.getPageCount(), removedResources: removed, bytes: data,
      name: String(file.name || 'document.pdf').replace(/\.pdf$/i, '') + '-compact.pdf'
    };
  }
  /* Text extraction: reads an existing text layer only. No OCR. */
  async function extractText(file, opts) {
    opts = opts || {};
    if (!file) return { ok: false, error: 'Choose a PDF to extract text from.' };
    const pdfjs = await import('../../vendor/pdfjs/pdf.mjs');
    if (pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
      pdfjs.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.mjs';
    }
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await bytes(file)) }).promise;
    const total = doc.numPages;
    const cap = isPro() ? Math.min(total, pm.maxPages || 400) : Math.min(total, freePages);
    const parts = [];
    let blank = 0;
    for (let i = 1; i <= cap; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const line = (tc.items || []).map((it) => (it && it.str) ? it.str : '').join(' ').replace(/\s+/g, ' ').trim();
      if (!line) blank++;
      parts.push(line);
    }
    const text = parts.join('\n').trim();
    return {
      ok: true, text, pages: cap, total, blank,
      note: cap < total ? 'Extraction limited to ' + cap + ' of ' + total + ' pages on the current plan.' : '',
      noTextLayer: !text
    };
  }

  /* ---------- AI (BYOK, no proxy; Pro) ---------- */
  async function ask(question, text, opts) {
    opts = opts || {};
    const body = String(text || '').trim();
    if (!body) return { ok: false, error: 'Extract text from a PDF first, then ask your question.' };
    if (!isPro() && aiLimit.remaining() === 0) {
      return { ok: false, error: 'Free plan AI runs are used up this month (up to ~' + aiLimit.max + '). Pro removes the limit.' };
    }
    const clip = body.length > maxChars ? body.slice(0, maxChars) + '\n[...truncated]' : body;
    const r = await ctx.gemini.extract(JSON.stringify({ question: String(question || 'Summarize this document in a few sentences.'), text: clip }), { mock: !!opts.mock, apiKey: apiKey(), provider: 'gemini' });
    if (!r.ok) return { ok: false, error: r.error || 'AI request failed.' };
    if (!isPro()) aiLimit.recordUsage();
    return { ok: true, data: r.data, truncated: body.length > maxChars, chars: body.length };
  }

  /* ---------- export (Pro) ---------- */
  function download(name, bytes, label) {
    if (!isPro()) return { ok: false, error: 'Export is a Pro feature. Upgrade to Pro to save files to your device.' };
    const blob = bytes instanceof Uint8Array ? new Blob([bytes], { type: 'application/pdf' }) : new Blob([String(bytes)], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return { ok: true, file: name, label };
  }

  /* ---------- UI ---------- */
  async function render(el) {
    const api = el.__api;
    const jobs = await listJobs();
    const monthLeft = aiLimit.remaining();
    el.innerHTML =
      '<div class="panel"><h2>PDF files</h2>' +
      '<div class="row"><button class="primary" data-x="pick">Choose PDF files</button>' +
      '<button class="ghost" data-x="pickone">Choose one PDF</button></div>' +
      '<input data-x="filemany" type="file" accept="application/pdf" multiple hidden />' +
      '<input data-x="fileone" type="file" accept="application/pdf" hidden />' +
      '<div class="list" data-x="picked"></div>' +
      '<p class="muted small">Files stay on this device. Nothing is uploaded to us.' + (isPro() ? ' Up to ' + (pm.maxFiles || 12) + ' files per operation.' : ' Up to ' + (pm.maxFiles || 12) + ' files per operation; text extraction is limited to ' + freePages + ' pages on Free.') + '</p>' +
      '</div>' +
      '<div class="panel"><h2>Tools</h2>' +
      '<div class="grid">' +
      '<label><span>Split from page</span><input data-x="from" type="number" min="1" value="1" /></label>' +
      '<label><span>Split to page</span><input data-x="to" type="number" min="1" value="1" /></label>' +
      '</div>' +
      '<div class="row"><button class="ghost" data-x="merge">Merge selected</button>' +
      '<button class="ghost" data-x="split">Split range</button>' +
      '<button class="ghost" data-x="compact">Compact</button>' +
      '<button class="ghost" data-x="extract">Extract text</button></div>' +
      '<div data-x="out" class="small"></div>' +
      '<p class="muted small">Merging, splitting, and compacting are local file operations. Compact re-saves the file structure; the size change depends on the source file, and PdfMend makes no compression guarantee.</p>' +
      '</div>' +
      '<div class="panel"><h2>Extracted text</h2>' +
      '<textarea data-x="text" rows="10" placeholder="Extracted text appears here. v1 has no OCR, so scanned pages without a text layer come back empty."></textarea>' +
      '<div class="row"><button class="ghost" data-x="copytext">Copy text</button></div>' +
      '<p class="muted small">' + SCOPE + '</p>' +
      '</div>' +
      '<div class="panel"><h2>AI summary and questions</h2>' +
      '<input data-x="question" placeholder="What should I focus on in this document?" maxlength="200" />' +
      '<div class="row"><button class="primary" data-x="ask">Ask (AI, Pro)</button>' +
      '<button class="ghost" data-x="askmock">Offline preview</button>' +
      '<button class="ghost" data-x="savetext">Save text as .txt (Pro)</button></div>' +
      '<div data-x="out-ai" class="small"></div>' +
      '<p class="muted small">Uses your own Gemini key, sent directly from your browser to the provider. We are not in the middle and we do not store the request. ' + (isPro() ? 'Pro: unlimited AI runs.' : 'Free: up to ~' + aiLimit.max + ' AI runs per month, ' + monthLeft + ' left.') + '</p>' +
      '<p class="muted small">' + CAPTION + '</p>' +
      '<p class="muted small">' + SENSITIVE + '</p>' +
      '</div>' +
      '<div class="panel"><h2>Job log</h2><div class="list" data-x="jobs"></div>' +
      '<p class="muted small">Job log keeps names, sizes, and dates on this device only. The PDF content is not stored.</p>' +
      '</div>';

    function q(s) { return el.querySelector(s); }
    let picked = [];

    function renderPicked() {
      const box = q('[data-x="picked"]');
      if (!picked.length) { box.innerHTML = '<p class="muted">No PDFs chosen yet.</p>'; return; }
      box.innerHTML = picked.map((f, i) => '<div class="item"><b>' + esc(f.name) + '</b> <span class="muted small">' + (f.size / 1024).toFixed(0) + ' KB</span></div>').join('');
    }
    function renderJobs() {
      const box = q('[data-x="jobs"]');
      if (!jobs.length) { box.innerHTML = '<p class="muted">No PDF jobs recorded yet.</p>'; return; }
      box.innerHTML = jobs.map((j) =>
        '<div class="item"><b>' + esc(j.type) + '</b> <span class="muted small">' + esc(String(j.outFiles || '').slice(0, 48)) + '</span>' +
        '<span class="grow"></span><button class="ghost" data-dj="' + esc(j.id) + '">Delete</button></div>').join('');
      box.querySelectorAll('[data-dj]').forEach((b) => {
        b.addEventListener('click', async () => { await api.deleteJob(Number(b.dataset.dj)); await render(el); });
      });
    }
    function log(type, inFile, outFile) { api.addJob({ type, inFiles: inFile, outFiles: outFile }); renderJobs(); }
    function show(r) {
      const box = q('[data-x="out"]');
      if (!r.ok) { box.innerHTML = '<p class="muted small">' + esc(r.error || 'Operation failed.') + '</p>'; return; }
      box.innerHTML = '<p><b>' + esc(r.name || 'Done.') + '</b> - ' + (r.size / 1024).toFixed(0) + ' KB' + (r.before ? ' (source ' + (r.before / 1024).toFixed(0) + ' KB, ' + Math.round((1 - r.size / r.before) * 100) + '% smaller)' : '') + (r.pages ? ', ' + r.pages + ' page(s)' : '') + '</p>';
      log(r.label || 'pdf', (r.inName || '') + ' -> ', r.name || '');
    }
    function showText(t) {
      const box = q('[data-x="out"]');
      if (!t.ok) { box.innerHTML = '<p class="muted small">' + esc(t.error || 'Extraction failed.') + '</p>'; return; }
      q('[data-x="text"]').value = t.text;
      const noLayer = t.noTextLayer ? ' No text layer was found on these pages; v1 has no OCR.' : '';
      box.innerHTML = '<p><b>' + t.pages + ' page(s) read' + (t.total > t.pages ? ' of ' + t.total : '') + '</b>' + (t.blank ? ', ' + t.blank + ' with no text' : '') + noLayer + '</p>' + (t.note ? '<p class="muted small">' + esc(t.note) + '</p>' : '');
      log('extract', (t.inName || ''), t.text.length + ' chars');
    }

    q('[data-x="pick"]').addEventListener('click', () => { q('[data-x="filemany"]').click(); });
    q('[data-x="filemany"]').addEventListener('change', async () => {
      const fs = q('[data-x="filemany"]').files;
      if (fs && fs.length) { picked = Array.from(fs).slice(0, pm.maxFiles || 12); renderPicked(); }
    });
    q('[data-x="pickone"]').addEventListener('click', () => { q('[data-x="fileone"]').click(); });
    q('[data-x="fileone"]').addEventListener('change', async () => {
      const fs = q('[data-x="fileone"]').files;
      if (fs && fs[0]) { picked = [fs[0]]; renderPicked(); }
    });
    q('[data-x="merge"]').addEventListener('click', () => runOp(async () => api.merge(picked), show));
    q('[data-x="split"]').addEventListener('click', () => {
      if (!picked[0]) { q('[data-x="out"]').innerHTML = '<p class="muted small">Choose one PDF first, then set the page range.</p>'; return; }
      runOp(async () => api.split(picked[0], q('[data-x="from"]').value, q('[data-x="to"]').value), show);
    });
    q('[data-x="compact"]').addEventListener('click', () => {
      if (!picked[0]) { q('[data-x="out"]').innerHTML = '<p class="muted small">Choose one PDF first.</p>'; return; }
      runOp(async () => api.compact(picked[0]), show);
    });
    q('[data-x="extract"]').addEventListener('click', () => {
      if (!picked[0]) { q('[data-x="out"]').innerHTML = '<p class="muted small">Choose one PDF first.</p>'; return; }
      runOp(async () => { const r = await api.extractText(picked[0]); r.inName = picked[0] ? picked[0].name : ''; return r; }, showText);
    });
    q('[data-x="copytext"]').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(q('[data-x="text"]').value); q('[data-x="out"]').innerHTML = '<p>Copied the extracted text to your clipboard.</p>'; }
      catch (e) { q('[data-x="out"]').innerHTML = '<p class="muted small">Copy failed - select the text manually.</p>'; }
    });
    q('[data-x="ask"]').addEventListener('click', () => runOp(async () => api.ask(q('[data-x="question"]').value, q('[data-x="text"]').value, { mock: false }), showAi));
    q('[data-x="askmock"]').addEventListener('click', () => runOp(async () => api.ask(q('[data-x="question"]').value, q('[data-x="text"]').value, { mock: true }), showAi));
    function showAi(r) {
      const box = q('[data-x="out-ai"]');
      if (!r.ok) { box.innerHTML = '<p class="muted small">' + esc(r.error || 'AI request failed.') + '</p>'; return; }
      const d = r.data || {};
      box.innerHTML = '<p><b>' + esc(d.summary || 'Done.') + '</b></p>' +
        (d.points && d.points.length ? '<ul>' + d.points.map((p) => '<li>' + esc(p) + '</li>').join('') + '</ul>' : '') +
        '<p class="muted small">' + CAPTION + '</p>';
    }
    q('[data-x="savetext"]').addEventListener('click', () => {
      const text = q('[data-x="text"]').value;
      if (!text) { q('[data-x="out-ai"]').innerHTML = '<p class="muted small">Extract text before saving it.</p>'; return; }
      const r = api.download('pdfmend-text.txt', text, 'text');
      q('[data-x="out-ai"]').innerHTML = r.ok ? '<p>Saved ' + esc(r.file) + ' to your device.</p>' : '<p class="muted small">' + esc(r.error) + '</p>';
    });
    function showAsync() { q('[data-x="out"]').innerHTML = '<p class="muted small">Working... keep this tab open.</p>'; }
    function runOp(fn, renderFn) { showAsync(); Promise.resolve().then(fn).then(renderFn).catch((e) => q('[data-x="out"]').innerHTML = '<p class="muted small">' + esc((e && e.message) || 'Operation failed.') + '</p>'); }

    renderPicked();
    renderJobs();
  }

  return {
    listJobs, addJob, deleteJob, merge, split, compact, extractText, ask, download, render
  };
}
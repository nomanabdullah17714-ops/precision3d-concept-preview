#!/usr/bin/env node
/*
 * Precision3D concept page audit.
 *
 * Loads index.html from a local static server in headless Chromium at a
 * mobile and a 1366px desktop viewport, and checks that the page is fully
 * self-contained and that its main flows work. Every request that leaves the
 * local server is blocked and reported as a failure.
 *
 * Usage: node audit/audit.js [--out audit-output]
 *
 * Optional environment:
 *   EXPECTED_MAILTO          comma-separated recipients the brief email draft must target exactly
 *                            (default: the two Precision3D contact addresses)
 *   EXPECTED_SUBJECT_PREFIX  text the brief email subject must start with, e.g. "[Concept preview]"
 *   AUDIT_CHROMIUM           path to a Chromium binary (defaults to Playwright's own)
 *   AUDIT_PAGE               page to audit, relative to the repo root (default index.html)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PAGE = process.env.AUDIT_PAGE || 'index.html';
const outArg = process.argv.indexOf('--out');
const OUT = path.resolve(outArg > -1 ? process.argv[outArg + 1] : path.join(ROOT, 'audit-output'));
const SHOTS = path.join(OUT, 'screenshots');
// The concept's drafts go to Precision3D's own public contact addresses (decided 2026-12-06).
const DEFAULT_MAILTO = 'max.martikainen@precision3d.fi,oskari.niemi@precision3d.fi';
const EXPECTED_MAILTO = (process.env.EXPECTED_MAILTO || DEFAULT_MAILTO).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const EXPECTED_SUBJECT_PREFIX = process.env.EXPECTED_SUBJECT_PREFIX || '';

const SECTIONS = ['hero', 'make', 'idea-to-part', 'process', 'services', 'applications', 'materials', 'why', 'quote', 'visit', 'faq'];
const ESSENTIAL_KEYS = ['p3d-theme', 'p3d-lang', 'p3d-consent'];
const HISTORY_KEYS = ['p3d-brief-history', 'p3d-wa-chat', 'p3d-assistant-chat'];
const MAX_PAGE_BYTES = 8 * 1024 * 1024;

const VIEWPORTS = [
  { name: 'mobile', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { name: 'desktop-1366', viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
];

/* ---------------------------------------------------------------- results */
const results = [];
let group = '';
async function check(name, fn) {
  const r = { group, name, ok: false, detail: '' };
  try {
    const out = await fn();
    if (out === false) throw new Error('assertion failed');
    r.ok = true;
    if (typeof out === 'string') r.detail = out;
  } catch (e) {
    r.detail = String((e && e.message) || e).split('\n')[0].slice(0, 300);
  }
  results.push(r);
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.group}] ${r.name}${r.detail ? '  (' + r.detail + ')' : ''}`);
  return r.ok;
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

/* ---------------------------------------------------------- static server */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json' };
function serve() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/* ----------------------------------------------------------------- helpers */
function parseMailto(href) {
  assert(href && href.startsWith('mailto:'), `not a mailto link: ${String(href).slice(0, 60)}`);
  const rest = href.slice('mailto:'.length);
  const q = rest.indexOf('?');
  const to = decodeURIComponent(q > -1 ? rest.slice(0, q) : rest).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const params = new URLSearchParams(q > -1 ? rest.slice(q + 1).replace(/\+/g, '%2B') : '');
  return { to, subject: params.get('subject') || '', body: params.get('body') || '' };
}
const EMAIL_RE = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

async function scrollThrough(page) {
  await page.evaluate(async () => {
    const step = Math.max(200, Math.floor(innerHeight * 0.8));
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) { scrollTo(0, y); await new Promise(r => setTimeout(r, 40)); }
    scrollTo(0, 0);
  });
  await page.waitForTimeout(300);
}

async function visibleLangButton(page, lang) {
  let btn = page.locator(`.lang button[data-lang="${lang}"]`).filter({ visible: true }).first();
  if (await btn.count()) return btn;
  // Mobile: the language switch lives inside the menu.
  const menu = page.locator('#menuBtn');
  if (await menu.isVisible() && (await menu.getAttribute('aria-expanded')) !== 'true') await menu.click();
  btn = page.locator(`.lang button[data-lang="${lang}"]`).filter({ visible: true }).first();
  assert(await btn.count(), `no visible ${lang.toUpperCase()} button`);
  return btn;
}
async function setLang(page, lang) {
  const b = await visibleLangButton(page, lang);
  await b.click();
  await page.waitForFunction(l => document.documentElement.lang === (l === 'fi' ? 'fi' : 'en-GB'), lang, { timeout: 3000 });
  const menu = page.locator('#menuBtn');
  if (await menu.isVisible() && (await menu.getAttribute('aria-expanded')) === 'true') await menu.click();
}
async function dismissConsent(page, how = '#ckEssential') {
  const ck = page.locator('#consent');
  await ck.waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
  if (await ck.isVisible()) { await page.click(how); await ck.waitFor({ state: 'hidden', timeout: 3000 }); }
}
async function i18nTexts(page) {
  return page.$$eval('[data-i18n]', els => els.map(e => ({ k: e.getAttribute('data-i18n'), v: (e.textContent || '').trim() })));
}

/* ------------------------------------------------------------- the audit */
async function auditViewport(browser, origin, vp, net) {
  const url = `${origin}/${PAGE === 'index.html' ? '' : PAGE}`;
  const errors = [];
  const newContext = async () => {
    const ctx = await browser.newContext({
      viewport: vp.viewport, deviceScaleFactor: vp.deviceScaleFactor, isMobile: vp.isMobile, hasTouch: vp.hasTouch,
      reducedMotion: 'reduce', acceptDownloads: true, locale: 'en-GB', serviceWorkers: 'block',
    });
    await ctx.route('**/*', route => {
      const u = route.request().url();
      if (u.startsWith(origin + '/')) return route.continue();
      net.external.push(`${vp.name}: ${u.slice(0, 160)}`);
      return route.abort('blockedbyclient');
    });
    ctx.on('page', p => {
      p.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
      p.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 200)}`); });
      p.on('request', r => { const u = r.url(); if (!u.startsWith(origin + '/') && !/^(data|blob|about):/.test(u)) net.seen.add(u.slice(0, 160)); });
    });
    return ctx;
  };

  /* ---- 1. Load and structure (fresh visitor) ---- */
  group = `${vp.name} · load`;
  let ctx = await newContext();
  let page = await ctx.newPage();
  let resp;
  await check('Page loads with HTTP 200', async () => { resp = await page.goto(url, { waitUntil: 'load' }); assert(resp && resp.status() === 200, `status ${resp && resp.status()}`); });
  await check('Title is set and html lang is en-GB', async () => {
    const [title, lang] = await page.evaluate(() => [document.title, document.documentElement.lang]);
    assert(title.trim().length > 0, 'empty title'); assert(lang === 'en-GB', `lang=${lang}`); return title;
  });
  await check('Consent banner appears on first visit', async () => { await page.locator('#consent').waitFor({ state: 'visible', timeout: 4000 }); });
  await check('Nothing but essential settings stored before consent', async () => {
    const keys = await page.evaluate(() => Object.keys(localStorage));
    const bad = keys.filter(k => !ESSENTIAL_KEYS.includes(k));
    assert(!bad.length, `unexpected keys: ${bad.join(', ')}`);
  });
  await dismissConsent(page);
  await scrollThrough(page);
  await check(`All ${SECTIONS.length} sections render with a heading`, async () => {
    const bad = await page.evaluate(ids => ids.filter(id => {
      const s = document.getElementById(id); if (!s) return true;
      const r = s.getBoundingClientRect(); const h = s.querySelector('h1,h2');
      return r.height < 80 || !h || !h.textContent.trim();
    }), SECTIONS);
    assert(!bad.length, `missing or empty: ${bad.join(', ')}`);
  });
  await check('Every in-page link points at an existing element', async () => {
    const bad = await page.$$eval('a[href^="#"]', as => as.map(a => a.getAttribute('href')).filter(h => h.length > 1 && !document.getElementById(h.slice(1))));
    assert(!bad.length, `broken: ${[...new Set(bad)].join(', ')}`);
  });
  await check('All images decode', async () => {
    await page.evaluate(() => Promise.all([...document.images].map(i => { i.loading = 'eager'; return i.decode().catch(() => {}); })));
    const bad = await page.$$eval('img', imgs => imgs.filter(i => !i.complete || i.naturalWidth === 0).map(i => i.alt || i.src.slice(0, 40)));
    assert(!bad.length, `not decoded: ${bad.join(' | ')}`);
    return `${await page.locator('img').count()} images`;
  });
  await check('Images and scripts are embedded (no external src/href)', async () => {
    const bad = await page.evaluate(() => [...document.querySelectorAll('[src],link[href],[srcset]')]
      .map(e => e.getAttribute('src') || e.getAttribute('href') || e.getAttribute('srcset'))
      .filter(v => /^(https?:)?\/\//i.test(v)));
    assert(!bad.length, bad.slice(0, 3).join(' | '));
  });
  await check('Graphics slots are filled', async () => {
    const r = await page.$$eval('[data-gfx]', els => ({ n: els.length, empty: els.filter(e => !e.querySelector('svg,canvas,img')).map(e => e.getAttribute('data-gfx')) }));
    assert(r.n > 0, 'no [data-gfx] slots'); assert(!r.empty.length, `empty: ${r.empty.slice(0, 6).join(', ')}`);
    return `${r.n} slots`;
  });
  await check('No horizontal overflow', async () => {
    const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    assert(sw <= iw + 1, `scrollWidth ${sw} > viewport ${iw}`);
  });
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(SHOTS, `${vp.name}-viewport.png`) });
  await page.screenshot({ path: path.join(SHOTS, `${vp.name}-full.png`), fullPage: true });

  /* ---- 2. Navigation and widgets ---- */
  group = `${vp.name} · interactions`;
  if (vp.isMobile) {
    await check('Mobile menu opens and closes', async () => {
      await page.click('#menuBtn');
      assert((await page.getAttribute('#menuBtn', 'aria-expanded')) === 'true', 'did not open');
      await page.locator('#navLinks a[href="#faq"]').click();
      assert((await page.getAttribute('#menuBtn', 'aria-expanded')) === 'false', 'link click did not close menu');
    });
  } else {
    await check('Theme toggle switches light and dark', async () => {
      const btn = page.locator('.theme-btn').filter({ visible: true }).first();
      const before = await page.getAttribute('html', 'data-theme');
      await btn.click();
      const after = await page.getAttribute('html', 'data-theme');
      assert(before !== after, `stayed ${before}`);
      await btn.click();
      assert((await page.getAttribute('html', 'data-theme')) === before, 'did not switch back');
    });
  }
  await check('Project card opens its detail panel', async () => {
    await page.locator('.mk-card[data-proj="bracket"]').click();
    await page.locator('#mkPanel').waitFor({ state: 'visible', timeout: 3000 });
    assert((await page.getAttribute('.mk-card[data-proj="bracket"]', 'aria-expanded')) === 'true', 'aria-expanded not true');
    assert((await page.locator('#mkPanel #mkTitle').textContent()).trim().length > 0, 'no title in panel');
  });
  await check('Project panel CTA carries the project into the quote form', async () => {
    await page.locator('#mkPanel [data-go="file"]').click();
    await page.waitForFunction(() => document.getElementById('fProj').value === 'bracket', null, { timeout: 3000 });
    assert(await page.isChecked('#p-file'), 'file path not selected');
  });
  await check('Material tabs switch panels', async () => {
    await page.locator('#tab-resin').click();
    assert((await page.getAttribute('#tab-resin', 'aria-selected')) === 'true', 'resin tab not selected');
    assert(await page.locator('#pan-resin').isVisible(), 'resin panel hidden');
    await page.locator('#tab-fdm').click();
  });
  await check('Material need filter narrows the list', async () => {
    await page.locator('.chip[data-need="heat"]').click();
    assert((await page.getAttribute('.chip[data-need="heat"]', 'aria-pressed')) === 'true', 'chip not pressed');
    assert(await page.locator('#needClear').isVisible(), 'clear button not shown');
    await page.locator('#needClear').click();
    assert((await page.getAttribute('.chip[data-need="heat"]', 'aria-pressed')) === 'false', 'clear did not reset');
  });
  await check('FAQ items expand', async () => {
    await page.locator('#fq1').click();
    assert((await page.getAttribute('#fq1', 'aria-expanded')) === 'true', 'not expanded');
    assert(await page.locator('#fa1').isVisible(), 'answer hidden');
  });
  await check('Concept notes sidebar opens and closes', async () => {
    await page.evaluate(() => scrollTo(0, document.getElementById('services').offsetTop));
    await page.locator('#notesTab').click();
    assert((await page.getAttribute('#notes', 'aria-hidden')) === 'false', 'did not open');
    await page.locator('#notesX').click();
    assert((await page.getAttribute('#notes', 'aria-hidden')) === 'true', 'did not close');
  });
  await check('Assistant preview answers a question', async () => {
    await page.locator('#waBtn').click();
    await page.locator('#optAs').click();
    await page.locator('#asPanel').waitFor({ state: 'visible', timeout: 3000 });
    const before = await page.locator('#asMsgs > *').count();
    await page.fill('#asInput', 'Which materials can you print?');
    await page.locator('#asForm button[type=submit]').click();
    await page.waitForFunction(n => document.querySelectorAll('#asMsgs > *').length >= n + 2, before, { timeout: 8000 });
    await page.locator('#asMin').click();
  });
  await check('WhatsApp preview opens and replies', async () => {
    await page.locator('#waBtn').click();
    await page.locator('#optWa').click();
    await page.locator('#waPanel').waitFor({ state: 'visible', timeout: 3000 });
    const before = await page.locator('#waMsgs > *').count();
    await page.fill('#waInput', 'Hello');
    await page.locator('#waForm button[type=submit]').click();
    await page.waitForFunction(n => document.querySelectorAll('#waMsgs > *').length >= n + 2, before, { timeout: 8000 });
    await page.locator('#waClose').click();
  });
  await check('Sample STL loads into the 3D preview', async () => {
    await page.locator('#sampleBtn').scrollIntoViewIfNeeded();
    await page.locator('#sampleBtn').click();
    await page.locator('#fview').waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForFunction(() => document.querySelector('#stage canvas') && document.getElementById('fstats').textContent.trim().length > 0, null, { timeout: 8000 });
    return (await page.locator('#fstats').textContent()).trim().replace(/\s+/g, ' ').slice(0, 80);
  });
  await ctx.close();

  /* ---- 3. Consent ---- */
  group = `${vp.name} · consent`;
  ctx = await newContext(); page = await ctx.newPage();
  await page.goto(url);
  await check('"Essential only" closes the banner and stores functional=false', async () => {
    await dismissConsent(page, '#ckEssential');
    const c = await page.evaluate(() => JSON.parse(localStorage.getItem('p3d-consent')));
    assert(c && c.functional === false, JSON.stringify(c));
  });
  await check('Banner stays closed after reload', async () => {
    await page.reload(); await page.waitForTimeout(1000);
    assert(!(await page.locator('#consent').isVisible()), 'banner shown again');
  });
  await check('Without functional consent, briefs are not stored', async () => {
    await submitBrief(page, { name: 'Audit Essential', email: 'essential@example.com' });
    const keys = await page.evaluate(() => Object.keys(localStorage));
    const leaked = keys.filter(k => HISTORY_KEYS.includes(k));
    assert(!leaked.length, `stored: ${leaked.join(', ')}`);
  });
  await check('Cookie settings reopens the banner in settings view', async () => {
    await page.locator('#ckLink').scrollIntoViewIfNeeded();
    await page.locator('#ckLink').click();
    await page.locator('#ckSet').waitFor({ state: 'visible', timeout: 3000 });
    assert(!(await page.locator('#ckMain').isVisible()), 'main view still visible');
  });
  await check('Enabling functional storage in settings is saved', async () => {
    await page.locator('#ckFn').click();
    assert((await page.getAttribute('#ckFn', 'aria-checked')) === 'true', 'switch did not turn on');
    await page.locator('#ckSave').click();
    await page.locator('#consent').waitFor({ state: 'hidden', timeout: 3000 });
    const c = await page.evaluate(() => JSON.parse(localStorage.getItem('p3d-consent')));
    assert(c && c.functional === true, JSON.stringify(c));
  });
  await check('With functional consent, briefs are kept in history', async () => {
    await page.reload();
    await submitBrief(page, { name: 'Audit Functional', email: 'functional@example.com' });
    const h = await page.evaluate(() => JSON.parse(localStorage.getItem('p3d-brief-history') || '[]'));
    assert(h.length >= 1 && /^P3D-/.test(h[0].ref), `history: ${JSON.stringify(h).slice(0, 80)}`);
  });
  await check('"Accept all" on a fresh visit stores functional=true', async () => {
    const c2 = await newContext(); const p2 = await c2.newPage();
    await p2.goto(url); await dismissConsent(p2, '#ckAccept');
    const c = await p2.evaluate(() => JSON.parse(localStorage.getItem('p3d-consent')));
    await c2.close();
    assert(c && c.functional === true, JSON.stringify(c));
  });
  await ctx.close();

  /* ---- 4. Language ---- */
  group = `${vp.name} · EN/FI`;
  ctx = await newContext(); page = await ctx.newPage();
  await page.goto(url); await dismissConsent(page);
  const en = await i18nTexts(page);
  await check('EN strings render (no raw keys)', async () => {
    const raw = en.filter(x => !x.v || x.v === x.k);
    assert(!raw.length, `${raw.length} raw/empty: ${raw.slice(0, 5).map(x => x.k).join(', ')}`);
    return `${en.length} strings`;
  });
  await check('FI toggle switches language and html lang', async () => {
    await setLang(page, 'fi');
    assert((await page.locator('.lang button[data-lang="fi"]').first().getAttribute('aria-pressed')) === 'true', 'FI not pressed');
  });
  const fi = await i18nTexts(page);
  await check('FI strings render (no raw keys)', async () => {
    const raw = fi.filter(x => !x.v || x.v === x.k);
    assert(!raw.length, `${raw.length} raw/empty: ${raw.slice(0, 5).map(x => x.k).join(', ')}`);
  });
  await check('Copy is translated to Finnish', async () => {
    // Long sentences that read the same in both languages were most likely never translated.
    const same = en.filter((x, i) => fi[i] && x.v === fi[i].v && x.v.length >= 25 && /\s\S+\s/.test(x.v));
    const changed = en.filter((x, i) => fi[i] && x.v !== fi[i].v).length;
    assert(changed / en.length > 0.8, `only ${changed}/${en.length} strings changed`);
    assert(!same.length, `untranslated: ${same.slice(0, 4).map(x => x.k).join(', ')}`);
    return `${changed}/${en.length} strings differ`;
  });
  await check('FI choice persists across reload', async () => {
    await page.reload();
    assert((await page.evaluate(() => document.documentElement.lang)) === 'fi', 'reverted to EN');
    assert((await page.locator('#nav [data-i18n="nav.process"]').first().textContent()).trim() === fi.find(x => x.k === 'nav.process').v, 'nav text not FI');
  });
  if (!vp.isMobile) await page.screenshot({ path: path.join(SHOTS, `${vp.name}-fi.png`) });
  await check('EN toggle restores English', async () => {
    await setLang(page, 'en');
    const now = await i18nTexts(page);
    const diff = now.filter((x, i) => en[i] && x.v !== en[i].v);
    assert(diff.length <= 2, `${diff.length} strings differ from first EN render: ${diff.slice(0, 3).map(x => x.k).join(', ')}`);
  });
  await ctx.close();

  /* ---- 5. Quote brief ---- */
  group = `${vp.name} · quote brief`;
  ctx = await newContext(); page = await ctx.newPage();
  await page.goto(url); await dismissConsent(page);
  await page.locator('#qForm').scrollIntoViewIfNeeded();
  const submit = page.locator('#qForm button[type=submit]');
  await check('Empty submit shows name and email errors', async () => {
    await submit.click();
    assert((await page.getAttribute('#fName', 'aria-invalid')) === 'true', 'name not invalid');
    assert((await page.getAttribute('#fEmail', 'aria-invalid')) === 'true', 'email not invalid');
    assert((await page.textContent('#eName')).trim() && (await page.textContent('#eEmail')).trim(), 'error text missing');
    assert(!(await page.locator('#brief').isVisible()), 'brief shown anyway');
  });
  await check('Invalid email is rejected', async () => {
    await page.fill('#fName', 'Aino Audit');
    await page.fill('#fEmail', 'not-an-email');
    await submit.click();
    assert(!(await page.getAttribute('#fName', 'aria-invalid')), 'name still invalid');
    assert((await page.getAttribute('#fEmail', 'aria-invalid')) === 'true', 'bad email accepted');
  });
  await check('Completeness meter rises as fields are filled', async () => {
    const pct = async () => parseInt((await page.textContent('#livePct')).replace(/\D+/g, ''), 10) || 0;
    const a = await pct();
    await page.selectOption('#fProj', 'enclosure');
    await page.fill('#fQty', '25');
    await page.fill('#fDim', '120 x 80 x 40');
    await page.selectOption('#fUse', 'func');
    await page.fill('#fDate', '2027-03-15');
    const mats = await page.$$eval('#fMat option', o => o.map(x => x.value).filter(Boolean));
    if (mats.length) await page.selectOption('#fMat', mats[0]);
    await page.fill('#fNotes', 'Snap-fit lid, matte black.');
    const b = await pct();
    assert(b > a, `meter ${a}% -> ${b}%`);
    return `${a}% -> ${b}%`;
  });
  let brief = {};
  await check('Valid submit compiles a brief with a reference', async () => {
    await page.fill('#fEmail', 'aino.audit@example.com');
    await submit.click();
    await page.locator('#brief.on').waitFor({ state: 'visible', timeout: 5000 });
    brief.ref = ((await page.textContent('#brief .ref')) || '').match(/P3D-\d{4}-\d{4}/)?.[0];
    assert(brief.ref, 'no P3D-YYMM-NNNN reference');
    return brief.ref;
  });
  await check('Brief lists the details entered', async () => {
    const txt = await page.textContent('#brief');
    for (const s of ['Aino Audit', 'aino.audit@example.com', '25', '120 x 80 x 40', 'Snap-fit lid']) assert(txt.includes(s), `missing "${s}"`);
  });
  await page.screenshot({ path: path.join(SHOTS, `${vp.name}-brief.png`) });
  let mail;
  await check('Email draft is a well-formed mailto link', async () => {
    mail = parseMailto(await page.getAttribute('#bMail', 'href'));
    assert(mail.to.length > 0, 'no recipients');
    const bad = mail.to.filter(a => !EMAIL_RE.test(a));
    assert(!bad.length, `bad address: ${bad.join(', ')}`);
    return `${mail.to.length} recipient(s)`;
  });
  await check('Email draft goes to the preview address', async () => {
    assert(mail, 'no mailto');
    const want = [...EXPECTED_MAILTO].sort().join(','), got = [...mail.to].sort().join(',');
    assert(want === got, `recipients ${got} do not match ${want}`);
    return got;
  });
  await check('Email subject carries the brief reference', async () => {
    assert(mail && mail.subject.includes(brief.ref), `subject "${mail && mail.subject}"`);
    if (EXPECTED_SUBJECT_PREFIX) assert(mail.subject.startsWith(EXPECTED_SUBJECT_PREFIX), `subject "${mail.subject}" lacks prefix "${EXPECTED_SUBJECT_PREFIX}"`);
    return mail.subject;
  });
  await check('Email body holds the brief and stays under mailto limits', async () => {
    for (const s of [brief.ref, 'Aino Audit', 'aino.audit@example.com']) assert(mail.body.includes(s), `body missing "${s}"`);
    const href = await page.getAttribute('#bMail', 'href');
    assert(href.length < 8000, `href is ${href.length} chars`);
  });
  await check('Download saves the brief as a text file', async () => {
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), page.locator('#bDl').click()]);
    assert(dl.suggestedFilename() === `precision3d-brief-${brief.ref}.txt`, dl.suggestedFilename());
    const p = path.join(OUT, dl.suggestedFilename()); await dl.saveAs(p);
    const txt = fs.readFileSync(p, 'utf8'); fs.unlinkSync(p);
    assert(txt.includes(brief.ref) && txt.includes('Aino Audit'), 'file content incomplete');
  });
  await check('Brief and email draft switch to Finnish', async () => {
    const enSubject = mail.subject;
    await setLang(page, 'fi');
    await page.waitForTimeout(200);
    const fiMail = parseMailto(await page.getAttribute('#bMail', 'href'));
    assert(fiMail.subject.includes(brief.ref), 'FI subject lost the reference');
    assert(fiMail.subject !== enSubject, 'subject still English');
    assert([...fiMail.to].sort().join() === [...mail.to].sort().join(), 'recipients changed with language');
    await setLang(page, 'en');
  });
  await check('"New brief" resets the form', async () => {
    await page.locator('#newBrief').click();
    assert(await page.locator('#qForm').isVisible(), 'form not shown');
    assert(!(await page.locator('#brief').isVisible()), 'brief still shown');
    assert((await page.inputValue('#fName')) === '' && (await page.inputValue('#fEmail')) === '', 'fields not cleared');
  });
  await ctx.close();

  /* ---- 6. Errors and network for this viewport ---- */
  group = `${vp.name} · health`;
  await check('No JavaScript errors', async () => { const u = [...new Set(errors)]; assert(!u.length, `${u.length}: ${u.slice(0, 3).join(' | ')}`); });
}

async function submitBrief(page, { name, email }) {
  await page.locator('#qForm').scrollIntoViewIfNeeded();
  await page.fill('#fName', name);
  await page.fill('#fEmail', email);
  await page.locator('#qForm button[type=submit]').click();
  await page.locator('#brief.on').waitFor({ state: 'visible', timeout: 5000 });
}


async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const file = path.join(ROOT, PAGE);

  group = 'file';
  const html = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  await check(`${PAGE} exists`, () => assert(html.length > 0, 'missing or empty'));
  await check(`${PAGE} is under ${MAX_PAGE_BYTES / 1048576} MB`, () => {
    const n = Buffer.byteLength(html); assert(n <= MAX_PAGE_BYTES, `${(n / 1048576).toFixed(2)} MB`);
    return `${(n / 1048576).toFixed(2)} MB`;
  });
  await check('No external URLs in src, href, srcset or CSS url()', () => {
    const re = /(?:\b(?:src|href|srcset|action|poster)\s*=\s*["']?|url\(\s*["']?|@import\s+["'])\s*((?:https?:)?\/\/[^"'\s)>]+)/gi;
    const hits = [...html.matchAll(re)].map(m => m[1]);
    assert(!hits.length, hits.slice(0, 3).join(' | '));
  });
  await check('No network APIs aimed at outside hosts', () => {
    const re = /\b(?:fetch|sendBeacon|EventSource|WebSocket|importScripts)\s*\(\s*["'`]((?:https?|wss?):)?\/\//g;
    const hits = [...html.matchAll(re)].map(m => m[0]);
    assert(!hits.length, hits.slice(0, 3).join(' | '));
  });

  const server = await serve();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const launch = { headless: true };
  if (process.env.AUDIT_CHROMIUM) launch.executablePath = process.env.AUDIT_CHROMIUM;
  const browser = await chromium.launch(launch);
  const net = { external: [], seen: new Set() };
  try {
    for (const vp of VIEWPORTS) await auditViewport(browser, origin, vp, net);
  } finally {
    await browser.close();
    server.close();
  }
  group = 'network';
  await check('No requests beyond the page itself', () => {
    const all = [...new Set([...net.external, ...net.seen])];
    assert(!all.length, `${all.length} blocked: ${all.slice(0, 3).join(' | ')}`);
  });

  report();
}

function report() {
  const passed = results.filter(r => r.ok).length;
  const failed = results.length - passed;
  const summary = `${passed}/${results.length} checks passed`;
  console.log(`\n${summary}${failed ? `, ${failed} failed` : ''}`);
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ passed, failed, total: results.length, results }, null, 2));
  const esc = s => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const md = [`## Concept page audit: ${failed ? '❌' : '✅'} ${summary}`, '',
    `Viewports: ${VIEWPORTS.map(v => `${v.name} (${v.viewport.width}×${v.viewport.height})`).join(', ')}. Screenshots are in the \`audit-output\` artifact.`, '',
    '| | Area | Check | Detail |', '|---|---|---|---|',
    ...results.map(r => `| ${r.ok ? '✅' : '❌'} | ${esc(r.group)} | ${esc(r.name)} | ${esc(r.detail)} |`), ''].join('\n');
  fs.writeFileSync(path.join(OUT, 'report.md'), md);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  process.exitCode = failed ? 1 : 0;
}

main().catch(e => { console.error(e); try { report(); } catch (_) {} process.exitCode = 1; });

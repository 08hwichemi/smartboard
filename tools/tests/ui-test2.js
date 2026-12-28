// 가짜 Supabase 서버(Node 메모리) 하나에 PC/휴대폰 브라우저 두 개를 붙여서
// index.html의 실제 동기화 코드를 시나리오별로 돌려 본다.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

// ---------- 가짜 서버 ----------
const T1 = '11111111-1111-1111-1111-111111111111';
const T2 = '22222222-2222-2222-2222-222222222222';
const teachers = {
  [T1]: { id: T1, name: '김교사', is_admin: false, must_change_password: false, role: '교사', homeroom_grade: null, homeroom_class: null },
  [T2]: { id: T2, name: '박교사', is_admin: false, must_change_password: false, role: '교사', homeroom_grade: null, homeroom_class: null },
};
const items = new Map(); // teacher|key -> {teacher_id,key,value,updated_at}
const history = [];
let lastTs = Date.now();
function nowIso() { lastTs = Math.max(Date.now(), lastTs + 1); return new Date(lastTs).toISOString(); }
const pages = []; // {page, name, offline, realtimeDown}

function seed(teacherId, obj) {
  for (const [k, v] of Object.entries(obj)) items.set(teacherId + '|' + k, { teacher_id: teacherId, key: k, value: v, updated_at: nowIso() });
}
function serverVal(teacherId, key) { const r = items.get(teacherId + '|' + key); return r ? r.value : undefined; }

async function fireRealtime(teacherId) {
  for (const p of pages) {
    if (p.realtimeDown || p.page.isClosed()) continue;
    try { await p.page.evaluate((tid) => window.__fireRealtime && window.__fireRealtime('user_data_items', tid), teacherId); } catch (e) {}
  }
}

async function handleDb(pageInfo, req) {
  if (pageInfo.offline && req.table === 'user_data_items') return { data: null, error: { message: 'Failed to fetch (offline)' } };
  const { table, op, filters, orders, range, rows, single, maybe } = req;
  if (table === 'teachers') {
    const f = filters.find(x => x.col === 'id');
    const list = f ? [teachers[f.val]].filter(Boolean) : Object.values(teachers);
    return { data: single || maybe ? (list[0] || null) : list, error: null };
  }
  if (table === 'user_data_items') {
    if (op === 'upsert') {
      const touched = new Set();
      for (const r of rows) {
        if (r.teacher_id !== pageInfo.uid) return { data: null, error: { message: 'RLS violation' } };
        const k = r.teacher_id + '|' + r.key;
        const old = items.get(k);
        if (old && old.value !== r.value) history.push({ teacher_id: r.teacher_id, key: r.key, old_value: old.value });
        items.set(k, { teacher_id: r.teacher_id, key: r.key, value: r.value, updated_at: nowIso() });
        touched.add(r.teacher_id);
      }
      setTimeout(() => { for (const t of touched) fireRealtime(t); }, 50);
      return { data: null, error: null };
    }
    let list = [...items.values()];
    for (const f of filters) {
      if (f.op === 'eq') list = list.filter(r => String(r[f.col]) === String(f.val));
      if (f.op === 'gt') list = list.filter(r => r[f.col] > f.val);
    }
    if (pageInfo.uid) list = list.filter(r => r.teacher_id === pageInfo.uid); // RLS
    list.sort((a, b) => (a.updated_at < b.updated_at ? -1 : a.updated_at > b.updated_at ? 1 : a.key < b.key ? -1 : 1));
    if (range) list = list.slice(range[0], range[1] + 1);
    return { data: list.map(r => ({ key: r.key, value: r.value, updated_at: r.updated_at })), error: null };
  }
  if (op === 'select') return { data: single || maybe ? null : [], error: null };
  return { data: null, error: null };
}

// ---------- 브라우저에 심는 가짜 supabase-js ----------
const mockLib = `
(function(){
  const uid = new URLSearchParams(location.search).get('uid');
  const channels = [];
  window.__fireRealtime = function(table, tid) {
    channels.forEach(function(ch){ ch.handlers.forEach(function(h){
      if (h.opts.table !== table) return;
      if (h.opts.filter && h.opts.filter !== 'teacher_id=eq.' + tid) return;
      h.cb({});
    }); });
  };
  function builder(table) {
    const q = { table: table, op: 'select', filters: [], orders: [], range: null, rows: null, single: false, maybe: false };
    const b = {
      select: function(){ return b; },
      eq: function(c,v){ q.filters.push({op:'eq',col:c,val:v}); return b; },
      gt: function(c,v){ q.filters.push({op:'gt',col:c,val:v}); return b; },
      gte: function(){ return b; }, lte: function(){ return b; }, in: function(){ return b; }, limit: function(){ return b; },
      order: function(c){ q.orders.push(c); return b; },
      range: function(a,z){ q.range=[a,z]; return b; },
      single: function(){ q.single=true; return b; },
      maybeSingle: function(){ q.maybe=true; return b; },
      upsert: function(rows){ q.op='upsert'; q.rows=Array.isArray(rows)?rows:[rows]; return b; },
      insert: function(rows){ q.op='insert'; q.rows=rows; return b; },
      update: function(){ q.op='update'; return b; },
      delete: function(){ q.op='delete'; return b; },
      then: function(res, rej){ return window.__db(q).then(res, rej); }
    };
    return b;
  }
  window.supabase = { createClient: function(){
    return {
      auth: {
        getSession: async function(){ return { data: { session: uid ? { user: { id: uid } } : null } }; },
        signOut: async function(){ return {}; },
        signInWithPassword: async function(){ return { error: { message: 'no' } }; },
      },
      from: builder,
      rpc: async function(){ return { data: null, error: null }; },
      functions: { invoke: async function(){ return { data: null, error: { message: 'mock' } }; } },
      channel: function(name){
        const ch = { name: name, handlers: [] };
        ch.on = function(type, opts, cb){ ch.handlers.push({opts: opts, cb: cb}); return ch; };
        ch.subscribe = function(cb){ channels.push(ch); if (cb) setTimeout(function(){ cb('SUBSCRIBED'); }, 10); return ch; };
        return ch;
      },
    };
  }};
})();
`;

async function openDevice(browser, name, uid, opts = {}) {
  const ctx = opts.context || await browser.newContext(opts.mobile ? { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true } : { viewport: { width: 1600, height: 1000 } });
  const page = await ctx.newPage();
  const info = { page, ctx, name, uid, offline: !!opts.startOffline, realtimeDown: false };
  pages.push(info);
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  info.errors = errors;
  await page.exposeFunction('__db', (q) => handleDb(info, q));
  if (opts.preload) {
    await page.addInitScript((obj) => {
      if (sessionStorage.getItem('__preloaded')) return;
      sessionStorage.setItem('__preloaded', '1');
      Object.entries(obj).forEach(([k, v]) => localStorage.setItem(k, v));
    }, opts.preload);
  }
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith('http://app.test/')) {
      if (url.includes('version.txt')) return route.fulfill({ body: 'x', contentType: 'text/plain' });
      if (url.split('?')[0] === 'http://app.test/' || url.includes('index.html')) return route.fulfill({ body: html, contentType: 'text/html; charset=utf-8' });
      return route.fulfill({ status: 404, body: '' });
    }
    if (url.includes('@supabase/supabase-js')) return route.fulfill({ body: mockLib, contentType: 'application/javascript' });
    return route.abort();
  });
  await page.goto('http://app.test/?uid=' + uid);
  await page.waitForFunction(() => window.currentTeacher && typeof syncAppStarted !== 'undefined' && syncAppStarted === true, null, { timeout: 15000 });
  return info;
}

const ls = (d, k) => d.page.evaluate((k) => localStorage.getItem(k), k);
const setLs = (d, k, v) => d.page.evaluate(([k, v]) => localStorage.setItem(k, v), [k, v]);
const rmLs = (d, k) => d.page.evaluate((k) => localStorage.removeItem(k), k);
const dirty = (d) => d.page.evaluate(() => getSyncDirtyKeys());
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function setVisibility(d, state) {
  await d.page.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

let failures = 0;
function check(label, cond, detail) {
  console.log((cond ? '  ✅ ' : '  ❌ ') + label + (cond ? '' : '  → ' + JSON.stringify(detail)));
  if (!cond) failures++;
}

(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' }).catch(() => chromium.launch());
  seed(T1, { 'cal-memo-2026-09-30': '서버 메모', 'work-txt1': '할일1', 'theme': 'dark', 'ms-data': JSON.stringify({ school: 'A', title: 't' }) });
  seed(T2, { 'cal-memo-2026-10-01': '박교사 메모' });

  const pc = await openDevice(browser, 'PC', T1);
  const vis = (id) => pc.page.evaluate((id) => { const e = document.getElementById(id); return e && e.style.display !== 'none'; }, id);
  const act = (id) => pc.page.evaluate((id) => document.getElementById(id).classList.contains('active'), id);
  await pc.page.click('#rail-persontt-btn'); await wait(800);
  check('시간표 열림', await vis('persontt-page') && await act('rail-persontt-btn'));
  await pc.page.click('#rail-monthly-btn'); await wait(600);
  check('월간일정표로 전환 시 시간표 닫히고 버튼 표시 해제', !(await vis('persontt-page')) && !(await act('rail-persontt-btn')) && await vis('monthly-page'));
  await pc.page.click('#rail-persontt-btn'); await wait(600);
  check('다시 시간표로', await vis('persontt-page') && !(await vis('monthly-page')) && !(await act('rail-monthly-btn')));
  await pc.page.click('#rail-seatchart-btn'); await wait(600);
  check('좌석배치표 전환 시 시간표 닫힘', !(await vis('persontt-page')) && !(await act('rail-persontt-btn')));
  await pc.page.click('#rail-leavepass-btn'); await wait(600);
  await pc.page.click('#rail-persontt-btn'); await wait(600);
  check('조퇴증→시간표 전환', await vis('persontt-page') && !(await vis('leavepass-page')));
  await pc.page.click('#rail-persontt-btn'); await wait(400);
  check('시간표 다시 누르면 홈', !(await vis('persontt-page')) && await pc.page.evaluate(() => document.getElementById('main-dashboard').style.display === 'grid'));
  await pc.page.click('#rail-persontt-btn'); await wait(500);
  await pc.page.evaluate(() => ptSwitchTab('student')); await wait(500);
  await pc.page.screenshot({ path: 'pt2.png' });
  await pc.page.evaluate(() => { window.currentTeacher.is_admin = true; document.getElementById('rail-settings-btn').style.display = 'flex'; });
  await pc.page.click('#rail-settings-btn'); await wait(800);
  check('시간표 보다가 설정 누르면 시간표 닫힘', !(await vis('persontt-page')) && await vis('settings-page') && !(await act('rail-persontt-btn')));
  await pc.page.click('#rail-persontt-btn'); await wait(600);
  check('설정 보다가 시간표 누르면 설정 닫힘', await vis('persontt-page') && !(await vis('settings-page')) && !(await act('rail-settings-btn')));
  // 캘린더 ↔ 1/2 캘린더를 번갈아 눌러도 탭·달 이동·⋯ 버튼이 같은 자리, 같은 크기(글씨 크기 − + 는 ⋯ 안으로 들어감, 12/28)
  await pc.page.click('#rail-home-btn'); await wait(500);
  const calBtns = (root) => pc.page.evaluate((root) => [...document.querySelectorAll(root + ' .widget-title button, ' + root + ' .widget-title span')].filter(e => e.offsetParent).map(e => { const b = e.getBoundingClientRect(); return [e.innerText.trim().slice(0, 4), Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)].join(','); }), root);
  await pc.page.evaluate(() => switchMainTab('cal')); await wait(300);
  const calPos = await calBtns('#left-bottom-cal');
  await pc.page.evaluate(() => switchMainTab('halfcal')); await wait(300);
  const halfPos = await calBtns('#search-tt-widget');
  // 색인 탭 디자인은 고른 탭만 5px 높게 보이므로(선택 표시), 탭 3개는 가로 위치·너비만 비교하고 나머지 단추는 위치·크기 전부 비교
  const samePos = (a, b) => a.length === b.length && a.every((v, i) => { const x = v.split(','), y = b[i].split(','); return i < 3 ? (x[0] === y[0] && x[1] === y[1] && x[3] === y[3]) : v === b[i]; });
  check('캘린더/1/2 캘린더 버튼 위치·크기 같음', calPos.length >= 7 && samePos(calPos, halfPos), { calPos, halfPos });
  // 글씨 크기(⋯ 안의 − +): 캘린더와 1/2 캘린더가 같은 값·같은 크기를 써서 어느 쪽에서 눌러도 둘 다 바뀜
  const fz = () => pc.page.evaluate(() => {
    const px = (sel) => { const e = document.createElement('div'); e.className = sel; document.body.appendChild(e); const v = parseFloat(getComputedStyle(e).fontSize); e.remove(); return v; };
    return [px('big-cal-memo'), px('half-cal-memo')];
  });
  const fz0 = await fz();
  check('캘린더·1/2 캘린더의 − + 는 컴퓨터 화면에서 ⋯ 안에만 있음', await pc.page.evaluate(() => [...document.querySelectorAll('#half-cal-nav .fz-b, #left-bottom-cal .fz-b')].every(b => !b.offsetParent)));
  check('캘린더와 1/2 캘린더 글씨 크기가 같음', fz0[0] === fz0[1], fz0);
  await pc.page.click('#half-cal-nav .dz-more'); await wait(150);
  check('⋯ 에 설명(글씨 크기 조절)이 붙어 있음', await pc.page.evaluate(() => [...document.querySelectorAll('#main-dashboard .dz-more')].every(b => (b.dataset.tip || '').includes('글씨 크기 조절'))));
  await pc.page.click('#dz-pop button[aria-label="글씨 크게"]'); await wait(100);
  await pc.page.keyboard.press('Escape');
  const fz1 = await fz();
  await pc.page.evaluate(() => switchMainTab('cal')); await wait(300);
  await pc.page.click('#left-bottom-cal .dz-more'); await wait(150);
  await pc.page.click('#dz-pop button[aria-label="글씨 크게"]'); await wait(100);
  await pc.page.keyboard.press('Escape');
  const fz2 = await fz();
  check('1/2 캘린더 ⋯ 글씨 크게 → 캘린더 글씨도 같이 커짐', fz1[0] === fz0[0] + 1 && fz1[1] === fz0[1] + 1, { fz0, fz1 });
  check('캘린더 ⋯ 글씨 크게 → 1/2 캘린더 글씨도 같이 커짐', fz2[0] === fz1[0] + 1 && fz2[1] === fz1[1] + 1, { fz1, fz2 });
  await pc.page.evaluate(() => { changeFontSize('cal', -1); changeFontSize('cal', -1); });
  await pc.page.evaluate(() => switchMainTab('tt')); await wait(200);

  const allErrors = pages.flatMap(p => (p.errors || []).map(e => p.name + ': ' + e));
  check('전체 페이지 오류 없음', allErrors.length === 0, allErrors);
  console.log(failures === 0 ? '\n모든 검사 통과' : '\n실패 ' + failures + '건');
  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

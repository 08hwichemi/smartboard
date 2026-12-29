// 🏫 학급 시간표 고르기(학교판): 선생님 시간표 칸의 반 번호를 거꾸로 모아 반 시간표를 만들고,
// 선생님을 고르는 곳(홈 시간표 탭·실무사 홈 7칸·시간표 없는 분의 내 시간표 칸·휴대폰)마다 「선생님 | 학급」 전환 단추를 둔다.
// 목록·◀▶는 켜진 쪽 안에서만 움직인다. 칸 = 과목 + 선생님 이름. 학급 구성에 있는 반만(선택과목 교실 108 등은 뺌). 나이스 바뀐 칸도 덮는다.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const html = fs.readFileSync(process.env.HTML_PATH || path.join(ROOT, 'index.html'), 'utf8');

// ---------- 가짜 서버 ----------
const T1 = '11111111-1111-1111-1111-111111111111';
const T2 = '22222222-2222-2222-2222-222222222222';
const teachers = {
  [T1]: { id: T1, name: '김교사', is_admin: false, must_change_password: false, role: '교사', homeroom_grade: null, homeroom_class: null },
  ['33333333-3333-3333-3333-333333333333']: { id: '33333333-3333-3333-3333-333333333333', name: '최실무', is_admin: false, must_change_password: false, role: '실무사', homeroom_grade: null, homeroom_class: null },
  ['55555555-5555-5555-5555-555555555555']: { id: '55555555-5555-5555-5555-555555555555', name: '수업계', is_admin: false, must_change_password: false, role: '실무사', homeroom_grade: null, homeroom_class: null, schedule_manager: true },
  ['66666666-6666-6666-6666-666666666666']: { id: '66666666-6666-6666-6666-666666666666', name: '수업계교사', is_admin: false, must_change_password: false, role: '교사', homeroom_grade: null, homeroom_class: null, schedule_manager: true },
  [T2]: { id: T2, name: '박교사', is_admin: false, must_change_password: false, role: '교사', homeroom_grade: null, homeroom_class: null },
};
const items = new Map(); // teacher|key -> {teacher_id,key,value,updated_at}
const history = [];
const cellChanges = []; // 나이스 바뀐 칸(schedule_cell_changes)
let lastTs = Date.now();
function nowIso() { lastTs = Math.max(Date.now(), lastTs + 1); return new Date(lastTs).toISOString(); }
const pages = []; // {page, name, offline, realtimeDown}

function seed(teacherId, obj) {
  for (const [k, v] of Object.entries(obj)) items.set(teacherId + '|' + k, { teacher_id: teacherId, key: k, value: v, updated_at: nowIso() });
}
async function fireCells() { for (const p of pages) { if (p.page.isClosed()) continue; try { await p.page.evaluate(() => window.__fireRealtime && window.__fireRealtime('schedule_cell_changes')); } catch (e) {} } }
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
  if (table === 'app_settings' && op === 'select' && filters.some(f => f.val === 'semester_ranges')) {
    // 오늘이 속한 학기: 한 달 전 ~ 두 달 뒤
    const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
    return { data: { value: { '1학기': { start: '2000-03-01', end: '2000-07-20' }, '2학기': { start: d(-30), end: d(60) } } }, error: null };
  }
  if (table === 'app_settings' && op === 'select' && filters.some(f => f.val === 'class_structure')) return { data: { value: { gradeCount: 3, classCounts: [2, 2, 1] } }, error: null };
  if (table === 'schedule_cell_changes') {
    if (op === 'insert') { const out = []; (Array.isArray(rows) ? rows : [rows]).forEach(x => { const row = Object.assign({ id: Math.max(0, ...cellChanges.map(c => c.id)) + 1, created_by: teachers[pageInfo.uid].name, created_at: nowIso() }, x); cellChanges.push(row); out.push({ id: row.id }); }); return { data: out, error: null }; }
    if (op === 'delete') { const f = filters.find(x => x.col === 'id'); const ids = f ? (f.op === 'in' ? f.val : [f.val]) : []; for (let i = cellChanges.length - 1; i >= 0; i--) if (ids.includes(cellChanges[i].id)) cellChanges.splice(i, 1); return { data: null, error: null }; }
    if (op === 'select') return { data: cellChanges.slice().sort((x, y) => x.id - y.id).map((c) => Object.assign({}, c)), error: null };
  }
  if (table === 'schedule_changes') { global.__oldTableUsed = true; return { data: [], error: null }; } // 예전 교환·보강 표는 더 안 씀
  if (table === 'timetable' && op === 'select' && global.__tt) return { data: global.__tt, error: null };
  if (table === 'timetable' && op === 'select') {
    const subj = ['국어','수학','영어','과학','사회','체육','음악','미술'];
    const rows = ['김교사','박교사','이교사','정교사','한교사','오교사','윤교사','장교사'].map((nm, t) => ({ teacher_name: nm, cells: Array.from({length:35}, (_, j) => (j + t) % 3 === 0 ? subj[(j + t) % 8] + '\n' + (200 + j) : '') }));
    // 10/7 담당 선생님이 검증한 실제 시간표(화·목만): 백경미 화1 독서 302·목1 독서 307 / 하영우 화2 물리 302 / 김용남 화1 심화영어 307·화4 302
    const real = (m) => { const c = Array(35).fill(''); for (const k in m) c[k] = m[k]; return c; };
    rows.push({ teacher_name: '백경미', cells: real({ 7: '독서\n302', 10: '독서\n306', 21: '독서\n307', 22: '독서\n303' }) });
    rows.push({ teacher_name: '하영우', cells: real({ 8: '물리학Ⅱ\n302', 9: '물리학Ⅱ\n303', 11: '물리학Ⅱ\n301', 22: '물리학Ⅱ\n301' }) });
    rows.push({ teacher_name: '김용남', cells: real({ 7: '심화영어Ⅰ\n307', 10: '심화영어Ⅰ\n302', 22: '심화영어Ⅰ\n307' }) });
    return { data: rows, error: null };
  }
  if (table === 'student_timetable_card' && op === 'select') {
    const mk = (cls, n) => ({ num: '2' + String(cls).padStart(2,'0') + String(n).padStart(2,'0'), name: '학생' + cls + '-' + n, motto: '', schedule: [{ day: '월', period: 1, subject: '국어', teacher: '김', room: '201' }] });
    const students = []; for (let c = 1; c <= 2; c++) for (let n = 1; n <= 5; n++) students.push(mk(c, n));
    return { data: [{ grade: 2, students, updated_at: new Date().toISOString() }], error: null };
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
      gte: function(){ return b; }, lte: function(){ return b; }, in: function(c,v){ q.filters.push({op:'in',col:c,val:v}); return b; }, limit: function(){ return b; },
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
    if (url.includes('/exceljs@')) { try { return route.fulfill({ body: fs.readFileSync(require.resolve('exceljs/dist/exceljs.min.js')), contentType: 'application/javascript' }); } catch (e) {} }
    // 9절: 나이스 학사일정(global.__neisSched)과 학교 홈페이지 행사일정 서버 함수(global.__homeEv, __homeDown이면 오류)
    if (url.includes('open.neis.go.kr/hub/SchoolSchedule')) {
      const q = new URL(url).searchParams, f = q.get('AA_FROM_YMD'), t = q.get('AA_TO_YMD');
      const row = (global.__neisSched || []).filter((r) => r.AA_YMD >= f && r.AA_YMD <= t);
      return route.fulfill({ body: JSON.stringify(row.length ? { SchoolSchedule: [{ head: [] }, { row }] } : { RESULT: { CODE: 'INFO-200' } }), contentType: 'application/json' });
    }
    if (url.includes('/functions/v1/school-events')) {
      global.__homeCalls = (global.__homeCalls || 0) + 1;
      if (global.__homeDown) return route.fulfill({ status: 500, body: '' });
      if (global.__homePartial) return route.fulfill({ body: JSON.stringify({ events: [], ok: [], failed: [{ ym: '202611', why: 'timeout' }] }), contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' } }); // 200인데 일부 달을 못 받음
      const q = new URL(url).searchParams, f = q.get('from'), t = q.get('to');
      const events = (global.__homeEv || []).filter((e) => { const m = e.s.replace(/-/g, '').slice(0, 6); return m >= f && m <= t; });
      return route.fulfill({ body: JSON.stringify({ events, ok: [], failed: [] }), contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    return route.abort();
  });
  await page.goto('http://app.test/?uid=' + uid + (opts.query || ''));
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


// ---------- 날짜(이번 주 월~금 — 홈·검색 시간표가 이번 주를 그린다) ----------
const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const mon = new Date(); mon.setHours(0, 0, 0, 0); mon.setDate(mon.getDate() + (mon.getDay() === 0 ? -6 : 1 - mon.getDay()));
const D = [0, 1, 2, 3, 4].map((i) => { const d = new Date(mon); d.setDate(d.getDate() + i); return ymd(d); }); // D[0]=월 … D[4]=금
const WD = ['일', '월', '화', '수', '목', '금', '토'];

// ---------- 가짜 시간표(요일 1=월, 교시) ----------
const tt = {};
function put(t, wd, p, subj, room) { (tt[t] = tt[t] || Array(35).fill('')); tt[t][(wd - 1) * 7 + p - 1] = subj + '\n' + room; }
put('김교사', 1, 1, '국어', '101'); put('김교사', 1, 2, '국어', '102'); put('김교사', 2, 1, '국어', '201');
put('박교사', 1, 1, '수학', '102'); put('박교사', 1, 2, '수학', '101'); put('박교사', 3, 3, '수학', '301');
put('이교사', 1, 3, '영어', '101'); put('이교사', 1, 4, '진로', '108'); put('이교사', 4, 1, '영어', ''); // 108 = 선택과목 교실, 반 번호 없는 칸
put('정교사', 1, 3, '체육', '101'); // 같은 반·같은 교시에 두 분
global.__tt = Object.keys(tt).map((n) => ({ teacher_name: n, cells: tt[n] }));
const STAFF = '33333333-3333-3333-3333-333333333333', NOTT = '66666666-6666-6666-6666-666666666666';

(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' }).catch(() => chromium.launch());
  const cell = (P, prefix, p, d) => P.evaluate(([prefix, p, d]) => { const s = document.getElementById(prefix + '-' + p + '-' + d + '-s'), r = document.getElementById(prefix + '-' + p + '-' + d + '-r'); return s.innerText.trim() + '|' + r.innerText.trim() + (s.parentElement.classList.contains('tt-changed') ? '|바뀜' : ''); }, [prefix, p, d]);
  // 전환 단추·목록의 지금 모습: 켜진 쪽 / 보이는지 / 목록(묶음:값들) / 고른 값
  const pick = (P, id, selId) => P.evaluate(([id, selId]) => { const seg = document.getElementById('ttk-' + id), sel = document.getElementById(selId);
    const groups = [].map.call(sel.querySelectorAll('optgroup'), (g) => g.label + ':' + [].map.call(g.children, (o) => o.value).join(','));
    return { on: [].filter.call(seg.querySelectorAll('.ttk-b'), (b) => b.classList.contains('on') && b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-k')).join(), vis: getComputedStyle(seg).display !== 'none' && seg.getBoundingClientRect().width > 0,
      list: groups.length ? groups.join(' ') : [].map.call(sel.options, (o) => o.value).filter(Boolean).join(','), lead: sel.options[0].text, value: sel.value }; }, [id, selId]);
  const kind = (P, id, k) => P.click('#ttk-' + id + ' .ttk-b[data-k="' + k + '"]');
  const CLASSES = '1학년:1-1,1-2 2학년:2-1 3학년:3-1', TEACHERS = '김교사,박교사,이교사,정교사';

  console.log('\n[1] 홈 시간표 탭: 「선생님 | 학급」 전환 단추');
  const pc = await openDevice(browser, 'PC', T1); const P = pc.page; await wait(2500);
  let st = await pick(P, 'search', 'search-select');
  check('처음: 선생님이 켜져 있고 목록에는 선생님만', st.vis && st.on === 't' && st.list === TEACHERS && st.lead === '선택' && st.value === '', st);
  await kind(P, 'search', 'c'); await wait(300);
  st = await pick(P, 'search', 'search-select');
  check('학급을 켜면 목록은 반만(학년별 묶음, 108 교실·수업 없는 2-2 빠짐) + 첫 반이 바로 보임', st.on === 'c' && st.list === CLASSES && st.value === '1-1', st);
  check('1-1: 월1 국어·김교사 / 월2 수학·박교사', await cell(P, 'search-tt', 1, 1) === '국어|김교사' && await cell(P, 'search-tt', 2, 1) === '수학|박교사', [await cell(P, 'search-tt', 1, 1), await cell(P, 'search-tt', 2, 1)]);
  check('같은 교시에 두 분이면 " / "로 같이', await cell(P, 'search-tt', 3, 1) === '영어 / 체육|이교사 / 정교사', await cell(P, 'search-tt', 3, 1));
  check('교실(108) 수업·반 번호 없는 수업은 반 시간표에 안 나옴', await cell(P, 'search-tt', 4, 1) === '|' && await cell(P, 'search-tt', 1, 4) === '|', [await cell(P, 'search-tt', 4, 1), await cell(P, 'search-tt', 1, 4)]);
  check('고른 학급을 기억(last-search)', await ls(pc, 'last-search') === '1-1');
  await P.evaluate(() => moveTeacher(-1)); await wait(200);
  check('◀: 학급 안에서만 돈다(1-1 앞은 3-1)', await P.evaluate(() => document.getElementById('search-select').value) === '3-1');
  await P.evaluate(() => moveTeacher(1)); await P.evaluate(() => moveTeacher(1)); await wait(200);
  check('▶▶: 1-1 → 1-2', await P.evaluate(() => document.getElementById('search-select').value) === '1-2');
  await kind(P, 'search', 't'); await wait(300);
  st = await pick(P, 'search', 'search-select');
  check('선생님으로 돌아오면(고른 선생님 없음) 빈 칸 + 안내, 학급 칸 글은 지워짐', st.on === 't' && st.list === TEACHERS && st.value === '' && await cell(P, 'search-tt', 1, 1) === '|' && await P.evaluate(() => document.getElementById('search-tt-widget').classList.contains('dz-empty')), [st, await cell(P, 'search-tt', 1, 1)]);
  await P.selectOption('#search-select', '정교사'); await wait(200);
  check('선생님 시간표는 예전대로(과목 + 반 번호)', await cell(P, 'search-tt', 3, 1) === '체육|101', await cell(P, 'search-tt', 3, 1));
  await P.evaluate(() => moveTeacher(1)); await wait(200);
  check('▶: 선생님 안에서만 돈다(마지막 다음은 첫 선생님)', await P.evaluate(() => document.getElementById('search-select').value) === '김교사');
  await kind(P, 'search', 'c'); await wait(300);
  check('다시 학급: 아까 보던 반(1-2)', (await pick(P, 'search', 'search-select')).value === '1-2' && await cell(P, 'search-tt', 1, 1) === '수학|박교사');
  await kind(P, 'search', 't'); await wait(300);
  check('다시 선생님: 아까 보던 선생님(김교사)', (await pick(P, 'search', 'search-select')).value === '김교사' && await cell(P, 'search-tt', 1, 1) === '국어|101');
  check('글자로 찾는 목록도 켜진 쪽만', await P.evaluate(async () => { document.querySelector('#search-teacher-picker .tc-input').focus(); await new Promise((r) => setTimeout(r, 200)); const t = document.getElementById('tc-pop').innerText; document.activeElement.blur(); return /정교사/.test(t) && !/1-1/.test(t); }));
  check('1600 화면(좁은 칸)에서는 아이콘만, 넓으면 켜진 쪽 글자', await P.evaluate(() => document.getElementById('ttk-search').classList.contains('compact')) && await (async () => { await P.setViewportSize({ width: 1920, height: 1080 }); await wait(400); const r = await P.evaluate(() => { const seg = document.getElementById('ttk-search'), t = document.querySelector('#search-tt-widget .widget-title'); return !seg.classList.contains('compact') && getComputedStyle(seg.querySelector('.on span')).display !== 'none' && getComputedStyle(seg.querySelector('.ttk-b:not(.on) span')).display === 'none' && t.scrollWidth <= t.clientWidth; }); await P.setViewportSize({ width: 1600, height: 1000 }); await wait(300); return r; })());
  check('내 시간표가 있는 분의 PC "내 시간표" 칸에는 전환 단추 없음', await P.evaluate(() => getComputedStyle(document.getElementById('ttk-my')).display === 'none'));
  await kind(P, 'search', 'c'); await P.selectOption('#search-select', '2-1'); await wait(200);
  await P.reload(); await wait(3000);
  st = await pick(P, 'search', 'search-select');
  check('다시 열어도 그 학급 + 학급이 켜져 있음', st.on === 'c' && st.value === '2-1' && st.list === CLASSES && await cell(P, 'search-tt', 1, 2) === '국어|김교사', st);

  console.log('\n[2] 이번 주 바뀐 칸(나이스)도 반 시간표에 덮임');
  cellChanges.push({ id: 1, change_date: D[0], period: 1, room: '101', teacher_from: '김교사', teacher_to: '박교사', subject: '수학', source: 'neis' });
  await fireCells(); await wait(2500);
  await P.selectOption('#search-select', '1-1'); await wait(300);
  check('1-1 월1: 수학·박교사 + 빨간 테두리, 다른 칸은 그대로', await cell(P, 'search-tt', 1, 1) === '수학|박교사|바뀜' && await cell(P, 'search-tt', 2, 1) === '수학|박교사', [await cell(P, 'search-tt', 1, 1), await cell(P, 'search-tt', 2, 1)]);
  if (process.env.CT_SHOT) await P.screenshot({ path: process.env.CT_SHOT });
  await P.selectOption('#search-select', '1-2'); await wait(300);
  check('1-2로 바꾸면 테두리 없음(월1 수학·박교사, 월2 국어·김교사)', await cell(P, 'search-tt', 1, 1) === '수학|박교사' && await cell(P, 'search-tt', 2, 1) === '국어|김교사', [await cell(P, 'search-tt', 1, 1), await cell(P, 'search-tt', 2, 1)]);
  await kind(P, 'search', 't'); await P.selectOption('#search-select', '김교사'); await wait(300);
  check('선생님 시간표는 예전대로(월1 빠진 칸 표시)', (await cell(P, 'search-tt', 1, 1)).endsWith('|바뀜') && await cell(P, 'search-tt', 2, 1) === '국어|102', [await cell(P, 'search-tt', 1, 1), await cell(P, 'search-tt', 2, 1)]);
  cellChanges.length = 0; await fireCells(); await wait(2000);

  console.log('\n[3] 담임: 처음 학급을 켜면 자기 반부터');
  teachers[T2].homeroom_grade = 1; teachers[T2].homeroom_class = 2;
  const hm = await openDevice(browser, '담임PC', T2); await wait(2500);
  await kind(hm.page, 'search', 'c'); await wait(300);
  check('1학년 2반 담임 → 1-2', (await pick(hm.page, 'search', 'search-select')).value === '1-2');

  console.log('\n[4] 실무사 홈 7칸: 칸마다 따로');
  const sf = await openDevice(browser, '실무사', STAFF); const S = sf.page; await wait(2500);
  st = await pick(S, 'staff1', 'staff-tt-select-1');
  check('칸마다 전환 단추(아이콘) + 선생님 목록', st.vis && st.on === 't' && st.list === TEACHERS && await S.evaluate(() => document.querySelectorAll('#staff-grid .ttk.compact').length === 7), st);
  await kind(S, 'staff1', 'c'); await wait(300);
  st = await pick(S, 'staff1', 'staff-tt-select-1');
  check('1번 칸만 학급: 제목 "1학년 1반" + 시간표, 2번 칸은 선생님 그대로', st.on === 'c' && st.value === '1-1' && st.list === CLASSES && await S.evaluate(() => document.getElementById('staff-tt-name-1').innerText) === '1학년 1반' && await cell(S, 'staff1-tt', 1, 1) === '국어|김교사' && await ls(sf, 'staff-tt-sel-1') === '1-1' && (await pick(S, 'staff2', 'staff-tt-select-2')).on === 't', st);
  await S.evaluate(() => moveStaffTeacher(1, -1)); await wait(200);
  check('◀: 학급 안에서만(1-1 앞은 3-1)', await ls(sf, 'staff-tt-sel-1') === '3-1' && await cell(S, 'staff1-tt', 3, 3) === '수학|박교사');
  await kind(S, 'staff1', 't'); await wait(300);
  check('선생님으로: 고른 선생님이 없었으니 미설정', (await pick(S, 'staff1', 'staff-tt-select-1')).value === '' && await S.evaluate(() => document.getElementById('staff-tt-name-1').innerText) === '미설정' && !(await ls(sf, 'staff-tt-sel-1')));
  await S.selectOption('#staff-tt-select-1', '정교사'); await wait(200);
  await kind(S, 'staff1', 'c'); await wait(200); await kind(S, 'staff1', 't'); await wait(300);
  check('학급 갔다 와도 아까 선생님(정교사)', await ls(sf, 'staff-tt-sel-1') === '정교사' && await S.evaluate(() => document.getElementById('staff-tt-name-1').innerText) === '정교사');
  await kind(S, 'staff1', 'c'); await wait(300); await S.reload(); await wait(3000);
  st = await pick(S, 'staff1', 'staff-tt-select-1');
  check('다시 열어도 1번 칸은 학급(3-1)', st.on === 'c' && st.value === '3-1' && await S.evaluate(() => document.getElementById('staff-tt-name-1').innerText) === '3학년 1반', st);

  console.log('\n[5] 시간표가 없는 분의 "내 시간표" 칸');
  const nt = await openDevice(browser, '시간표없음', NOTT); const N = nt.page; await wait(2500);
  st = await pick(N, 'my', 'm-tt-teacher-select');
  check('골라 보는 칸에 전환 단추 + 선생님 목록', st.vis && st.on === 't' && st.list === TEACHERS && st.lead === '-- 선택 --' && await N.evaluate(() => document.getElementById('my-tt-widget').classList.contains('my-tt-browse')), st);
  await kind(N, 'my', 'c'); await wait(300); await N.selectOption('#m-tt-teacher-select', '2-1'); await wait(400);
  check('2-1: 계정에 기억 + 제목 "2학년 1반" + 화1 국어·김교사, 칸은 보기 전용', await ls(nt, 'my-tt-view') === '2-1' && await N.evaluate(() => document.getElementById('my-tt-name').innerText) === '2학년 1반' && await cell(N, 'my-tt', 1, 2) === '국어|김교사' && await N.evaluate(() => document.getElementById('my-tt-1-2-s').getAttribute('contenteditable') === 'false'), await cell(N, 'my-tt', 1, 2));
  await N.evaluate(() => mMoveTimetableTeacher(1)); await wait(300);
  check('▶: 학급 안에서만(2-1 → 3-1)', await ls(nt, 'my-tt-view') === '3-1');
  await N.reload(); await wait(3000);
  st = await pick(N, 'my', 'm-tt-teacher-select');
  check('다시 열어도 그대로 + 학급이 켜져 있음', st.on === 'c' && st.value === '3-1' && st.list === CLASSES && await cell(N, 'my-tt', 3, 3) === '수학|박교사', st);

  console.log('\n[6] 휴대폰(내 시간표가 있는 분)');
  const ph = await openDevice(browser, 'PHONE', T1, { mobile: true }); const M = ph.page; await wait(2500);
  st = await pick(M, 'my', 'm-tt-teacher-select');
  check('전환 단추가 보이고 한 줄에 들어감', st.vis && st.on === 't' && st.lead === '내 시간표' && await M.evaluate(() => { const t = document.querySelector('#my-tt-widget .widget-title'); return t.scrollWidth <= t.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth; }), [st, await M.evaluate(() => { const t = document.querySelector('#my-tt-widget .widget-title'); return [t.scrollWidth, t.clientWidth, document.documentElement.scrollWidth, innerWidth]; })]);
  await kind(M, 'my', 'c'); await wait(300);
  check('학급을 켜면 첫 반 시간표', await M.evaluate(() => document.getElementById('my-tt-name').innerText) === '1학년 1반' && await cell(M, 'my-tt', 2, 1) === '수학|박교사', await cell(M, 'my-tt', 2, 1));
  await kind(M, 'my', 't'); await wait(300);
  st = await pick(M, 'my', 'm-tt-teacher-select');
  check('선생님으로 돌아오면 내 시간표 그대로(저장된 내 칸이 학급 것으로 안 바뀜)', st.value === '' && st.lead === '내 시간표' && await cell(M, 'my-tt', 2, 1) === '국어|102' && await ls(ph, 'my-tt-2-1-s') !== '수학', [st, await cell(M, 'my-tt', 2, 1), await ls(ph, 'my-tt-2-1-s')]);
  if (process.env.CT_SHOT) await M.screenshot({ path: process.env.CT_SHOT.replace('.png', '-phone.png') });

  console.log('\n[7] 좁은 화면: 전환 단추가 단계적으로 줄어 제목 줄이 넘치지 않음');
  const nw = await openDevice(browser, 'PC좁음', T2, { context: await browser.newContext({ viewport: { width: 1280, height: 720 } }) }); const W = nw.page; await wait(2500);
  const segState = () => W.evaluate(() => { const seg = document.getElementById('ttk-search'), t = document.querySelector('#search-tt-widget .widget-title'); return { cls: seg.className, over: t.scrollWidth - t.clientWidth, shown: [].filter.call(seg.querySelectorAll('.ttk-b'), (b) => b.getBoundingClientRect().width > 0).map((b) => b.getAttribute('data-k') + ':' + b.title).join(' / '), wrap: document.querySelector('#search-teacher-picker .tc-wrap').offsetWidth }; });
  await W.evaluate(() => { changeTheme('default'); changeDesign('tab'); }); await wait(500);
  st = await segState();
  check('1280·색인 탭: 켜진 쪽 하나만(설명에 "누르면 학급 시간표로"), 넘침 없음', st.cls === 'ttk compact one' && st.over <= 0 && st.shown === 't:지금 선생님 시간표 · 누르면 학급 시간표로', st);
  await W.click('#ttk-search .ttk-b.on'); await wait(400);
  st = await segState();
  check('그 단추를 누르면 학급으로 넘어감(담임 반 1-2) → 단추는 학급 하나', (await pick(W, 'search', 'search-select')).value === '1-2' && st.shown === 'c:지금 학급 시간표 · 누르면 선생님 시간표로' && st.over <= 0, st);
  await W.click('#ttk-search .ttk-b.on'); await wait(400);
  check('한 번 더 누르면 선생님으로', (await pick(W, 'search', 'search-select')).on === 't');
  await W.evaluate(() => changeDesign('tint')); await wait(500);
  st = await segState();
  check('1280·색면: 줄에 자리가 없어 전환 단추를 숨김(예전 줄 그대로, 이름 칸 폭 유지)', st.cls === 'ttk compact one hide' && st.shown === '' && st.over <= 0 && st.wrap >= 57, st);
  await W.click('#search-teacher-picker .dz-more'); await wait(300);
  check('⋯ 메뉴에 "학급 시간표 보기"', await W.evaluate(() => [].map.call(document.querySelectorAll('#dz-pop .dz-pop-wide'), (b) => b.innerText.trim()).join()) === '학급 시간표 보기');
  await W.click('#dz-pop .dz-pop-wide'); await wait(400);
  check('누르면 학급 시간표 + 메뉴 닫힘', (await pick(W, 'search', 'search-select')).value === '1-2' && await W.evaluate(() => !document.getElementById('dz-pop')) && await cell(W, 'search-tt', 1, 1) === '수학|박교사');
  await W.click('#search-teacher-picker .dz-more'); await wait(300);
  check('다시 열면 "선생님 시간표 보기"', await W.evaluate(() => document.querySelector('#dz-pop .dz-pop-wide').innerText.trim()) === '선생님 시간표 보기');
  await W.keyboard.press('Escape');
  const overs = [];
  for (const [w, h] of [[1280, 720], [1366, 768], [1600, 900], [1920, 1080]]) { await W.setViewportSize({ width: w, height: h }); for (const dz of ['tab', 'band', 'tint', 'frame', 'legend', 'float']) { await W.evaluate((dz) => changeDesign(dz), dz); await wait(350); const x = await segState(); if (x.over > 0 || x.wrap < 57) overs.push(w + ' ' + dz + ' ' + JSON.stringify(x)); } }
  check('화면 4가지 × 디자인 6가지: 제목 줄이 넘치지 않고 이름 칸이 57px 이상', overs.length === 0, overs.slice(0, 4));
  await W.setViewportSize({ width: 1600, height: 900 }); await W.evaluate(() => changeDesign('tab')); await wait(400);
  check('⋯ 메뉴: 전환 단추가 보일 때는 바꾸는 줄을 넣지 않음(겹치지 않게)', await W.evaluate(async () => { document.querySelector('#search-teacher-picker .dz-more').click(); await new Promise((r) => setTimeout(r, 200)); const n = document.querySelectorAll('#dz-pop .dz-pop-wide').length; dzMoreClose(); return n; }) === 0);

  const errs = pages.flatMap(p => p.errors);
  check('페이지 오류 없음', errs.length === 0, errs.slice(0, 3));
  console.log(failures ? '\n실패 ' + failures + '건' : '\n모든 검사 통과');
  await browser.close();
  process.exit(failures ? 1 : 0);
})();

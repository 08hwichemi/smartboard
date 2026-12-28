// 🎨 테마 안내 창: 계정마다 한 번만 뜨는지, 창 안에 테마 단추·메뉴(색 12 + 랜덤, 디자인 6 + 랜덤)가 그대로 보이는지,
// 본 기록이 계정 자료로 올라가 다른 기기에서 다시 안 뜨는지, 휴대폰·자동 검사 브라우저에서는 안 뜨는지.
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
  seed(T1, { 'work-txt1': '할일1' });
  seed(T2, { 'work-txt1': '박교사 할일' });
  const forced = async (o) => { const ctx = await browser.newContext(o && o.mobile ? { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true } : { viewport: { width: 1600, height: 1000 } }); await ctx.addInitScript(() => { window.__themeGuideTest = true; }); return ctx; };
  const shown = (P) => P.evaluate(() => getComputedStyle(document.getElementById('theme-guide-overlay')).display !== 'none');

  console.log('\n[1] PC에서 처음 열면 한 번 뜬다');
  const pc = await openDevice(browser, 'PC', T1, { context: await forced() });
  const P = pc.page;
  await wait(2200);
  check('안내 창이 뜸', await shown(P));
  const st = await P.evaluate(() => { const s = document.getElementById('theme-guide-shot'), box = document.querySelector('#theme-guide-overlay .modal-box').getBoundingClientRect(), m = s.querySelector('.dz-tg-menu').getBoundingClientRect();
    return { title: document.getElementById('theme-guide-title').innerText.trim(), colors: s.querySelectorAll('[data-tp-theme]').length, designs: s.querySelectorAll('[data-tp-design]').length, btn: s.firstElementChild.tagName + ':' + s.firstElementChild.innerText.trim(),
      ids: s.querySelectorAll('[id], [onclick]').length, active: s.querySelectorAll('[data-tp-theme].theme-active').length + '/' + s.querySelectorAll('[data-tp-design].theme-active').length, pe: getComputedStyle(s).pointerEvents, inert: s.inert, fit: m.left >= box.left && m.right <= box.right && box.bottom <= innerHeight && box.top >= 0, focus: document.activeElement && document.activeElement.id }; });
  check('제목 + 창 안에 테마 단추와 메뉴(색 13칸·디자인 7칸)가 그대로 보임', st.title === '색과 디자인을 바꿀 수 있어요' && st.colors === 13 && st.designs === 7 && st.btn === 'BUTTON:테마', st);
  check('본뜬 그림은 눌리지 않고(id·onclick 없음) 지금 고른 색·디자인에 표시가 하나씩 있음, 창이 화면 안에 들어옴, 확인 단추에 초점', st.ids === 0 && st.active === '1/1' && st.pe === 'none' && st.inert === true && st.fit && st.focus === 'theme-guide-ok', st);
  check('뜨는 순간 본 기록이 남음', await ls(pc, 'theme-guide-seen') === '1');
  if (process.env.TG_SHOT) await P.screenshot({ path: process.env.TG_SHOT });
  await P.click('#theme-guide-ok'); await wait(1500);
  check('확인을 누르면 닫히고 테마 메뉴는 그대로 닫혀 있음', !(await shown(P)) && await P.evaluate(() => document.getElementById('theme-menu-dropdown').style.display !== 'block'));
  check('본 기록이 계정 자료로 올라감', serverVal(T1, 'theme-guide-seen') === '1', serverVal(T1, 'theme-guide-seen'));
  await P.reload(); await wait(3000);
  check('다시 열어도 안 뜸', !(await shown(P)));

  console.log('\n[2] 같은 계정의 다른 컴퓨터에서는 안 뜬다');
  const pc2 = await openDevice(browser, 'PC2', T1, { context: await forced() });
  await wait(2600);
  check('다른 기기: 안 뜸', !(await shown(pc2.page)) && await ls(pc2, 'theme-guide-seen') === '1');

  console.log('\n[3] 다른 계정: 휴대폰에서는 안 뜨고 기록도 안 남음 → PC에서 뜸, "테마 열어 보기"');
  const ph = await openDevice(browser, 'PHONE', T2, { context: await forced({ mobile: true }), mobile: true });
  await wait(2600);
  check('휴대폰: 안 뜸 + 본 기록 없음', !(await shown(ph.page)) && !(await ls(ph, 'theme-guide-seen')) && serverVal(T2, 'theme-guide-seen') === undefined);
  const pc3 = await openDevice(browser, 'PC3', T2, { context: await forced() });
  const Q = pc3.page; await wait(2600);
  check('그 계정이 PC에서 열면 뜸', await shown(Q));
  await Q.click('#theme-guide-open'); await wait(300);
  check('"테마 열어 보기": 안내가 닫히고 진짜 테마 메뉴가 열림', !(await shown(Q)) && await Q.evaluate(() => document.getElementById('theme-menu-dropdown').style.display === 'block' && document.getElementById('theme-guide-shot').innerHTML === ''));
  await Q.click('#theme-btn-mint'); await wait(300);
  check('열린 메뉴에서 색을 바로 고를 수 있음', await Q.evaluate(() => document.documentElement.getAttribute('data-theme') === 'mint'));

  console.log('\n[4] Esc로 닫기 · 자동 검사 브라우저(표시 없음)에서는 안 뜸');
  await Q.evaluate(() => { localStorage.removeItem('theme-guide-seen'); themeGuideMaybe(); }); await wait(200);
  check('테마 메뉴가 열려 있어도 다시 띄울 수 있고', await shown(Q));
  await Q.keyboard.press('Escape'); await wait(200);
  check('Esc로 닫힘', !(await shown(Q)));
  await Q.evaluate(() => { localStorage.removeItem('theme-guide-seen'); customAlert('다른 창'); themeGuideMaybe(); }); await wait(200);
  check('다른 창(알림)이 떠 있으면 안 띄우고 기록도 안 남김', !(await shown(Q)) && !(await ls(pc3, 'theme-guide-seen')));
  seed(T2, { 'x': '1' });
  const t3 = '22222222-2222-2222-2222-222222222222';
  const plain = await openDevice(browser, 'PLAIN', t3); // __themeGuideTest 없음
  await plain.page.evaluate(() => localStorage.removeItem('theme-guide-seen')); await plain.page.reload(); await wait(3000);
  check('검사용 표시가 없는 자동 브라우저: 안 뜸', !(await shown(plain.page)));

  const errs = pages.flatMap(p => p.errors);
  check('페이지 오류 없음', errs.length === 0, errs.slice(0, 3));
  console.log(failures ? '\n실패 ' + failures + '건' : '\n모든 검사 통과');
  await browser.close();
  process.exit(failures ? 1 : 0);
})();

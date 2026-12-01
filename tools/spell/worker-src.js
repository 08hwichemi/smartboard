// 맞춤법 점검 일꾼(Web Worker): hunspell(WASM) + 한국어 사전. 문장은 이 브라우저 안에서만 본다.
const { loadModule } = require('hunspell-asm/dist/cjs/index.js');
let hs = null, ready = null;
// 사전은 gzip으로 올려 둔다(ko.aff 11MB → 0.5MB). 서버가 이미 풀어서 주면 그대로 쓴다.
async function grab(url) {
  const r = await fetch(url); if (!r.ok) throw new Error(url.split('/').pop() + ' ' + r.status);
  let buf = new Uint8Array(await r.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  return buf;
}
async function init(base) {
  const [f, aff, dic] = await Promise.all([loadModule(), grab(base + 'ko.aff.gz'), grab(base + 'ko.dic.gz')]);
  hs = f.create(f.mountBuffer(aff, 'ko.aff'), f.mountBuffer(dic, 'ko.dic'));
}
const ok = w => hs.spell(w);
// 붙여 쓴 겹낱말(탐구활동·문제해결력)은 두 조각이 모두 사전에 있으면 맞는 것으로 본다(조각은 2자 이상).
function okWord(w) {
  if (ok(w)) return true;
  for (let i = 2; i <= w.length - 2; i++) {
    const tail = w.slice(i);
    if (/^[하되시]/.test(tail)) continue; // "설게+하고"처럼 앞 조각이 우연히 낱말인 오타를 놓치지 않게
    if (ok(w.slice(0, i)) && ok(tail)) return true;
  }
  return false;
}
self.onmessage = async e => {
  const m = e.data;
  try {
    if (!ready) ready = init(m.base || './');
    await ready;
    if (m.type === 'check') self.postMessage({ id: m.id, bad: m.words.filter(w => !okWord(w)) });
    else if (m.type === 'suggest') self.postMessage({ id: m.id, list: hs.suggest(m.word).slice(0, 5) });
    else self.postMessage({ id: m.id, ok: true });
  } catch (err) { ready = null; self.postMessage({ id: m.id, error: String(err && err.message || err) }); }
};

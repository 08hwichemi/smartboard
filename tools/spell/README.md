# ✏️ 오타 사전(spell/) 다시 만들기

`spell/` 안의 파일은 앱이 문장을 점검할 때 브라우저가 받아 쓰는 것이다(문장은 밖으로 안 나감).

- `spell-worker.js` — hunspell(WASM, npm `hunspell-asm` 4.0.2, MIT)을 Web Worker 하나로 묶은 것. 소스는 이 폴더의 `worker-src.js`.
- `ko.aff.gz` · `ko.dic.gz` — 한국어 맞춤법 사전(npm `dictionary-ko` 2.0.0 = hunspell-dict-ko, 라이선스는 `spell/ko-LICENSE.txt`)을 gzip으로 줄인 것.
- `terms-ko.txt` — 사전에 없지만 세특에 자주 나오는 과목 용어·이름(이 말로 시작하면 통과). 손으로 더한다.

다시 만들 때(빈 폴더에서):

```bash
npm install dictionary-ko@2.0.0 hunspell-asm@4.0.2 esbuild
npx esbuild worker-src.js --bundle --format=iife --platform=browser --minify --outfile=spell-worker.js
gzip -9 -n -c node_modules/dictionary-ko/index.aff > ko.aff.gz
gzip -9 -n -c node_modules/dictionary-ko/index.dic > ko.dic.gz
```

자주 틀리는 표현 목록은 index.html의 `SGB_FIX`·`SGB_FIX_RE`, 선생님마다 "맞는 말"은 내 계정 자료 `sgb-mywords`.

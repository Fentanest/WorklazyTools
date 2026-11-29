# legacy-word-doc-reader 벤더 패키지

사라진 외부 git 의존성을 저장소 안으로 들여온 것이다. `npm ci`가 외부
GitHub·SSH 없이 설치되도록 한다.

- 원래 저장소: https://github.com/Alpaq92/JSDoc
- 커밋: `821695a884e0c0bb8592a635d9524bb3e116cd67`
- 원본 사라짐 확인: 2026-11-29 총괄 실측 (웹·API 모두 404, 계정 `Alpaq92` 없음)
- 파일: `legacy-word-doc-reader-821695a.tgz` (54,951바이트)
  - npm 캐시(`~/.npm/_cacache`)의 pacote 항목을 그대로 꺼낸 것이다.
  - 캐시 키: `pacote:tarball:github:Alpaq92/JSDoc#821695a884e0c0bb8592a635d9524bb3e116cd67`
  - 내용 무결성: `sha512-Z54/IX4kHm3ACtI5RvS2R6RBGVpnsh0KzXrU1TbIHJoWM1HgcxIWyuOL6A1cjzOWuQ8HZxvQMji/i2HfkChguQ==`
    (기존 `package-lock.json`의 `node_modules/legacy-word-doc-reader` integrity와 동일)
  - SHA-256: `47dbfb11be7dd575b98741ca3420640cacaaea06a8be04d4785a08d11007aedb`
  - 같은 커밋의 codeload tarball(`https://codeload.github.com/Alpaq92/JSDoc/tar.gz/821695a…`,
    `sha512-K1rrSfzWEpbk8PeAkLw9CJJzTTFoZ9Dvnik5dSlHjyK1iTBl5AIcKpIh2O1wOMTUhO4vwVBZGMPLYoJMThDoTA==`,
    280,945바이트)과 `src/docToText.js`·`src/textToDoc.js`가 바이트 동일함을 확인했다.
  - `package.json`: name `jsdoc`, version `0.1.0`, license `0BSD`
  - 묶음 안 파일: `package/LICENSE`, `package/package.json`, `package/README.md`,
    `package/src/docToText.js`, `package/src/textToDoc.js`
- `package.json` 의존성: `"legacy-word-doc-reader": "file:vendor/legacy-word-doc-reader/legacy-word-doc-reader-821695a.tgz"`
- 라이선스: **0BSD** (`package.json`의 `license` 필드와 묶음 안 `LICENSE`가 모두 0BSD).
  전문은 묶음 안 `package/LICENSE`과 배포 고지 번들
  (`scripts/generate-third-party-licenses.mjs`가 만드는 `public/legal/third-party-licenses.txt`,
  이미 `JSDoc legacy Word reader snapshot 821695a — 0BSD` 항목 포함)에 있다.

원본 저장소가 복구되더라도 이 벤더 파일을 정본으로 쓴다. 갱신이 필요하면
새 출처·커밋·해시를 이 README와 잠금 파일에 함께 기록한다.

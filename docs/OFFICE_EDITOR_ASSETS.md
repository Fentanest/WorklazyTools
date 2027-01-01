# 브라우저 오피스 편집 자산 운영

브라우저 오피스 편집기는 외부 CDN이나 백엔드 없이 같은 출처(same-origin) 정적 파일만 사용하는 **투트랙(Track 1 빠른 편집 · Track 2 PC 고급 편집)** 구조로 운영한다. 빌드 사전 단계(`prebuild`)와 전용 벤더 스크립트가 각 자산의 크기와 SHA-256을 전수 검증하며, 생성되는 `public/vendor/**` 디렉터리와 `.cache/**` 로컬 다운로드 캐시는 Git에 추적하지 않는다.

## Track 1 — 빠른 오피스 편집기 및 공용 한글 글꼴

모바일과 데스크톱에서 즉시 열리는 빠른 오피스 편집기(DOCX · XLSX · CSV · PPTX)와 공용 한글 글꼴 스냅샷은 다음 세 경로로 구성한다.

| 구분 | 배포 경로 | 구성 패키지 / 업스트림 | 라이선스 | 생성 · 검증 스크립트 및 매니페스트 |
| --- | --- | --- | --- | --- |
| 워드 빠른 편집 (`docx`) | `public/vendor/office-fast/1.0.0/docx/` | `@docx-editor.dev/core`, `@docx-editor.dev/react`, `@docx-editor.dev/i18n` `2.46.0` | `Apache-2.0` | `scripts/vendor-office-fast.mjs`, `scripts/validate-office-fast-vendor.mjs`, `scripts/office-fast-manifest.json` |
| 시트 빠른 편집 (`sheet`) | `public/vendor/office-fast/1.0.0/sheet/` | `@ironcalc/workbook`, `@ironcalc/wasm-xlsx` `0.9.1` | `MIT OR Apache-2.0` | `scripts/vendor-office-fast.mjs`, `scripts/validate-office-fast-vendor.mjs`, `scripts/office-fast-manifest.json` |
| 프레젠테이션 빠른 편집 (`pptist`) | `public/vendor/pptist/2.0.0/` | `PPTist v2.0.0` (`pipipi-pikachu/PPTist` 커밋 `34bc6cc4e485e10c986a09e1594daa784e25cd41` + 로컬 오버레이 `scripts/pptist-overlay`) | `AGPL-3.0` | `scripts/vendor-pptist.mjs`, `scripts/validate-pptist-vendor.mjs`, `scripts/pptist-manifest.json` |
| 공용 한글 글꼴 (`NanumGothic`) | `public/vendor/fonts/nanumgothic/` | `NanumGothic-Regular.ttf` (`2,054,744` B, SHA-256 `76f45ef4a6bcff344c837c95a7dcc26e017e38b5846d5ae0cdcb5b86be2e2d31`), `NanumGothic-OFL.txt` (`4,534` B, SHA-256 `eeacf16032901d0ed0456876ec77b8f0fda6b3fecec7d972f8543eb602e6c30f`) | `SIL OFL 1.1` | `scripts/vendor-nanumgothic.mjs` |

- `PPTist v2.0.0`은 격리된 iframe 웹 앱(`/vendor/pptist/2.0.0/`)으로만 동작하며 호스트 화면과 `postMessage` / `MessageChannel` 문서 바이트 메시지로만 통신한다. AGPL-3.0 제13조에 따른 완전한 대응 소스(고정 업스트림 커밋 + 오버레이 소스 `scripts/pptist-overlay` 및 빌드 스크립트 `scripts/vendor-pptist.mjs`)는 공개 저장소(<https://github.com/Fentanest/WorklazyTools/tree/main/scripts/pptist-overlay>)에서 제공한다.
- 워드 빠른 편집기는 로컬 `NanumGothic-Regular.ttf`만 브라우저 `Cache Storage`(`docx-editor-fonts`, 약 2 MB, 문서 원문 `0 byte`)에 캐시할 수 있으며, 시트·프레젠테이션 빠른 편집기는 영구 저장을 사용하지 않는다(`0 byte`).

## Track 2 — PC 고급 오피스 편집기 (Craft 3종 고정 스냅샷)

데스크톱(WebGPU 또는 WebGL2 지원 환경)의 레거시 포맷(`.doc`, `.odt`, `.rtf`, `.xls`, `.xlsb`, `.ods`, `.ppt`, `.potx`, `.ppsx`) 직접 열기와 `.docx`·`.xlsx`·`.csv`·`.pptx` 정밀 편집 전환은 고정 릴리스 ZIP을 검증·분할한 정적 WebAssembly 번들 3종을 사용한다(`.odp`는 미지원).

| 앱 / 버전 | 배포 경로 | 업스트림 릴리스 ZIP (바이트 / SHA-256) | 원본 `_bg.wasm` (바이트 / SHA-256) | 분할 청크 (`<= 16 MiB`) | 배포 트리 용량 |
| --- | --- | --- | --- | ---: | ---: |
| `WordCraft v0.22.0` | `public/vendor/wordcraft/0.22.0/` | `wordcraft-web-0.22.0.zip` (로컬 분할 아카이브 `vendor/wordcraft/0.22.0-worklazy.1/`)<br>`45,722,842` B<br>`eaaa6d55950cea4097c51c49c1c28630bb3fb717bffc9c6602587f0469f0eb22` | `wordcraft-web-9fd4b75a4e055104_bg.wasm`<br>`133,008,167` B<br>`6c4576917c8c8ee26b3881ee1113d2179c16761d0f38a9843d065821471c36a4` | `8`청크 (`part-00`~`07` + `.parts.json`) | `34`파일 · `127.32 MiB` |
| `GridCraft v0.20.0` | `public/vendor/gridcraft/0.20.0/` | `gridcraft-web-0.20.0.zip`<br>`14,452,431` B<br>`0ae1cc078775c692fcdb1f034367024d56f41cd143d9e47086f1b63796f07e4e` | `gridcraft-web-1e8d4f6cb124dea7_bg.wasm`<br>`38,855,681` B<br>`251cd50d84806735db1844ce1ae24ace470121871a2b848578a8a2846d2d78e3` | `3`청크 (`part-00`~`02` + `.parts.json`) | `16`파일 · `37.37 MiB` |
| `DeckCraft v0.21.0` | `public/vendor/deckcraft/0.21.0/` | `deckcraft-web-0.21.0.zip`<br>`26,288,979` B<br>`d23f0dc62b087b09fbed2c8cecd2428117efda5f81abfc7efac32fb8e168ef62` | `deckcraft-web-198cfe667568c801_bg.wasm`<br>`82,716,677` B<br>`0fd9a9dfe1d0b950f3aec80c06800896768d113cd2c24d61d12395e925cf938f` | `5`청크 (`part-00`~`04` + `.parts.json`) | `17`파일 · `79.17 MiB` |

### `<= 16 MiB` 분할 계약 및 운영 절차

1. **정본 매니페스트 (`scripts/craft-office-manifest.json`)**: 앱별 버전, 업스트림 ZIP URL·바이트·SHA-256, 논리 `_bg.wasm` 바이트·SHA-256·`partCount`, 그리고 배포 디렉터리 내 모든 파일(`archive` / `patched` / `chunked`)의 정확한 바이트와 SHA-256을 고정한다. `archive.localPartsManifest`(예: `vendor/wordcraft/0.22.0-worklazy.1/wordcraft-web-0.22.0.zip.parts.json`, `<= 16 MiB` 3개 파트 + `wordcraft-font-catalog.patch` + `README.md`)가 지정된 앱은 저장소 내 분할 아카이브의 파트 매니페스트를 검증·조립하는 것을 정본으로 삼는다.
2. **생성 및 패치 (`node scripts/vendor-craft-office.mjs`)**:
   - `archive.localPartsManifest`가 지정된 앱은 외부 내려받기 없이 저장소 내 분할 아카이브를 파트별 바이트·SHA-256으로 검증·조립하고, 미지정 앱은 로컬 캐시(`.cache/craft-office/<app>/<version>/`) 또는 공식 릴리스 URL에서 ZIP을 읽는다. 어느 경로든 조립·읽기한 ZIP의 바이트·SHA-256·CRC32·경로 안전성을 검증한다.
   - `scripts/lib/chunk-asset.mjs`(`chunkFileToParts`, 최대 조각 크기 `16,777,216` 바이트 = `16 MiB`)로 단일 `_bg.wasm`을 분할해 `.part-XX`와 `.parts.json`을 생성하고 원본 단일 `.wasm`은 즉시 삭제한다(Cloudflare Pages 25 MiB 및 GitHub Pages 100 MB 제한 충족).
   - `index.html`의 부트 모듈을 결정론적으로 패치해 `.parts.json` 기반 청크 스트리밍·진행률 보고, `crypto.subtle.digest("SHA-256")` 무결성 검증 후 `WebAssembly.compile` 부팅, 로컬 상대 경로(`../../fonts/nanumgothic/NanumGothic-Regular.ttf`) 한글 글꼴 자동 등록(`WordCraft`·`DeckCraft`) 및 로케일·호스트 `postMessage` 제어를 배선한다.
   - 임시 스테이징 디렉터리에서 검증을 마친 뒤 원자적 `rename`으로 `public/vendor/<app>/<version>/`을 교체한다.
3. **무결성 검증 (`node scripts/validate-craft-office-vendor.mjs`, 빌드 후 `--require-dist`)**:
   - 매니페스트 스키마와 실제 파일 집합의 1:1 일치(누락·추가 파일 `0`개), 모든 파일의 바이트·SHA-256 일치, 모든 파일 `<= 16,777,216` 바이트, 미분할 `.wasm` `0`개, 자체 서비스 워커/매니페스트(`sw.js`, `registerSW.js`, `manifest.webmanifest`, `workbox-*.js`) `0`개를 강제한다.
4. **스냅샷 갱신 절차**:
   - 별도 작업 브랜치에서 새 릴리스 ZIP의 바이트·SHA-256과 아카이브 파일 목록, 패치된 `index.html` 및 청크 해시를 `scripts/craft-office-manifest.json`에 반영한다.
   - `node scripts/vendor-craft-office.mjs && node scripts/validate-craft-office-vendor.mjs`로 결정론적 재현성을 확인한다.
   - `scripts/generate-third-party-licenses.mjs`, `src/locales/{ko,en}/pages.json`(개인정보처리방침 §1·§4·§10 및 라이선스 목록)의 버전과 라이선스 파일(`LICENSE-MIT`, `LICENSE-APACHE`, `NOTICE`, `ATTRIBUTION.md`) 구성을 함께 대조한다.
   - 무-COI 및 COI 정적 서버 양쪽에서 외부 요청 `0 byte`, 한글 본문 두부 `0`건, 열기·저장 왕복과 저장소 원문 미잔류를 실브라우저 스모크로 검증한다.

## 배포·정책 경계

- 오피스 편집 안내 페이지(`/ko/tools/office-editor/`, `/en/tools/office-editor/`)는 일반 공개 색인·광고 적격 정책을 따른다.
- 오피스 편집 작업 화면(`/ko/tools/office-editor/app/`, `/en/tools/office-editor/app/`)은 `noindex`(사이트맵·RSS 제외) 및 비광고(`data-ad-unavailable`) 화면이며 **무-COI**(교차 출처 격리 헤더 미적용)로 운영한다. 헤더 규칙이 없는 정적 호스팅 및 기존 서비스 워커와의 공존을 위해 `/vendor/` 스코프 보조 워커 점검만 수행한다.
- 교차 출처 격리(COOP/COEP)는 `public/vendor/libreoffice-converter/2.3.1/` (`@matbee/libreoffice-converter@2.3.1`)을 사용하는 나머지 3개 전용 작업 라우트(`/tools/pdf-converter/document-to-pdf/`, `/tools/excel-merger/xls-preserve/`, `/tools/document-compare/page-view/`)에만 보존한다.
- 편집기 부팅과 문서 편집·저장 전 과정에서 외부 네트워크 요청은 `0 byte`다(호스트 프레임 가드와 메타 CSP로 외부 팝업·외부 탐색도 차단).
- 사용자가 열거나 편집한 문서 원문은 네트워크로 전송하지 않으며 `localStorage`·`sessionStorage`·`IndexedDB`·`Cache Storage` 어디에도 영구 잔류하지 않는다(`0 byte`). 광고 스크립트가 이미 로드된 화면에서 파일을 넘길 때만 이 기기의 `IndexedDB`(`worklazy-document-transition`)에 최대 30초간 임시 보관하고 수신 작업 화면 마운트 즉시 읽어 삭제한다.
- 브라우저에 남을 수 있는 오피스 관련 영구 항목은 빠른 워드 글꼴 캐시(`Cache Storage` `docx-editor-fonts`), `WordCraft` 설정·로컬 글꼴 DB(`localStorage` `wordcraft/config.toml`·`wordcraft/config.toml.bak`, `IndexedDB` `wordcraft`), `GridCraft` UI 설정(`localStorage` `gridcraft.prefs`·`gridcraft.ui`)뿐이며(`DeckCraft`는 영구 저장 `0 byte`), 개인정보처리방침 §10 통합 원클릭 초기화(`src/app/advancedEditorStorage.ts`)로 구 `worklazy-office-*` 잔류 캐시까지 한 번에 삭제할 수 있다.

## 라이선스 원본

- `@docx-editor.dev/core` · `@docx-editor.dev/react` · `@docx-editor.dev/i18n` `2.46.0`: Apache-2.0, <https://github.com/eigenpal/docx-editor>
- `@ironcalc/workbook` · `@ironcalc/wasm-xlsx` `0.9.1`: MIT OR Apache-2.0, <https://github.com/ironcalc/IronCalc>
- `PPTist` `2.0.0`: AGPL-3.0, 업스트림 <https://github.com/pipipi-pikachu/PPTist/tree/34bc6cc4e485e10c986a09e1594daa784e25cd41>, 대응 오버레이 소스 <https://github.com/Fentanest/WorklazyTools/tree/main/scripts/pptist-overlay>
- `WordCraft` `0.22.0`: MIT OR Apache-2.0 (`LICENSE-MIT`, `LICENSE-APACHE`, `NOTICE`, `ATTRIBUTION.md`), <https://github.com/storytold/wordcraft>
- `GridCraft` `0.20.0`: MIT OR Apache-2.0 (`LICENSE-MIT`, `LICENSE-APACHE`, `NOTICE`, `ATTRIBUTION.md`), <https://github.com/storytold/gridcraft>
- `DeckCraft` `0.21.0`: MIT OR Apache-2.0 (`LICENSE-MIT`, `LICENSE-APACHE`, `NOTICE`), <https://github.com/storytold/deckcraft>
- `@matbee/libreoffice-converter` `2.3.1` (XLS 보존 · 문서→PDF 변환 · 비교 쪽 보기 전용): MPL-2.0, <https://github.com/matbeedotcom/libreoffice-document-converter> 및 LibreOffice 라이선스 안내 <https://www.libreoffice.org/about-us/licenses/>
- `Nanum Gothic`: SIL Open Font License 1.1, <https://github.com/google/fonts/tree/main/ofl/nanumgothic>

`npm run build`는 `scripts/generate-third-party-licenses.mjs`를 실행해 `public/legal/third-party-licenses.txt`와 `THIRD_PARTY_NOTICES.md`를 재생성한다. 스냅샷을 교체할 때는 실제 배포 바이너리와 위 소스·고지 파일의 대응 관계를 다시 확인해야 한다.

## QR 라벨 PDF 한글 글꼴 스냅샷

QR 일괄 생성의 라벨 PDF는 Noto CJK 저장소의 고정 태그 `Sans2.004`에 있는 한국어 Noto Sans KR Regular OTF를 사용한다. 라벨 원문과 NFC 정규화 문자열이 고정 3,394 코드포인트 안에 모두 있으면 빌드 타임 서브셋을, 하나라도 범위 밖이면 기존 전체 OTF를 사용한다. 두 폰트 모두 `@pdf-lib/fontkit`에는 `subset: false`로 전달하며 런타임 서브셋은 사용하지 않는다. 라이선스는 SIL Open Font License 1.1이다.

| 역할 / 파일 | 위치 | 바이트 | SHA-256 |
| --- | --- | ---: | --- |
| 전체 폴백 OTF · `NotoSansKR-Regular.otf` | `public/vendor/qr-label-font/noto-cjk-sans-2.004/` | 4,644,748 | `69975a0ac8472717870aefeab0a4d52739308d90856b9955313b2ad5e0148d68` |
| 공용 라이선스 · `OFL.txt` | 같은 전체 snapshot 및 생성된 subset snapshot | 4,301 | `6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2` |
| 코드포인트 생성 입력 · `unicodes-alias.txt` | `scripts/assets/qr-label-font/noto-cjk-sans-2.004-ksx1001-v1/` | 23,757 | `ac8fefb54a969022fc1b139a3a7a1937f711e71280fb992683eb0d4d43978b0c` |
| 추적 전개 입력 · `NotoSansKR-Regular.ksx1001.otf.gz` | 같은 생성 입력 폴더 | 561,161 | `e1db3cdcbb8d76fc0546ec582bed773b3b7ef3da60867b6828493a6b342c7e66` |
| 브라우저 subset OTF · `NotoSansKR-Regular.ksx1001.otf` | 생성된 `public/vendor/qr-label-font/noto-cjk-sans-2.004-ksx1001-v1/` | 931,704 | `b84d27a582d3f3e660db728e7913af3061d4e825e93cabdb6802f0ce23a252be` |
| 런타임 coverage · `coverage.json` | 생성 입력 폴더 및 생성된 subset snapshot | 19,686 | `58f248442d4e8e5726559644a746740bd0066cebabf154956e0bb7e1458eafea` |
| coverage 명세 · `coverage.schema.json` | 생성 입력 폴더 | 444 | `919d01b6713b3438f6cd36091d3244a04a28822b031a5cdd7ac135ff3d17e6b0` |
| 재현 기록 · `provenance.json` | 생성 입력 폴더 및 생성된 subset snapshot | 1,201 | `30e10e1815835b8076a100ecdc9804c2613b115b555cbcc0b122150b92f77667` |
| 도구 lock · `fonttools==4.59.2` wheel | `scripts/requirements-fonts.txt` | — | `738f31f23e0339785fd67652a94bc69ea49e413dfdb14dcb8c8ff383d249464e` |

일반 `npm run vendor:qr-font`와 prebuild는 Python을 실행하지 않는다. 추적된 gzip·coverage·provenance를 먼저 검증하고 bounded gunzip한 뒤 원본 전체 OTF·OFL까지 확인해 두 소유 snapshot을 staging에서 교체한다. 서브셋을 의도적으로 갱신할 때만 `/tmp` 가상환경에 `scripts/requirements-fonts.txt`를 `--require-hashes`로 설치하고 `scripts/build-qr-label-font-subset.py`를 실행한다. 이 스크립트는 fontTools 4.59.2, GNU gzip 1.12, 입력·출력 SHA, cmap 3,394개, GID·hmtx·outline 불변을 모두 확인한 뒤 추적 입력만 원자적으로 교체한다.

rhwp Studio WOFF2와 pdf-lib 런타임 subset은 Poppler에서 빈 글리프 또는 한글 누락을 일으켜 계속 기각한다. 현재 빌드 타임 subset은 GID를 보존하고 layout closure의 원본 cmap 매핑을 포함한다. 고정 회귀는 전체 OTF와 subset OTF를 각각 `subset: false`로 임베드해 sample·inventory·expanded 17페이지에서 Poppler 픽셀 차이 0과 PDF.js 추출 결과 동일을 요구한다.

## RHWP Studio 고정 스냅샷

HWP 편집기는 공식 rhwp Studio를 Worklazy Tools와 같은 origin의 정적 자산으로 제공한다. 현재 고정값은 다음과 같다.

| 항목 | 고정값 |
| --- | --- |
| 버전 / 태그 | `0.9.2` / `v0.9.2` |
| upstream 커밋 | `c5208776a4d6c53eb228ad240a5253f79934eb19` |
| npm 패키지 | `@rhwp/core@0.9.2`, `@rhwp/editor@0.9.2` |
| payload | 193파일, 83,700,381바이트 |
| `rhwp-vendor.json` | 31,206바이트, SHA-256 `59f96fe87a2b1ccbfb4de12bab90c64bb8ce7bdc7261685699e2dbb7a9987489` |
| manifest 포함 전체 | 194파일, 83,731,587바이트 |

`scripts/vendor-rhwp-studio.mjs`는 GitHub의 정확한 `v0.9.2` 태그를 sparse clone하고, 설치된 두 npm 패키지 버전이 목표 버전과 정확히 일치할 때만 Studio를 빌드한다. 외부 웹폰트는 `RHWP_DISABLE_EXTERNAL_WEBFONTS=1`로 차단한다. `RHWP_WITHOUT_AI=1`로 AI 플러그인과 제공자 SDK를 빌드에서 제거한다. validator는 manifest의 플래그뿐 아니라 실제 JS·CSS·HTML·JSON·소스맵에서 SDK·패널 구현 식별자와 외부 AI API 주소, AI 청크 파일명의 부재를 검사한다. Studio 단독 배포에는 HwpCtrl 플러그인이 필요하지 않아 `RHWP_WITHOUT_HWPCTRL=1`을 기본 적용하며, `studio-plugin` 청크가 남지 않는지 검증한다. 플러그인 포함 빌드와 payload 차이는 별도로 측정하지 않았다. sparse checkout에는 Studio가 직접 소비하는 `rhwp-shared`, `src/renderer`(SkSL), `npm/editor`(암호 저장 계약), `vendor/npm/ajv`도 포함한다.

생성과 검증 절차는 다음과 같다.

1. `npm install`을 실행하고 `npm ls @rhwp/core @rhwp/editor --depth=0`과 두 설치 package.json에서 버전이 모두 `0.9.2`인지 확인한다.
2. `npm run vendor:rhwp`를 실행한다. 스크립트는 Studio 빌드 뒤 `workbox-*.js`, `registerSW.js`, `sw.js`, `manifest.webmanifest`를 재귀 제거하고, 단일 `rhwp_bg*.wasm` 잔존을 검사한 뒤 `wasm/` 조각 세트와 `rhwp-vendor.json`을 생성한다.
3. 생성된 `rhwp-vendor.json`의 각 파일 `{bytes, sha256}`를 검토한 뒤 `node scripts/validate-rhwp-vendor.mjs`를 실행한다. validator는 manifest에 없는 추가 파일과 실제로 누락된 파일, 바이트·SHA-256 불일치를 모두 거부한다. 같은 검증은 `npm run build`의 prebuild 게이트에서도 실행된다.
4. 교체 검증이 끝난 이전 스냅샷만 `npm run vendor:rhwp:prune`으로 제거한다. 스크립트의 명시 허용목록 밖 버전과 현재 버전은 제거할 수 없다.

rollback은 업그레이드 커밋을 revert해 package/lock/config와 이전 고정 스냅샷을 함께 복원한 뒤 `npm ci`, `node scripts/validate-rhwp-vendor.mjs`, HWP 전용 왕복 스모크를 다시 실행한다. `public/vendor/**` 파일을 손으로 복사·수정·삭제해서 되돌리지 않는다.

0.9.2의 `rhwp_bg.wasm`은 29,232,856바이트(SHA-256 `a26dc0eace2b4b4a59844eb334c9efacb31e4be4483e20c73aa0360c7db7ecb5`)다. 이전 0.9.0은 각 26,835,482바이트, 0.8.7은 각 11,821,756바이트였다. 공개 root, Studio `public/` 복사본, 해시된 `assets/` 사본 3벌(87,698,568바이트)을 `wasm/` 아래 단일 조각 세트로 통합해 55.76 MiB를 줄였다.

| 조각 세트 파일 | 바이트 | SHA-256 |
| --- | ---: | --- |
| `wasm/rhwp_bg.wasm.parts.json` | 552 | `372281086de17a499eba5b97e3fa7335d937599dbf22b930f7b94af678ef311d` |
| `wasm/rhwp_bg.wasm.a26dc0ea.part-00` | 16,777,216 | `185baa7be6370ca493a2554bb25a99c3ed311932d34e24398280975de9a6f179` |
| `wasm/rhwp_bg.wasm.a26dc0ea.part-01` | 12,455,640 | `ade3ecdf6f85ce95df9cc45a9270d0fa8833dded8d0c8d9b82f75b40b3e5ac8f` |

원본 `rhwp_bg.wasm` 단일 파일은 스냅샷 어디에도 두지 않는다. 빌드 시 Studio `pkg/rhwp.js`의 기본 WASM URL 로더를 조각 매니페스트 로더로 교체해 문서와 워커에서 각각 `./wasm/rhwp_bg.wasm.parts.json`, `../wasm/rhwp_bg.wasm.parts.json`을 fetch하고 조각별·전체 SHA-256을 검증한 뒤 `WebAssembly.instantiate`에 넘긴다. 앱의 `@rhwp/core` 호출 7곳은 `vite.config.ts`의 `rhwpChunkedWasmPlugin`이 같은 매니페스트 URL과 `fetchChunkedAssetBytes`로 감싸므로 프로덕션 `dist/assets/`에 `rhwp_bg*.wasm`이 방출되지 않는다. 파일별 최대 크기는 16,777,216바이트로 GitHub Pages 100MB 상한 이하다. Studio는 iframe 생성 때, 비교·PDF 편집기는 기능 진입 후 Worker에서 로드하며 기존 준비/실행 진행 표시와 취소 경로를 유지한다. 사이트 service worker는 rhwp 자산을 네트워크로 전달하고 문서/자산을 Cache Storage에 쓰지 않는다. Studio 자체 PWA 파일은 제거한다.

신규 수식·옛한글·공개 바탕 글꼴과 `fonts/licenses`는 업스트림 정적 자산 그대로 포함한다. `@rhwp/core/notices/` 84파일(4,733,929바이트)도 `notices/`에 복사해 Unicode v3, Intel MediaSDK, IJG, GUST, PDFium, qcms, URW와 폰트 원본 PDF 고지를 보존한다. 배포 고지 묶음에는 이 원본 경로와 THIRD_PARTY_LICENSES 전문을 포함한다.

0.9.2 글꼴 로더의 CSS용 blob URL은 기존 `font-src self data:`와 충돌한다. 로컬 패치는 가져온 바이트를 data URL로 공급하여 CSS와 Canvas가 같은 글꼴을 쓰게 하며 CSP를 완화하지 않는다. HWP 스모크는 각 CSS 글꼴 소스를 별도 FontFace 이름으로 실제 로드하고 CSP 위반 0을 요구한다.

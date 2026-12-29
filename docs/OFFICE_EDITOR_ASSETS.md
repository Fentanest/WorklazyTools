# 브라우저 오피스 편집 자산 운영

브라우저 오피스 편집기와 XLS 정밀 보존은 GitHub Pages의 정적 파일만 사용한다. `npm run build`의 사전 단계가 공식 ZetaOffice 배포본을 내려받아 크기와 SHA-256을 확인한 뒤 `public/vendor/zetaoffice/2026-10-07/`에 복사하고, `soffice.wasm`과 `soffice.data`를 각 16 MiB 이하 조각으로 분할한다. 이 디렉터리와 로컬 다운로드 캐시는 Git에 포함하지 않는다.

## 고정 스냅샷

| 파일 | 바이트 | SHA-256 |
| --- | ---: | --- |
| `soffice.js` | 858,124 | `5143e5354f470b87f86ba272bcfef857bd13e6f07b59666e48a7ccb89643cd77` |
| `soffice.wasm`(논리 전체, `soffice.wasm.parts.json` 10조각) | 161,667,499 | `9ebd9a487e849a24b9c69f843ebdb451709c27b7722c010e36846433474a5bd4` |
| `soffice.data`(논리 전체, `soffice.data.parts.json` 6조각) | 99,520,604 | `3dab0a5448e599dccc1b1e69f4f86ea9eb30777c3f1ed7b9c386a5f4163e361c` |
| `soffice.data.js.metadata` | 215,180 | `5d9d909d0b9b38443c0f19704032d0fc12d654f6c9c24c2c3b237739c4848ae3` |

분할 매니페스트는 `schemaVersion: 1`, 원본 이름·MIME·전체 바이트·전체 SHA-256과 조각별 파일명·바이트·SHA-256을 담는다. 원본 `soffice.wasm`·`soffice.data` 단일 파일은 남기지 않는다.

| 분할 매니페스트 | 조각 수 | 매니페스트 바이트 | SHA-256 | 조각 바이트 |
| --- | ---: | ---: | --- | --- |
| `soffice.wasm.parts.json` | 10 | 1,897 | `0c4c4d55338426af033ca5122120cf2ed056ef9b7ec1432c3c71dd8d481c74a7` | `soffice.wasm.9ebd9a48.part-00`~`08` 각 16,777,216, `part-09` 10,672,555 |
| `soffice.data.parts.json` | 6 | 1,232 | `2d019e01e9dcd09beb5d3acac18c54dd4d4a669c50906d412165164800824067` | `soffice.data.3dab0a54.part-00`~`04` 각 16,777,216, `part-05` 15,634,524 |

공식 무료 CDN은 `zetaoffice_latest` 주소만 제공한다. 따라서 배포 스크립트는 위 해시와 다른 응답을 조용히 채택하지 않고 빌드를 중단한다. Actions 캐시는 검증된 스냅샷을 재사용한다. 별도 보관한 동일 스냅샷을 사용할 때는 빌드 환경의 `ZETAOFFICE_ASSET_BASE_URL`을 해당 디렉터리 URL로 지정한다. URL은 네 논리 자산을 같은 경로에서 제공해야 한다.

스냅샷을 갱신할 때는 다음 항목을 한 변경으로 처리한다.

1. 별도 브랜치에서 공식 배포 파일을 내려받고 브라우저 편집 열기·저장을 검증한다.
2. `scripts/vendor-browser-runtimes.mjs`, `src/features/office-editor/officeAssets.ts`, `scripts/validate-static-output.mjs`의 버전·크기·해시를 함께 갱신한다.
3. GitHub Actions 캐시 키와 개인정보처리방침의 스냅샷 설명, 라이선스·원본 소스 링크를 검토한다.
4. 첫 다운로드 진행률, 취소 후 재시도, 캐시 재사용, 저장 파일 재열기를 Chrome과 Edge에서 확인한다.

## 배포·정책 경계

- 편집 안내 페이지는 일반 색인·광고·동의 정책을 따른다.
- `/ko/tools/office-editor/app/`와 `/en/tools/office-editor/app/`는 편집 전용 문서이며 `noindex`이고 사이트맵에서 제외한다. 초기 격리·재로드 준비 중에는 광고·방문 분석을 요청하지 않는다. 준비된 공개 작업 화면의 공급자 적용은 `PROJECT_RULES.md`의 현재 정책과 실제 호환성 검증을 따른다.
- 문서는 네트워크 업로드나 Cache Storage에 넣지 않는다. Cache Storage에는 편집 프로그램 정적 자산만 저장한다.
- 문서를 열 때 매크로 실행과 외부 문서 갱신을 차단한다. 저장 결과는 ZIP 또는 Compound File 컨테이너 서명을 확인한 뒤 다운로드한다.
- 정확한 글꼴, 페이지 나눔, 수식, 매크로, 고급 Microsoft Office 개체 호환은 보장하지 않는다.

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

## 라이선스 원본

- ZetaJS: MIT, <https://github.com/allotropia/zetajs>
- ZetaOffice에 사용된 LibreOffice 소스: <https://git.libreoffice.org/core/+/refs/heads/distro/allotropia/zeta-24-2>
- LibreOffice 라이선스 안내: <https://www.libreoffice.org/about-us/licenses/>

`npm run build`는 `public/legal/third-party-licenses.txt`도 다시 생성한다. 스냅샷을 교체할 때는 실제 배포 바이너리와 위 소스 링크의 대응 관계를 다시 확인해야 한다.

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

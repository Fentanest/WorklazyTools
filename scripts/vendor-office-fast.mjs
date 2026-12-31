import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

import {
  isForbiddenVendorArtifact,
  isSafeRelativePath,
  validateOfficeFastDirectory,
  validateOfficeFastManifest,
} from "./validate-office-fast-vendor.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
const version = "1.0.0";
const workspace = path.join(projectRoot, ".cache", "office-fast", "build-workspace");
const manifestPath = path.join(projectRoot, "scripts", "office-fast-manifest.json");
const outputRoot = path.join(projectRoot, "public", "vendor", "office-fast");
const destination = path.join(outputRoot, version);

const EMBEDDED_SOURCES = {
  "docx/index.html": "<!DOCTYPE html>\n<html lang=\"ko\">\n  <head>\n    <meta charset=\"UTF-8\" />\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />\n    <meta\n      http-equiv=\"Content-Security-Policy\"\n      content=\"default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'\"\n    />\n    <title>Word 문서 편집기</title>\n  </head>\n  <body>\n    <div id=\"root\"></div>\n    <script type=\"module\" src=\"/src/main.jsx\"></script>\n  </body>\n</html>\n",
  "docx/vite.config.mjs": "import { defineConfig } from \"vite\";\nimport react from \"@vitejs/plugin-react\";\n\nfunction stripCommercialReferences() {\n  return {\n    name: \"strip-commercial-references\",\n    enforce: \"post\",\n    generateBundle(_options, bundle) {\n      for (const output of Object.values(bundle)) {\n        if (output.type !== \"chunk\") continue;\n        output.code = output.code\n          .replaceAll(\"@docx-editor.dev/telemetry\", \"telemetry\")\n          .replaceAll(\"@docx-editor.dev/conversion\", \"conversion\")\n          .replaceAll(\"@docx-editor.dev/pro\", \"review module\")\n          .replaceAll(\"https://github.com/eigenpal/docx-editor/issues/new\", \"\");\n      }\n    },\n  };\n}\n\nexport default defineConfig({\n  root: \"docx\",\n  base: \"./\",\n  plugins: [react(), stripCommercialReferences()],\n  build: {\n    outDir: \"../dist/docx\",\n    emptyOutDir: true,\n    assetsDir: \"assets\",\n    sourcemap: false,\n  },\n});\n",
  "docx/src/bridge.js": "let port = null;\nconst handlers = new Set();\n\nexport function onMessage(handler) {\n  handlers.add(handler);\n  return () => handlers.delete(handler);\n}\n\nexport function normalizeBytes(value) {\n  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));\n  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));\n  throw new TypeError(\"bytes must be an ArrayBuffer or Uint8Array\");\n}\n\nfunction dispatch(data, reply) {\n  if (!data || typeof data !== \"object\") return;\n  if (data.type === \"worklazy:connect\") return;\n  for (const handler of handlers) handler(data, reply);\n}\n\nfunction replyToWindow(message, transfer) {\n  window.parent.postMessage(message, \"*\", transfer || []);\n}\n\nfunction replyToPort(message, transfer) {\n  if (!port) return;\n  port.postMessage(message, transfer || []);\n}\n\nwindow.addEventListener(\"message\", (event) => {\n  if (event.data?.type === \"worklazy:connect\" && event.ports?.[0]) {\n    if (port) port.close();\n    port = event.ports[0];\n    port.onmessage = (portEvent) => dispatch(portEvent.data, replyToPort);\n    port.start?.();\n    if (window.__WORKLAZY_ENGINE__) port.postMessage({ type: \"worklazy:office-ready\", engine: window.__WORKLAZY_ENGINE__ });\n    return;\n  }\n  dispatch(event.data, replyToWindow);\n});\n\nexport function announceReady(engine) {\n  window.__WORKLAZY_ENGINE__ = engine;\n  replyToWindow({ type: \"worklazy:office-ready\", engine });\n  if (port) port.postMessage({ type: \"worklazy:office-ready\", engine });\n}\n\nexport function sendEvent(message) {\n  replyToWindow(message);\n  if (port) port.postMessage(message);\n}\n",
  "docx/src/ko.js": "import { deepMerge } from \"@docx-editor.dev/i18n\";\nimport en from \"@docx-editor.dev/i18n/en\";\n\nconst koOverrides = {\n  _lang: \"ko\",\n  common: {\n    cancel: \"취소\",\n    apply: \"적용\",\n    close: \"닫기\",\n    comment: \"메모\",\n    dismiss: \"무시\",\n  },\n  toolbar: {\n    ariaLabel: \"서식 도구 모음\",\n    file: \"파일\",\n    format: \"서식\",\n    insert: \"삽입\",\n    review: \"검토\",\n    open: \"열기\",\n    save: \"저장\",\n    print: \"인쇄\",\n    pageSetup: \"페이지 설정\",\n    image: \"이미지\",\n    table: \"표\",\n    insertTable: \"표 삽입\",\n    insertFootnote: \"각주 삽입\",\n    insertEndnote: \"미주 삽입\",\n    pageBreak: \"페이지 나누기\",\n    tableOfContents: \"목차\",\n    help: \"도움말\",\n    export: \"내보내기\",\n    bookmark: \"책갈피…\",\n    insertTextBox: \"텍스트 상자\",\n  },\n  formattingBar: {\n    label: \"서식 컨트롤\",\n    groups: {\n      history: \"기록\",\n      zoom: \"확대/축소\",\n      styles: \"스타일\",\n      font: \"글꼴\",\n      textFormatting: \"텍스트 서식\",\n      alignment: \"정렬\",\n      listFormatting: \"목록 서식\",\n    },\n    undo: \"실행 취소\",\n    redo: \"다시 실행\",\n    bold: \"굵게\",\n    italic: \"기울임꼴\",\n    underline: \"밑줄\",\n    strikethrough: \"취소선\",\n    fontColor: \"글자 색\",\n    highlightColor: \"글자 강조 색\",\n    insertLink: \"링크 삽입\",\n    superscript: \"위 첨자\",\n    subscript: \"아래 첨자\",\n    clearFormatting: \"서식 지우기\",\n    formatPainter: \"서식 복사\",\n    commentsAndChanges: \"메모 및 변경 내용\",\n    addComment: \"메모 추가\",\n    more: \"더 보기\",\n    paragraphMarks: \"단락 표시\",\n  },\n  alignment: {\n    alignLeft: \"왼쪽 정렬\",\n    center: \"가운데 정렬\",\n    alignRight: \"오른쪽 정렬\",\n    justify: \"양쪽 정렬\",\n  },\n  lists: {\n    ariaLabel: \"목록 서식\",\n    bulletList: \"글머리 기호\",\n    numberedList: \"번호 매기기\",\n    decreaseIndent: \"들여쓰기 줄이기\",\n    increaseIndent: \"들여쓰기 늘리기\",\n  },\n  lineSpacing: {\n    label: \"줄 간격\",\n    single: \"1.0\",\n    double: \"2.0\",\n    options: \"줄 간격 옵션…\",\n  },\n  styles: {\n    selectAriaLabel: \"단락 스타일 선택\",\n    normalText: \"기본 텍스트\",\n    title: \"제목\",\n    subtitle: \"부제목\",\n    heading1: \"제목 1\",\n    heading2: \"제목 2\",\n    heading3: \"제목 3\",\n    normal: \"표준\",\n    noSpacing: \"간격 없음\",\n    quote: \"인용\",\n  },\n  font: {\n    selectAriaLabel: \"글꼴 선택\",\n    sansSerif: \"고딕\",\n    serif: \"명조\",\n    monospace: \"고정폭\",\n    documentFonts: \"문서 글꼴\",\n    search: \"글꼴 검색\",\n  },\n  fontSize: {\n    label: \"글꼴 크기\",\n    decrease: \"글꼴 크기 줄이기\",\n    increase: \"글꼴 크기 늘리기\",\n  },\n  zoom: {\n    ariaLabel: \"확대/축소: {label}\",\n    zoomOut: \"축소\",\n    zoomIn: \"확대\",\n    zoomLevel: \"확대/축소 수준\",\n    automatic: \"자동\",\n    fitWidth: \"너비에 맞춤\",\n  },\n  editingMode: {\n    label: \"편집 모드\",\n    editing: \"편집\",\n    suggesting: \"변경 제안\",\n    viewing: \"보기\",\n  },\n  loading: {\n    label: \"불러오는 중\",\n  },\n  openFailure: {\n    title: \"이 파일을 열지 못했습니다\",\n    code: \"오류 코드: {code}\",\n  },\n  menu: {\n    reportIssue: \"문제 신고\",\n  },\n};\n\nexport const koCatalog = deepMerge(en, koOverrides);\n",
  "docx/src/main.jsx": "import React, { useCallback, useEffect, useRef, useState } from \"react\";\nimport { createRoot } from \"react-dom/client\";\nimport { blankDocumentBytes, customFonts } from \"@docx-editor.dev/core\";\nimport { DocxEditor, useFonts } from \"@docx-editor.dev/react\";\nimport \"@docx-editor.dev/core/styles/editor.css\";\nimport { koCatalog } from \"./ko.js\";\nimport { announceReady, normalizeBytes, onMessage, sendEvent } from \"./bridge.js\";\nimport \"./styles.css\";\n\nconst FONT_URL = \"/vendor/fonts/nanumgothic/NanumGothic-Regular.ttf\";\n\nconst fontSource = customFonts({\n  sources: [{ url: FONT_URL, family: \"NanumGothic\", weight: 400, style: \"normal\" }],\n  substitute: Object.fromEntries(\n    [\n      \"Calibri\",\n      \"Aptos\",\n      \"DengXian\",\n      \"Arial\",\n      \"Times New Roman\",\n      \"Cambria\",\n      \"Segoe UI\",\n      \"Malgun Gothic\",\n      \"맑은 고딕\",\n      \"Batang\",\n      \"바탕\",\n      \"Dotum\",\n      \"돋움\",\n      \"Gulim\",\n      \"굴림\",\n      \"Noto Sans KR\",\n    ].map((family) => [family, { family: \"NanumGothic\", match: \"similar\" }]),\n  ),\n});\n\nfunction isDocxPackage(bytes) {\n  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;\n}\n\nfunction App() {\n  const fonts = useFonts(fontSource);\n  const editorRef = useRef(null);\n  const [documentState, setDocumentState] = useState({ key: 0, source: blankDocumentBytes({ language: \"ko-KR\" }) });\n  const [fileName, setFileName] = useState(\"문서.docx\");\n  const fileNameRef = useRef(fileName);\n  const pendingLoadRef = useRef(null);\n  const readyRef = useRef(false);\n\n  const handleReady = useCallback((editor) => {\n    if (!readyRef.current) {\n      readyRef.current = true;\n      announceReady(\"docx\");\n    }\n    const pending = pendingLoadRef.current;\n    if (!pending) return;\n    pendingLoadRef.current = null;\n    const failure = editor.snapshot().openFailure;\n    if (failure) {\n      pending.reply({ type: \"worklazy:loaded\", requestId: pending.requestId, ok: false, error: \"문서를 열지 못했습니다.\" });\n      return;\n    }\n    pending.reply({ type: \"worklazy:loaded\", requestId: pending.requestId, fileName: pending.fileName, ok: true });\n  }, []);\n\n  useEffect(() => {\n    const off = onMessage(async (message, respond) => {\n      if (message.type === \"worklazy:load-file\") {\n        try {\n          const bytes = normalizeBytes(message.bytes);\n          const nextFileName = message.fileName || fileNameRef.current;\n          if (!isDocxPackage(bytes)) throw new Error(\"DOCX 파일이 아닙니다.\");\n          fileNameRef.current = nextFileName;\n          setFileName(nextFileName);\n          pendingLoadRef.current = { requestId: message.requestId, fileName: nextFileName, reply: respond };\n          setDocumentState((previous) => ({ key: previous.key + 1, source: bytes }));\n        } catch (error) {\n          respond({ type: \"worklazy:loaded\", requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });\n        }\n        return;\n      }\n      if (message.type === \"worklazy:create-blank\") {\n        try {\n          const nextFileName = message.fileName || \"문서.docx\";\n          fileNameRef.current = nextFileName;\n          setFileName(nextFileName);\n          pendingLoadRef.current = { requestId: message.requestId, fileName: nextFileName, reply: respond };\n          setDocumentState((previous) => ({ key: previous.key + 1, source: blankDocumentBytes({ language: \"ko-KR\" }) }));\n        } catch (error) {\n          respond({ type: \"worklazy:loaded\", requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });\n        }\n        return;\n      }\n      if (message.type === \"worklazy:export-request\") {\n        try {\n          const saved = editorRef.current?.save ? await editorRef.current.save() : null;\n          if (!(saved instanceof ArrayBuffer)) throw new Error(\"편집기가 준비되지 않았습니다.\");\n          const bytes = normalizeBytes(saved);\n          if (!isDocxPackage(bytes)) throw new Error(\"DOCX 내보내기 결과가 올바르지 않습니다.\");\n          const transfer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength\n            ? bytes.buffer\n            : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);\n          respond(\n            { type: \"worklazy:export-result\", requestId: message.requestId, fileName: fileNameRef.current, mimeType: \"application/vnd.openxmlformats-officedocument.wordprocessingml.document\", bytes: transfer },\n            [transfer],\n          );\n        } catch (error) {\n          respond({ type: \"worklazy:export-result\", requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });\n        }\n      }\n    });\n    return off;\n  }, []);\n\n  return (\n    <div className=\"docx-host\">\n      <DocxEditor\n        key={documentState.key}\n        ref={editorRef}\n        document={documentState.source}\n        fonts={fonts}\n        i18n={koCatalog}\n        mode=\"edit\"\n        localFonts=\"off\"\n        title={fileName}\n        onSave={() => {}}\n        onOpen={() => {}}\n        menu={{ reportIssue: false }}\n        onChange={(change) => {\n          if (change) sendEvent({ type: \"worklazy:dirty-change\", dirty: true });\n        }}\n        onReady={handleReady}\n      />\n    </div>\n  );\n}\n\ncreateRoot(document.getElementById(\"root\")).render(<App />);\n",
  "docx/src/styles.css": "@font-face {\n  font-family: \"NanumGothic\";\n  src: url(\"/vendor/fonts/nanumgothic/NanumGothic-Regular.ttf\") format(\"truetype\");\n  font-weight: 400;\n  font-style: normal;\n  font-display: swap;\n}\n\nhtml,\nbody,\n#root {\n  margin: 0;\n  width: 100%;\n  height: 100%;\n  overflow: hidden;\n}\n\nbody {\n  font-family: \"NanumGothic\", \"Malgun Gothic\", Apple SD Gothic Neo, sans-serif;\n  background: #f3f4f6;\n}\n\n#root {\n  display: flex;\n  flex-direction: column;\n}\n\n.docx-host {\n  flex: 1;\n  min-height: 0;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n}\n\n.docx-host > * {\n  min-width: 0;\n}\n\n@media (max-width: 640px) {\n  html,\n  body,\n  #root {\n    overflow-x: hidden;\n  }\n\n  .docx-host {\n    font-size: 13px;\n  }\n\n  .docx-host [role=\"toolbar\"] {\n    flex-wrap: wrap;\n    min-height: 0;\n    max-width: 100vw;\n  }\n}\n",
  "sheet/index.html": "<!DOCTYPE html>\n<html lang=\"ko\">\n  <head>\n    <meta charset=\"UTF-8\" />\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />\n    <meta\n      http-equiv=\"Content-Security-Policy\"\n      content=\"default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'\"\n    />\n    <title>스프레드시트 편집기</title>\n  </head>\n  <body>\n    <div id=\"root\"></div>\n    <script type=\"module\" src=\"/src/main.jsx\"></script>\n  </body>\n</html>\n",
  "sheet/vite.config.mjs": "import path from \"node:path\";\nimport { defineConfig } from \"vite\";\nimport react from \"@vitejs/plugin-react\";\n\nconst koreanTranslations = {\n  common: { apply: \"적용\", cancel: \"취소\" },\n  navigation: { add_sheet: \"시트 추가\", sheet_list: \"시트 목록\" },\n  sheet_tab: {\n    change_color: \"색 변경\",\n    delete: \"삭제\",\n    duplicate: \"복제\",\n    hide_sheet: \"시트 숨기기\",\n    move_left: \"왼쪽으로\",\n    move_right: \"오른쪽으로\",\n    open_menu: \"시트 메뉴 열기\",\n    rename: \"이름 바꾸기\",\n  },\n  sheet_delete: {\n    cancel: \"취소\",\n    confirm: \"예, 시트를 삭제합니다\",\n    message: \"'{{sheetName}}' 시트를 삭제합니다.\",\n    title: \"삭제하시겠습니까?\",\n  },\n  formula_bar: { manage_named_ranges: \"이름 범위 관리\" },\n  regional_settings: {\n    open_regional_settings: \"지역 설정 열기\",\n    title: \"지역 설정\",\n  },\n  right_drawer: { close: \"닫기\", resize_drawer: \"서랍 크기 조절\" },\n  toolbar: {\n    add_link: \"링크 삽입\",\n    align_center: \"가운데 정렬\",\n    align_left: \"왼쪽 정렬\",\n    align_right: \"오른쪽 정렬\",\n    bold: \"굵게\",\n    clear_formatting: \"서식 지우기\",\n    conditional_formatting: \"조건부 서식\",\n    copy_styles: \"서식 복사\",\n    currency: \"통화 서식\",\n    decrease_font_size: \"글꼴 크기 줄이기\",\n    download_png: \"PNG로 다운로드\",\n    fill_color: \"채우기 색\",\n    font_color: \"글꼴 색\",\n    font_size: \"글꼴 크기\",\n    format_number: \"숫자 서식\",\n    increase_font_size: \"글꼴 크기 늘리기\",\n    italic: \"기울임꼴\",\n    merge_cells: \"셀 병합\",\n    named_styles: \"셀 스타일\",\n    percentage: \"백분율 서식\",\n    redo: \"다시 실행\",\n    selected_png: \"선택 영역을 PNG로 내보내기\",\n    show_hide_grid_lines: \"눈금선 표시/숨기기\",\n    strike_through: \"취소선\",\n    themes: \"테마\",\n    underline: \"밑줄\",\n    undo: \"실행 취소\",\n    vertical_align_bottom: \"아래로 정렬\",\n    vertical_align_middle: \"가운데로 정렬\",\n    vertical_align_top: \"위로 정렬\",\n    wrap_text: \"텍스트 줄 바꿈\",\n  },\n};\n\nfunction koreanWorkbookPlugin() {\n  return {\n    name: \"ironcalc-korean-locale\",\n    enforce: \"pre\",\n    transform(code, id) {\n      if (!id.endsWith(\"@ironcalc/workbook/dist/ironcalc.js\")) return null;\n      let next = code;\n      const assertReplace = (search, replacement) => {\n        if (!next.includes(search)) throw new Error(`IronCalc patch target missing: ${search.slice(0, 80)}`);\n        next = next.replace(search, replacement);\n      };\n      assertReplace(\n        'function Pt(e, t) {\\n\\tlet n = Nt[t];\\n\\tif (!n) return null;\\n\\tlet r = e.toLowerCase(), i = r.replace(/[ .]/g, \"-\"), a = `https://docs.ironcalc.com/functions/${n}/${r}.html`;\\n\\treturn i === r ? a : `${a}#${i}`;\\n}',\n        \"function Pt() {\\n\\treturn null;\\n}\",\n      );\n      assertReplace(\n        'window.open(e.target, \"_blank\", \"noopener,noreferrer\");',\n        \"return;\",\n      );\n      assertReplace(\n        '}, _s = ft.createInstance({\\n\\tresources: gs,\\n\\tlng: \"en-US\",',\n        `}, _s = ft.createInstance({\\n\\tresources: { ...gs, \"ko-KR\": { translation: ${JSON.stringify(koreanTranslations)} } },\\n\\tlng: \"ko-KR\",\\n\\tfallbackLng: \"en-US\",`,\n      );\n      return { code: next, map: null };\n    },\n  };\n}\n\nexport default defineConfig({\n  root: \"sheet\",\n  base: \"./\",\n  plugins: [react(), koreanWorkbookPlugin()],\n  resolve: {\n    alias: [\n      {\n        find: /^@ironcalc\\/wasm$/,\n        replacement: path.resolve(process.cwd(), \"node_modules/@ironcalc/wasm-xlsx/wasm.js\"),\n      },\n    ],\n  },\n  optimizeDeps: {\n    exclude: [\"@ironcalc/wasm-xlsx\"],\n  },\n  build: {\n    outDir: \"../dist/sheet\",\n    emptyOutDir: true,\n    assetsDir: \"assets\",\n    sourcemap: false,\n  },\n});\n",
  "sheet/src/bridge.js": "let port = null;\nconst handlers = new Set();\n\nexport function onMessage(handler) {\n  handlers.add(handler);\n  return () => handlers.delete(handler);\n}\n\nexport function normalizeBytes(value) {\n  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));\n  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));\n  throw new TypeError(\"bytes must be an ArrayBuffer or Uint8Array\");\n}\n\nfunction dispatch(data, reply) {\n  if (!data || typeof data !== \"object\") return;\n  if (data.type === \"worklazy:connect\") return;\n  for (const handler of handlers) handler(data, reply);\n}\n\nfunction replyToWindow(message, transfer) {\n  window.parent.postMessage(message, \"*\", transfer || []);\n}\n\nfunction replyToPort(message, transfer) {\n  if (!port) return;\n  port.postMessage(message, transfer || []);\n}\n\nwindow.addEventListener(\"message\", (event) => {\n  if (event.data?.type === \"worklazy:connect\" && event.ports?.[0]) {\n    if (port) port.close();\n    port = event.ports[0];\n    port.onmessage = (portEvent) => dispatch(portEvent.data, replyToPort);\n    port.start?.();\n    if (window.__WORKLAZY_ENGINE__) port.postMessage({ type: \"worklazy:office-ready\", engine: window.__WORKLAZY_ENGINE__ });\n    return;\n  }\n  dispatch(event.data, replyToWindow);\n});\n\nexport function announceReady(engine) {\n  window.__WORKLAZY_ENGINE__ = engine;\n  replyToWindow({ type: \"worklazy:office-ready\", engine });\n  if (port) port.postMessage({ type: \"worklazy:office-ready\", engine });\n}\n\nexport function sendEvent(message) {\n  replyToWindow(message);\n  if (port) port.postMessage(message);\n}\n",
  "sheet/src/main.jsx": "import React, { useCallback, useEffect, useRef, useState } from \"react\";\nimport { createRoot } from \"react-dom/client\";\nimport { IronCalc, init, Model } from \"@ironcalc/workbook\";\nimport \"@ironcalc/workbook/style.css\";\nimport { announceReady, normalizeBytes, onMessage, sendEvent } from \"./bridge.js\";\nimport \"./styles.css\";\n\nconst MODEL_LOCALE = \"en\";\nconst MODEL_LANGUAGE = \"en\";\nconst MODEL_TIMEZONE = \"UTC\";\n\nfunction isZip(bytes) {\n  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;\n}\n\nexport function parseCsv(text) {\n  const rows = [];\n  let row = [];\n  let field = \"\";\n  let quoted = false;\n  for (let index = 0; index < text.length; index += 1) {\n    const char = text[index];\n    if (quoted) {\n      if (char === '\"') {\n        if (text[index + 1] === '\"') {\n          field += '\"';\n          index += 1;\n        } else {\n          quoted = false;\n        }\n      } else {\n        field += char;\n      }\n      continue;\n    }\n    if (char === '\"') {\n      quoted = true;\n    } else if (char === \",\") {\n      row.push(field);\n      field = \"\";\n    } else if (char === \"\\n\" || char === \"\\r\") {\n      if (char === \"\\r\" && text[index + 1] === \"\\n\") index += 1;\n      row.push(field);\n      rows.push(row);\n      row = [];\n      field = \"\";\n    } else {\n      field += char;\n    }\n  }\n  if (field.length > 0 || row.length > 0) {\n    row.push(field);\n    rows.push(row);\n  }\n  return rows;\n}\n\nfunction workbookFromCsv(text, name) {\n  const model = new Model(name, MODEL_LOCALE, MODEL_TIMEZONE, MODEL_LANGUAGE);\n  const rows = parseCsv(text);\n  const rowLimit = Math.min(rows.length, 10000);\n  for (let rowIndex = 0; rowIndex < rowLimit; rowIndex += 1) {\n    const row = rows[rowIndex];\n    const columnLimit = Math.min(row.length, 200);\n    for (let columnIndex = 0; columnIndex < columnLimit; columnIndex += 1) {\n      const value = row[columnIndex];\n      if (value !== \"\") model.setUserInput(0, rowIndex + 1, columnIndex + 1, value);\n    }\n  }\n  return model;\n}\n\nfunction App() {\n  const [model, setModel] = useState(null);\n  const [fileName, setFileName] = useState(\"통합문서.xlsx\");\n  const fileNameRef = useRef(fileName);\n  const dirtyRef = useRef(false);\n  const readyRef = useRef(false);\n  const hostRef = useRef(null);\n\n  const markDirty = useCallback(() => {\n    if (!readyRef.current || dirtyRef.current) return;\n    dirtyRef.current = true;\n    sendEvent({ type: \"worklazy:dirty-change\", dirty: true });\n  }, []);\n\n  useEffect(() => {\n    let disposed = false;\n    (async () => {\n      try {\n        await init();\n        if (disposed) return;\n        setModel(new Model(\"Workbook1\", MODEL_LOCALE, MODEL_TIMEZONE, MODEL_LANGUAGE));\n        readyRef.current = true;\n        announceReady(\"sheet\");\n      } catch (error) {\n        console.error(error);\n      }\n    })();\n    return () => {\n      disposed = true;\n    };\n  }, []);\n\n  useEffect(() => {\n    const blockExternalAnchor = (event) => {\n      const anchor = event.target instanceof Element ? event.target.closest(\"a[href]\") : null;\n      if (!anchor) return;\n      const href = anchor.getAttribute(\"href\") || \"\";\n      if (/^https?:/i.test(href) || anchor.target === \"_blank\") {\n        event.preventDefault();\n        event.stopPropagation();\n      }\n    };\n    document.addEventListener(\"click\", blockExternalAnchor, true);\n    document.addEventListener(\"auxclick\", blockExternalAnchor, true);\n    return () => {\n      document.removeEventListener(\"click\", blockExternalAnchor, true);\n      document.removeEventListener(\"auxclick\", blockExternalAnchor, true);\n    };\n  }, []);\n\n  useEffect(() => {\n    const host = hostRef.current;\n    if (!host) return;\n    const onInput = () => markDirty();\n    host.addEventListener(\"input\", onInput, true);\n    host.addEventListener(\"change\", onInput, true);\n    host.addEventListener(\"paste\", onInput, true);\n    host.addEventListener(\"keydown\", onInput, true);\n    return () => {\n      host.removeEventListener(\"input\", onInput, true);\n      host.removeEventListener(\"change\", onInput, true);\n      host.removeEventListener(\"paste\", onInput, true);\n      host.removeEventListener(\"keydown\", onInput, true);\n    };\n  }, [markDirty, model]);\n\n  useEffect(() => {\n    const off = onMessage(async (message, respond) => {\n      if (message.type === \"worklazy:load-file\") {\n        try {\n          const bytes = normalizeBytes(message.bytes);\n          const nextFileName = message.fileName || fileNameRef.current;\n          const lower = nextFileName.toLowerCase();\n          let nextModel;\n          if (lower.endsWith(\".csv\") || message.mimeType === \"text/csv\") {\n            const text = new TextDecoder(\"utf-8\").decode(bytes);\n            nextModel = workbookFromCsv(text, nextFileName.replace(/\\.csv$/i, \"\") || \"Workbook1\");\n          } else if (isZip(bytes)) {\n            nextModel = Model.fromXlsx(bytes, nextFileName.replace(/\\.xlsx$/i, \"\") || \"Workbook1\", MODEL_LOCALE, MODEL_TIMEZONE, MODEL_LANGUAGE);\n          } else {\n            throw new Error(\"지원하지 않는 스프레드시트 형식입니다.\");\n          }\n          fileNameRef.current = nextFileName;\n          setFileName(nextFileName);\n          dirtyRef.current = false;\n          setModel(nextModel);\n          respond({ type: \"worklazy:loaded\", requestId: message.requestId, fileName: nextFileName, ok: true });\n        } catch (error) {\n          respond({ type: \"worklazy:loaded\", requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });\n        }\n        return;\n      }\n      if (message.type === \"worklazy:create-blank\") {\n        try {\n          const nextFileName = message.fileName || \"통합문서.xlsx\";\n          fileNameRef.current = nextFileName;\n          setFileName(nextFileName);\n          dirtyRef.current = false;\n          setModel(new Model(\"Workbook1\", MODEL_LOCALE, MODEL_TIMEZONE, MODEL_LANGUAGE));\n          respond({ type: \"worklazy:loaded\", requestId: message.requestId, ok: true });\n        } catch (error) {\n          respond({ type: \"worklazy:loaded\", requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });\n        }\n        return;\n      }\n      if (message.type === \"worklazy:export-request\") {\n        try {\n          if (!model) throw new Error(\"편집기가 준비되지 않았습니다.\");\n          const output = model.toXlsx();\n          const bytes = normalizeBytes(output);\n          if (!isZip(bytes)) throw new Error(\"XLSX 내보내기 결과가 올바르지 않습니다.\");\n          const transfer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength\n            ? bytes.buffer\n            : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);\n          respond(\n            { type: \"worklazy:export-result\", requestId: message.requestId, fileName: fileNameRef.current, mimeType: \"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\", bytes: transfer },\n            [transfer],\n          );\n        } catch (error) {\n          respond({ type: \"worklazy:export-result\", requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });\n        }\n      }\n    });\n    return off;\n  }, [model]);\n\n  return (\n    <div className=\"sheet-host\" ref={hostRef}>\n      {model ? <IronCalc model={model} /> : null}\n    </div>\n  );\n}\n\ncreateRoot(document.getElementById(\"root\")).render(<App />);\n",
  "sheet/src/styles.css": "@font-face {\n  font-family: \"NanumGothic\";\n  src: url(\"/vendor/fonts/nanumgothic/NanumGothic-Regular.ttf\") format(\"truetype\");\n  font-weight: 400;\n  font-style: normal;\n  font-display: swap;\n}\n\nhtml,\nbody,\n#root {\n  margin: 0;\n  width: 100%;\n  height: 100%;\n  overflow: hidden;\n}\n\nbody,\n.ic-root,\n.ic-widget,\n.ic-root * {\n  font-family: \"NanumGothic\", \"Malgun Gothic\", Apple SD Gothic Neo, sans-serif;\n}\n\n#root {\n  display: flex;\n  flex-direction: column;\n  min-width: 0;\n}\n\n.sheet-host {\n  flex: 1;\n  min-height: 0;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  overflow: hidden;\n}\n\n.sheet-host > * {\n  flex: 1;\n  min-height: 0;\n  min-width: 0;\n}\n\n@media (max-width: 640px) {\n  html,\n  body,\n  #root {\n    overflow-x: hidden;\n  }\n\n  .ic-toolbar {\n    flex-wrap: wrap;\n    max-width: 100vw;\n  }\n}\n"
};

const buildWorkspacePackage = {
  name: "office-fast-build-workspace",
  private: true,
  type: "module",
  dependencies: {
    "@docx-editor.dev/core": "2.46.0",
    "@docx-editor.dev/i18n": "2.46.0",
    "@docx-editor.dev/react": "2.46.0",
    "@ironcalc/workbook": "0.9.1",
    "@ironcalc/wasm-xlsx": "0.9.1",
    "i18next": "26.4.2",
    "lucide-react": "1.49.0",
    "react": "19.0.0",
    "react-dom": "19.0.0",
    "react-i18next": "17.0.15",
  },
  devDependencies: {
    "@vitejs/plugin-react": "5.0.4",
    vite: "7.1.12",
  },
};

const forbiddenCommercialPackages = [
  "@docx-editor.dev/telemetry",
  "@docx-editor.dev/pro",
  "@docx-editor.dev/conversion",
];

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writeWorkspaceSources() {
  await fs.mkdir(workspace, { recursive: true });
  for (const dir of ["docx", "sheet"]) {
    await fs.rm(path.join(workspace, dir), { recursive: true, force: true });
    await fs.mkdir(path.join(workspace, dir), { recursive: true });
  }
  await fs.writeFile(path.join(workspace, "package.json"), `${JSON.stringify(buildWorkspacePackage, null, 2)}\n`, "utf8");
  for (const [relative, content] of Object.entries(EMBEDDED_SOURCES)) {
    const target = path.join(workspace, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, "utf8");
  }
}

async function verifyInstalledDependencies() {
  const docxScope = path.join(workspace, "node_modules", "@docx-editor.dev");
  const installed = await fs.readdir(docxScope);
  const allowed = new Set(["core", "i18n", "react"]);
  for (const entry of installed) {
    if (!allowed.has(entry)) throw new Error(`Forbidden @docx-editor.dev package installed: ${entry}`);
  }
  for (const name of forbiddenCommercialPackages) {
    const packagePath = path.join(workspace, "node_modules", ...name.split("/"));
    const exists = await fs.stat(packagePath).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    if (exists) throw new Error(`Forbidden commercial package installed: ${name}`);
  }
  const expected = {
    "@docx-editor.dev/core": "2.46.0",
    "@docx-editor.dev/i18n": "2.46.0",
    "@docx-editor.dev/react": "2.46.0",
    "@ironcalc/workbook": "0.9.1",
    "@ironcalc/wasm-xlsx": "0.9.1",
    react: "19.0.0",
    "react-dom": "19.0.0",
  };
  const installedVersions = {};
  for (const [name, expectedVersion] of Object.entries(expected)) {
    const packageJson = JSON.parse(await fs.readFile(path.join(workspace, "node_modules", name, "package.json"), "utf8"));
    if (packageJson.version !== expectedVersion) {
      throw new Error(`Unexpected ${name} version: ${packageJson.version} (expected ${expectedVersion})`);
    }
    installedVersions[name] = packageJson.version;
  }
  return installedVersions;
}

function runVite(config) {
  const viteBin = path.join(workspace, "node_modules", "vite", "bin", "vite.js");
  execFileSync(process.execPath, [viteBin, "build", "--config", config], { cwd: workspace, stdio: "inherit" });
}

async function collectFiles(root) {
  const files = {};
  const visit = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Office-fast output contains a symbolic link: ${absolute}`);
      if (entry.isDirectory()) {
        await visit(absolute);
        continue;
      }
      if (!entry.isFile()) throw new Error(`Office-fast output contains an unsupported entry: ${absolute}`);
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      if (!isSafeRelativePath(relative)) throw new Error(`Office-fast output path is unsafe: ${relative}`);
      if (isForbiddenVendorArtifact(relative)) throw new Error(`Office-fast output contains a forbidden service worker/manifest file: ${relative}`);
      const bytes = await fs.readFile(absolute);
      files[relative] = { bytes: bytes.byteLength, sha256: sha256(bytes) };
    }
  };
  await visit(root);
  return Object.fromEntries(Object.entries(files).sort(([left], [right]) => left.localeCompare(right)));
}

async function main() {
  const updateManifest = process.argv.includes("--update-manifest");
  const force = process.argv.includes("--force");
  if (!updateManifest && !force) {
    const existingManifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    validateOfficeFastManifest(existingManifest);
    const existingResult = await validateOfficeFastDirectory(destination, existingManifest).catch(() => null);
    if (existingResult) {
      console.log(`Office-fast ${version} already verified (${existingResult.fileCount} files, ${existingResult.totalBytes} bytes, max ${existingResult.maxFileBytes} bytes).`);
      return;
    }
  }
  await writeWorkspaceSources();
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"], { cwd: workspace, stdio: "inherit" });
  const packageVersions = await verifyInstalledDependencies();

  runVite("docx/vite.config.mjs");
  runVite("sheet/vite.config.mjs");

  const distRoot = path.join(workspace, "dist");
  const stagedFiles = await collectFiles(distRoot);

  const builtManifest = {
    schema: 1,
    version,
    outputDir: `public/vendor/office-fast/${version}`,
    buildWorkspace: ".cache/office-fast/build-workspace",
    maxFileBytes: 20 * 1024 * 1024,
    engines: ["docx", "sheet"],
    packages: {
      "docx": {
        "@docx-editor.dev/core": packageVersions["@docx-editor.dev/core"],
        "@docx-editor.dev/react": packageVersions["@docx-editor.dev/react"],
        "@docx-editor.dev/i18n": packageVersions["@docx-editor.dev/i18n"],
        react: packageVersions.react,
        "react-dom": packageVersions["react-dom"],
      },
      "sheet": {
        "@ironcalc/workbook": packageVersions["@ironcalc/workbook"],
        "@ironcalc/wasm-xlsx": packageVersions["@ironcalc/wasm-xlsx"],
        react: packageVersions.react,
        "react-dom": packageVersions["react-dom"],
      },
    },
    files: stagedFiles,
  };
  const manifest = updateManifest
    ? builtManifest
    : JSON.parse(await fs.readFile(manifestPath, "utf8"));
  validateOfficeFastManifest(manifest);
  const stagedResult = await validateOfficeFastDirectory(distRoot, manifest);

  await fs.mkdir(outputRoot, { recursive: true });
  const stageRoot = await fs.mkdtemp(path.join(outputRoot, ".office-fast-stage-"));
  try {
    const tree = path.join(stageRoot, "tree");
    await fs.rename(distRoot, tree);
    const backup = path.join(stageRoot, "previous");
    const hadPrevious = await fs.stat(destination).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    try {
      if (hadPrevious) await fs.rename(destination, backup);
      await fs.rename(tree, destination);
    } catch (error) {
      if (hadPrevious) {
        await fs.rm(destination, { recursive: true, force: true });
        await fs.rename(backup, destination);
      }
      throw error;
    }
    const finalResult = await validateOfficeFastDirectory(destination, manifest);
    if (updateManifest) {
      await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    }
    console.log(`Office-fast ${version} verified and vendored (${finalResult.fileCount} files, ${finalResult.totalBytes} bytes, max ${finalResult.maxFileBytes} bytes).`);
    if (stagedResult.totalBytes !== finalResult.totalBytes) throw new Error("Staged and installed Office-fast byte totals differ");
  } finally {
    await fs.rm(stageRoot, { recursive: true, force: true });
  }
}

await main();

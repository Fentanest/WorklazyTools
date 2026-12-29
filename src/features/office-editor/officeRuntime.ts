import { OFFICE_ASSET_VERSION, OFFICE_CORE_ASSETS } from "./officeAssets";

interface OfficeModule {
  canvas: HTMLCanvasElement;
  uno_scripts: string[];
  locateFile: (path: string, prefix: string) => string;
  mainScriptUrlOrBlob: Blob;
  preRun?: Array<() => void>;
  uno_main?: Promise<MessagePort>;
}

interface OfficeFileSystem {
  mkdir(path: string): void;
  writeFile(path: string, bytes: Uint8Array): void;
  readFile(path: string): Uint8Array;
  unlink(path: string): void;
}

declare global {
  var Module: OfficeModule;
}

export interface OfficeRuntime {
  open(file: File): Promise<void>;
  save(): Promise<{ bytes: Uint8Array; fileName: string }>;
  convertToPdf(file: File): Promise<{ bytes: Uint8Array; fileName: string }>;
  convertLegacySpreadsheet(file: File): Promise<{ bytes: Uint8Array; fileName: string }>;
}

export async function launchOfficeRuntime(
  canvas: HTMLCanvasElement,
  assetBaseUrl: string,
  editorFontNames: readonly string[] = [],
): Promise<OfficeRuntime> {
  const editorFonts = await Promise.all(editorFontNames.map(async (name) => {
    const response = await fetch(new URL(name, assetBaseUrl));
    if (!response.ok) throw new Error("asset-download-failed");
    return { name, bytes: new Uint8Array(await response.arrayBuffer()) };
  }));
  const cachedChunkedUrls = await resolveCachedChunkedUrls(assetBaseUrl);
  const revokeCachedChunkedUrls = () => {
    for (const url of cachedChunkedUrls.values()) URL.revokeObjectURL(url);
    cachedChunkedUrls.clear();
  };
  const mainScriptUrlOrBlob = new Blob(
    [`importScripts('${new URL("soffice.js", assetBaseUrl).href}');`],
    { type: "text/javascript" },
  );
  globalThis.Module = {
    canvas,
    uno_scripts: [
      new URL("zeta.js", assetBaseUrl).href,
      new URL("office_thread.js", assetBaseUrl).href,
    ],
    locateFile: (path) => cachedChunkedUrls.get(path) ?? new URL(path, assetBaseUrl).href,
    mainScriptUrlOrBlob,
    ...(editorFonts.length ? { preRun: [() => installEditorFonts(editorFonts)] } : {}),
  };

  let port: MessagePort | undefined;
  try {
    await loadClassicScript(new URL("soffice.js", assetBaseUrl).href);
    port = await Promise.race([
      globalThis.Module.uno_main,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("office-operation-timeout")), 30000))
    ]);
    if (!port) throw new Error("office-start-failed");
  } catch (error) {
    revokeCachedChunkedUrls();
    throw error;
  }
  const waiters = new Map<string, Array<{ resolve: () => void; reject: (reason: Error) => void }>>();
  const received = new Set<string>();
  const waitFor = (command: string, timeoutMs = 90_000) => new Promise<void>((resolve, reject) => {
    if (received.delete(command)) { resolve(); return; }
    const waiter = { resolve, reject };
    waiters.set(command, [...(waiters.get(command) ?? []), waiter]);
    window.setTimeout(() => {
      const remaining = (waiters.get(command) ?? []).filter((candidate) => candidate !== waiter);
      if (remaining.length) waiters.set(command, remaining);
      else waiters.delete(command);
      reject(new Error("office-operation-timeout"));
    }, timeoutMs);
  });
  port.onmessage = (event) => {
    const command = String(event.data?.cmd ?? "");
    const callbacks = waiters.get(command) ?? [];
    waiters.delete(command);
    if (callbacks.length) callbacks.forEach((callback) => callback.resolve());
    else received.add(command);
    if (command === "open-failed" || command === "save-failed" || command === "convert-failed") {
      const expected = command === "open-failed" ? "opened" : command === "save-failed" ? "saved" : "converted";
      const failures = waiters.get(expected) ?? [];
      waiters.delete(expected);
      failures.forEach((callback) => callback.reject(new Error(command)));
    }
  };
  try {
    await waitFor("ready");
  } finally {
    revokeCachedChunkedUrls();
  }
  let fileName = "document.odt";
  let spreadsheetConversionSequence = 0;

  return {
    async open(file) {
      fileName = safeFileName(file.name);
      const fileSystem = (globalThis as typeof globalThis & { FS: OfficeFileSystem }).FS;
      try { fileSystem.mkdir("/tmp/office"); } catch { /* 이미 준비된 폴더입니다. */ }
      fileSystem.writeFile(`/tmp/office/${fileName}`, new Uint8Array(await file.arrayBuffer()));
      const opened = waitFor("opened");
      port.postMessage({ cmd: "open", filename: fileName });
      await opened;
    },
    async save() {
      const saved = waitFor("saved");
      port.postMessage({ cmd: "save" });
      await saved;
      const fileSystem = (globalThis as typeof globalThis & { FS: OfficeFileSystem }).FS;
      const bytes = fileSystem.readFile(`/tmp/office/${fileName}`).slice();
      if (!isPlausibleOfficeFile(bytes)) throw new Error("office-save-verification-failed");
      return { bytes, fileName };
    },
    async convertToPdf(file) {
      const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
      if (!["doc", "docx", "odt", "xls", "xlsx", "ods", "ppt", "pptx", "odp"].includes(extension)) throw new Error("unsupported-office-format");
      spreadsheetConversionSequence += 1;
      const inputName = `pdf-input-${spreadsheetConversionSequence}.${extension}`;
      const outputName = `pdf-output-${spreadsheetConversionSequence}.pdf`;
      const fileSystem = (globalThis as typeof globalThis & { FS: OfficeFileSystem }).FS;
      try { fileSystem.mkdir("/tmp/office"); } catch { /* Existing directory. */ }
      fileSystem.writeFile(`/tmp/office/${inputName}`, new Uint8Array(await file.arrayBuffer()));
      try {
        const converted = waitFor("converted", 120_000);
        port.postMessage({ cmd: "convert-pdf", filename: inputName, output: outputName });
        await converted;
        const bytes = fileSystem.readFile(`/tmp/office/${outputName}`).slice();
        if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") throw new Error("office-convert-verification-failed");
        return { bytes, fileName: file.name.replace(/\.[^.]+$/, "") + ".pdf" };
      } finally {
        try { fileSystem.unlink(`/tmp/office/${inputName}`); } catch { /* Input already removed. */ }
        try { fileSystem.unlink(`/tmp/office/${outputName}`); } catch { /* No output on failure. */ }
      }
    },
    async convertLegacySpreadsheet(file) {
      spreadsheetConversionSequence += 1;
      const inputName = `input-${spreadsheetConversionSequence}.xls`;
      const outputName = `output-${spreadsheetConversionSequence}.xlsx`;
      const inputPath = `/tmp/office/${inputName}`;
      const outputPath = `/tmp/office/${outputName}`;
      const fileSystem = (globalThis as typeof globalThis & { FS: OfficeFileSystem }).FS;
      try { fileSystem.mkdir("/tmp/office"); } catch { /* 이미 준비된 폴더입니다. */ }
      fileSystem.writeFile(inputPath, new Uint8Array(await file.arrayBuffer()));
      try {
        const converted = waitFor("converted", 120_000);
        port.postMessage({ cmd: "convert-xls", filename: inputName, output: outputName });
        await converted;
        const bytes = fileSystem.readFile(outputPath).slice();
        if (!isPlausibleOfficeFile(bytes) || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error("office-convert-verification-failed");
        return { bytes, fileName: outputName };
      } finally {
        try { fileSystem.unlink(inputPath); } catch { /* 이미 정리된 입력 파일입니다. */ }
        try { fileSystem.unlink(outputPath); } catch { /* 변환에 실패하면 출력 파일이 없을 수 있습니다. */ }
      }
    },
  };
}

async function resolveCachedChunkedUrls(assetBaseUrl: string) {
  const urls = new Map<string, string>();
  if (navigator.serviceWorker?.controller || !("caches" in window)) return urls;
  const cache = await caches.open(`worklazy-office-${OFFICE_ASSET_VERSION}`);
  for (const asset of OFFICE_CORE_ASSETS) {
    if (!("chunked" in asset) || !asset.chunked) continue;
    const response = await cache.match(new URL(asset.name, assetBaseUrl).href);
    if (!response) throw new Error("asset-download-failed");
    urls.set(asset.name, URL.createObjectURL(await response.blob()));
  }
  return urls;
}

function installEditorFonts(fonts: Array<{ name: string; bytes: Uint8Array }>) {
  const fileSystem = (globalThis as typeof globalThis & { FS: OfficeFileSystem }).FS;
  for (const directory of ["/usr", "/usr/share", "/usr/share/fonts"]) {
    try { fileSystem.mkdir(directory); } catch { /* 이미 준비된 폴더입니다. */ }
  }
  for (const font of fonts) fileSystem.writeFile(`/usr/share/fonts/${safeFileName(font.name)}`, font.bytes);
}

function loadClassicScript(url: string) {
  return new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.async = true;
    let timer = setTimeout(() => reject(new Error("office-operation-timeout")), 30000);
    script.onload = () => { clearTimeout(timer); resolve(); };
    script.onerror = () => { clearTimeout(timer); reject(new Error("office-start-failed")); };
    document.body.appendChild(script);
  });
}

function safeFileName(value: string) {
  const cleaned = value.replace(/[\\/:*?"<>|%#\u0000-\u001f]/g, "_").trim();
  return cleaned || "document.odt";
}

function isPlausibleOfficeFile(bytes: Uint8Array) {
  if (bytes.byteLength < 512) return false;
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const compound = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  return zip || compound;
}

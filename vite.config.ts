import { verifiedRuntimeWasmPlugin } from "./src/features/image-studio/bgRemoval/verified-runtime-vite.mjs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { moduleAttributionPlugin } from "./scripts/bundle-output-metadata.mjs";
import { VIDEO_STUDIO_PUBLIC, COMPARISON_PORT_PUBLIC, IMAGE_EDITOR_ENGINE } from "./src/app/publicServiceConfig.mjs";
import { productBannerRuntimePlugin } from "./scripts/product-banner-runtime.mjs";
import { computeRouteIsoDateMap } from "./scripts/route-last-modified.mjs";

const configuredBase = process.env.VITE_BASE_PATH || "/";
const base = `${configuredBase.startsWith("/") ? "" : "/"}${configuredBase.replace(/\/$/, "")}/`;
const moduleAttributionOutput = process.env.BUNDLE_MODULE_ATTRIBUTION_OUTPUT;
const bundleSourceRoot = process.env.BUNDLE_SOURCE_ROOT ? path.resolve(process.env.BUNDLE_SOURCE_ROOT) : undefined;

const projectRoot = fileURLToPath(new URL(".", import.meta.url));
const normalizePath = (filePath: string): string => path.resolve(filePath).split(path.sep).join("/");
const VIRTUAL_RHWP_WASM_PARTS_URL_ID = "\0worklazy:rhwp-wasm-parts-url";
const VIRTUAL_RHWP_CORE_ID = "\0worklazy:rhwp-core-wrapper";

function rhwpChunkedWasmPlugin(): Plugin {
  const packageJson = JSON.parse(readFileSync(path.join(projectRoot, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
  const rhwpVersion = packageJson.dependencies?.["@rhwp/core"];
  if (!rhwpVersion) throw new Error("@rhwp/core 버전을 package.json에서 읽을 수 없습니다.");
  const partsManifestUrl = `${base}vendor/rhwp-studio/${rhwpVersion}/wasm/rhwp_bg.wasm.parts.json`;
  const coreRhwpJsPath = normalizePath(path.join(projectRoot, "node_modules", "@rhwp", "core", "rhwp.js"));
  const chunkedLoaderPath = normalizePath(path.join(projectRoot, "src", "lib", "chunkedAssetLoader.ts"));
  const defaultWasmLoader = `    if (module_or_path === undefined) {
        module_or_path = new URL('rhwp_bg.wasm', import.meta.url);
    }`;

  return {
    name: "worklazy:rhwp-chunked-wasm",
    enforce: "pre",
    resolveId(source, importer) {
      if (source === "@rhwp/core/rhwp_bg.wasm?url") return VIRTUAL_RHWP_WASM_PARTS_URL_ID;
      if (source === "@rhwp/core" && importer !== VIRTUAL_RHWP_CORE_ID) return VIRTUAL_RHWP_CORE_ID;
      return null;
    },
    load(id) {
      if (id === coreRhwpJsPath || id.startsWith(`${coreRhwpJsPath}?`)) {
        const raw = readFileSync(coreRhwpJsPath, "utf8");
        const matches = raw.split(defaultWasmLoader).length - 1;
        if (matches !== 1) throw new Error(`@rhwp/core/rhwp.js의 기본 WASM 로더 매칭이 ${matches}회입니다(정확히 1회 필요).`);
        return raw.replace(defaultWasmLoader, `    if (module_or_path === undefined) {\n        throw new Error("rhwp WASM bytes are required");\n    }`);
      }
      if (id === VIRTUAL_RHWP_WASM_PARTS_URL_ID) return `export default ${JSON.stringify(partsManifestUrl)};`;
      if (id !== VIRTUAL_RHWP_CORE_ID) return null;
      return `export * from ${JSON.stringify(coreRhwpJsPath)};
import rawInit from ${JSON.stringify(coreRhwpJsPath)};
import { fetchChunkedAssetBytes } from ${JSON.stringify(chunkedLoaderPath)};

function resolvePartsUrl(target) {
  const loc = globalThis.location;
  if (loc && typeof loc.origin === "string" && loc.origin !== "null" && target.startsWith("/")) {
    return new URL(target, loc.origin).href;
  }
  return new URL(target, loc?.href).href;
}

export default async function initRhwp(moduleOrPath) {
  let target = moduleOrPath;
  if (target && typeof target === "object" && Object.getPrototypeOf(target) === Object.prototype && "module_or_path" in target) {
    target = target.module_or_path;
  }
  if (typeof target === "string" && target.endsWith(".parts.json")) {
    const { bytes } = await fetchChunkedAssetBytes(resolvePartsUrl(target));
    return rawInit({ module_or_path: bytes });
  }
  return rawInit(moduleOrPath);
}
`;
    },
  };
}

const browserNodePolyfills = () => nodePolyfills({
  globals: {
    Buffer: true,
    global: true,
    process: true,
  },
  protocolImports: true,
  exclude: ["vm"],
});


export default defineConfig({
  base,
  define: { __IMAGE_EDITOR_ENGINE__: JSON.stringify(IMAGE_EDITOR_ENGINE), __VIDEO_STUDIO_PUBLIC__: JSON.stringify(VIDEO_STUDIO_PUBLIC), __COMPARISON_PORT_PUBLIC__: JSON.stringify(COMPARISON_PORT_PUBLIC), __ROUTE_LAST_MODIFIED__: JSON.stringify(computeRouteIsoDateMap(bundleSourceRoot ?? fileURLToPath(new URL(".", import.meta.url)))) },
  plugins: [
    rhwpChunkedWasmPlugin(),
    productBannerRuntimePlugin(),
    react(),
    tailwindcss(),
    browserNodePolyfills(),
    ...(moduleAttributionOutput ? [moduleAttributionPlugin(path.resolve(moduleAttributionOutput))] : []),
  ],
  resolve: {
    alias: {
      "@": bundleSourceRoot ? path.join(bundleSourceRoot, "src") : fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  // Pre-bundle module-worker dependencies up front in dev so cold-cache runs do
  // not discover them mid-conversion and trigger an HMR full reload.
  optimizeDeps: {
    include: ["pptxgenjs", "pdfjs-dist", "tesseract.js", "exifreader"],
    exclude: ["@rhwp/core"],
  },
  worker: {
    plugins: () => [rhwpChunkedWasmPlugin(), browserNodePolyfills(), verifiedRuntimeWasmPlugin()],
    rollupOptions: {
      output: {
        // PptxGenJS has optional Node-only dynamic imports. Keep browser workers
        // as single IIFE bundles, including Vite's empty browser shims.
        inlineDynamicImports: true,
        entryFileNames: (chunk) => chunk.facadeModuleId?.includes("/features/video-studio/")
          ? "tools/video-studio/workers/[name]-[hash].js"
          : "assets/[name]-[hash].js",
      },
    },
  },
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
  preview: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
});

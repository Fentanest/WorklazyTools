import { verifiedRuntimeWasmPlugin } from "./src/features/image-studio/bgRemoval/verified-runtime-vite.mjs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { moduleAttributionPlugin } from "./scripts/bundle-output-metadata.mjs";
import { VIDEO_STUDIO_PUBLIC, COMPARISON_PORT_PUBLIC, IMAGE_EDITOR_ENGINE } from "./src/app/publicServiceConfig.mjs";
import { productBannerRuntimePlugin } from "./scripts/product-banner-runtime.mjs";
import { computeRouteIsoDateMap } from "./scripts/route-last-modified.mjs";

const configuredBase = process.env.VITE_BASE_PATH || "/";
const base = `${configuredBase.startsWith("/") ? "" : "/"}${configuredBase.replace(/\/$/, "")}/`;
const moduleAttributionOutput = process.env.BUNDLE_MODULE_ATTRIBUTION_OUTPUT;
const bundleSourceRoot = process.env.BUNDLE_SOURCE_ROOT ? path.resolve(process.env.BUNDLE_SOURCE_ROOT) : undefined;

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
    include: ["pptxgenjs", "@rhwp/core", "pdfjs-dist", "tesseract.js", "exifreader"],
  },
  worker: {
    plugins: () => [browserNodePolyfills(), verifiedRuntimeWasmPlugin()],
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

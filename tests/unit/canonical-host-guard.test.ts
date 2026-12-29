import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { BrowserRouter } from "react-router-dom";

import {
  CANONICAL_PRODUCTION_HOST,
  isCanonicalProductionHost,
  isLocalQaHost,
  isThirdPartyBlockedForHost,
} from "../../src/components/localQa.ts";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("third-party suppliers are allowed only on the canonical production host or opted-in loopback QA", () => {
  assert.equal(CANONICAL_PRODUCTION_HOST, "worklazy.net");
  assert.equal(isCanonicalProductionHost("worklazy.net"), true);
  assert.equal(isCanonicalProductionHost("WORKLAZY.NET"), true);
  assert.equal(isCanonicalProductionHost(" worklazy.net "), true);
  for (const host of ["worklazytools.pages.dev", "preview.worklazytools.pages.dev", "evil.example", "www.worklazy.net"]) {
    assert.equal(isCanonicalProductionHost(host), false, host);
    assert.equal(isThirdPartyBlockedForHost(host), true, host);
    assert.equal(isThirdPartyBlockedForHost(host, { mockProviders: true }), true, host);
  }
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
    assert.equal(isLocalQaHost(host), true, host);
    assert.equal(isThirdPartyBlockedForHost(host, { mockProviders: false }), true, host);
    assert.equal(isThirdPartyBlockedForHost(host, { mockProviders: true }), false, host);
  }
  assert.equal(isThirdPartyBlockedForHost("worklazy.net"), false);
  assert.equal(isThirdPartyBlockedForHost("worklazy.net", { localQaBuild: true }), true);
});

test("production bundles load AdSense, analytics and Coupang only on worklazy.net", async () => {
  const bundleDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-canonical-host-guard-"));
  const savedEnvironment = new Map(
    ["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  try {
    await fs.symlink(path.join(repositoryRoot, "node_modules"), path.join(bundleDirectory, "node_modules"), "dir");
    await build({
      entryPoints: {
        adsense: path.join(repositoryRoot, "src/components/AdSenseLoader.tsx"),
        analytics: path.join(repositoryRoot, "src/components/AnalyticsLoader.tsx"),
        coupang: path.join(repositoryRoot, "src/components/CoupangBanner.tsx"),
      },
      outdir: bundleDirectory,
      bundle: true,
      platform: "node",
      format: "esm",
      jsx: "automatic",
      packages: "external",
      define: {
        "import.meta.env.PROD": "true",
        "import.meta.env.BASE_URL": '"/"',
        "import.meta.env.VITE_LOCAL_QA": '"0"',
        "import.meta.env.VITE_SITE_URL": '"https://worklazy.net/"',
      },
      logLevel: "silent",
    });
    const { AdSenseLoader } = await import(pathToFileURL(path.join(bundleDirectory, "adsense.js")).href);
    const { AnalyticsLoader } = await import(pathToFileURL(path.join(bundleDirectory, "analytics.js")).href);
    const { CoupangBanner } = await import(pathToFileURL(path.join(bundleDirectory, "coupang.js")).href);

    for (const [host, expected] of [
      ["worklazy.net", 1],
      ["worklazytools.pages.dev", 0],
      ["preview.worklazytools.pages.dev", 0],
      ["evil.example", 0],
    ]) {
      const dom = new JSDOM('<!doctype html><html lang="ko"><head></head><body><div id="root"></div></body></html>', {
        url: `https://${host}/ko/tools/text-tools/`,
      });
      dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
      Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
      Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
      const root = createRoot(dom.window.document.getElementById("root"));
      try {
        await act(async () => root.render(
          React.createElement(BrowserRouter, null,
            React.createElement(React.Fragment, null,
              React.createElement(AdSenseLoader, { ready: true }),
              React.createElement(AnalyticsLoader, { ready: true }),
              React.createElement(CoupangBanner, { routeKey: "/tools/text-tools" }),
            ),
          ),
        ));
        const document = dom.window.document;
        assert.equal(document.querySelectorAll("script[data-worklazy-adsense]").length, expected, `${host}: AdSense script`);
        assert.equal(document.querySelectorAll("script[data-worklazy-google-analytics]").length, expected, `${host}: Google Analytics script`);
        assert.equal(document.querySelectorAll("script[data-worklazy-naver-analytics]").length, expected, `${host}: Naver Analytics script`);
        assert.equal(document.querySelectorAll("iframe").length, expected, `${host}: Coupang iframe`);
      } finally {
        await act(async () => root.unmount());
        dom.window.close();
      }
    }
  } finally {
    for (const [key, descriptor] of savedEnvironment) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await fs.rm(bundleDirectory, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import test from "node:test";

import { downloadBlob } from "../../src/utils/blobDownload.ts";

test("downloadBlob creates an anchor, clicks it, cleans up DOM and revokes after default delay", () => {
  const created: Blob[] = [];
  const revoked: string[] = [];
  const timers: Array<{ callback: () => void; delay: number | undefined }> = [];
  const appended: unknown[] = [];
  const removed: unknown[] = [];
  let clicks = 0;

  const anchor = {
    href: "",
    download: "",
    click() { clicks += 1; },
    remove() { removed.push(anchor); },
  };
  const body = {
    appendChild(node: unknown) { appended.push(node); return node; },
  };

  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const originalDocument = globalThis.document;
  const originalSetTimeout = globalThis.setTimeout;
  const blob = new Blob(["payload"]);

  URL.createObjectURL = (input: Blob) => {
    created.push(input);
    return "blob:test-url";
  };
  URL.revokeObjectURL = (url: string) => { revoked.push(url); };
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: (tag: string) => {
        assert.equal(tag, "a");
        return anchor;
      },
      body,
    },
  });
  globalThis.setTimeout = ((callback: () => void, delay?: number) => {
    timers.push({ callback, delay });
    return 0 as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;

  try {
    downloadBlob(blob, "report.pdf");

    assert.deepEqual(created, [blob]);
    assert.equal(anchor.href, "blob:test-url");
    assert.equal(anchor.download, "report.pdf");
    assert.deepEqual(appended, [anchor]);
    assert.equal(clicks, 1);
    assert.deepEqual(removed, [anchor]);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 15_000);
    assert.deepEqual(revoked, []);

    timers[0].callback();
    assert.deepEqual(revoked, ["blob:test-url"]);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: originalDocument,
    });
    globalThis.setTimeout = originalSetTimeout;
  }
});

test("downloadBlob honors a custom revoke delay", () => {
  const timers: Array<{ callback: () => void; delay: number | undefined }> = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const originalDocument = globalThis.document;
  const originalSetTimeout = globalThis.setTimeout;
  const anchor = {
    href: "",
    download: "",
    click() {},
    remove() {},
  };

  URL.createObjectURL = () => "blob:custom-url";
  URL.revokeObjectURL = () => {};
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: () => anchor,
      body: { appendChild(node: unknown) { return node; } },
    },
  });
  globalThis.setTimeout = ((callback: () => void, delay?: number) => {
    timers.push({ callback, delay });
    return 0 as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;

  try {
    downloadBlob(new Blob(["x"]), "x.txt", 250);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 250);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: originalDocument,
    });
    globalThis.setTimeout = originalSetTimeout;
  }
});

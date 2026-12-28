import assert from "node:assert/strict";
import test from "node:test";

import { createRhwpInitializer } from "../../src/utils/rhwpInit.ts";

test("재시도: 비동기 실패 후 다음 호출이 initFn을 다시 실행해 성공한다", async () => {
  let calls = 0;
  const init = createRhwpInitializer(async () => {
    calls += 1;
    if (calls === 1) throw new Error("first failure");
  });

  await assert.rejects(init(), /first failure/);
  await init();
  assert.equal(calls, 2);
});

test("재시도: 동기 throw 후 다음 호출이 initFn을 다시 실행해 성공한다", async () => {
  let calls = 0;
  const init = createRhwpInitializer(() => {
    calls += 1;
    if (calls === 1) throw new Error("sync failure");
    return Promise.resolve();
  });

  await assert.rejects(init(), /sync failure/);
  await init();
  assert.equal(calls, 2);
});

test("동시 호출은 하나의 initFn 실행을 공유한다", async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const init = createRhwpInitializer(async () => {
    calls += 1;
    await gate;
  });

  const first = init();
  const second = init();
  const third = init();
  release();
  await Promise.all([first, second, third]);
  assert.equal(calls, 1);
});

test("성공한 초기화는 캐시된 Promise를 재사용한다", async () => {
  let calls = 0;
  const init = createRhwpInitializer(async () => {
    calls += 1;
  });

  await init();
  await init();
  await init();
  assert.equal(calls, 1);
});

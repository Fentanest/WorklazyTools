import assert from "node:assert/strict";
import test from "node:test";

import { clamp } from "../../src/utils/math.ts";

test("clamp returns values inside the range and clamps out-of-range values", () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-3, 0, 10), 0);
  assert.equal(clamp(14, 0, 10), 10);
  assert.equal(clamp(0, 0, 10), 0);
  assert.equal(clamp(10, 0, 10), 10);
  assert.equal(clamp(-8, -10, -2), -8);
  assert.equal(clamp(-20, -10, -2), -10);
  assert.equal(clamp(2.5, 0.5, 1.5), 1.5);
});

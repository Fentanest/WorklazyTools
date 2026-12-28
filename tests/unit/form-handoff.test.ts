import assert from "node:assert/strict";
import test from "node:test";

import {
  clearFormHandoff,
  consumeFormHandoff,
  FORM_HANDOFF_MAX_BYTES,
  FORM_HANDOFF_TTL_MS,
  isSafeNonNegativeInteger,
  isValidIsoDate,
  purgeExpiredFormHandoff,
  validatePayrollFormHandoffData,
  validateWorkFormHandoffData,
  writeFormHandoff,
} from "../../src/app/formHandoff.ts";

test("writes, consumes once, and does not consume for another target", () => {
  clearFormHandoff();
  const written = writeFormHandoff(
    {
      sourceTool: "tenure-calculator",
      targetTool: "payroll-calculator",
      data: { mode: "severance", annualLeavePay: 1_349_282, hireDate: "2026-01-01" },
    },
    1_000,
  );
  assert.equal(written, true);
  assert.equal(consumeFormHandoff("work-calculator", validateWorkFormHandoffData, 1_001), null);
  const consumed = consumeFormHandoff("payroll-calculator", validatePayrollFormHandoffData, 1_002);
  assert.deepEqual(consumed, {
    sourceTool: "tenure-calculator",
    targetTool: "payroll-calculator",
    createdAt: 1_000,
    data: { mode: "severance", annualLeavePay: 1_349_282, hireDate: "2026-01-01" },
  });
  assert.equal(consumeFormHandoff("payroll-calculator", validatePayrollFormHandoffData, 1_003), null);
});

test("expires at the 300,000ms boundary and on backward clock", () => {
  clearFormHandoff();
  assert.equal(
    writeFormHandoff({ sourceTool: "work-calculator", targetTool: "work-calculator", data: { mode: "leave" } }, 10_000),
    true,
  );
  assert.deepEqual(consumeFormHandoff("work-calculator", validateWorkFormHandoffData, 10_000 + 299_999)?.data, { mode: "leave" });

  assert.equal(
    writeFormHandoff({ sourceTool: "work-calculator", targetTool: "work-calculator", data: { mode: "leave" } }, 10_000),
    true,
  );
  assert.equal(consumeFormHandoff("work-calculator", validateWorkFormHandoffData, 10_000 + FORM_HANDOFF_TTL_MS), null);

  assert.equal(
    writeFormHandoff({ sourceTool: "work-calculator", targetTool: "work-calculator", data: { mode: "leave" } }, 10_000),
    true,
  );
  assert.equal(consumeFormHandoff("work-calculator", validateWorkFormHandoffData, 9_999), null);
  purgeExpiredFormHandoff(9_999);
  assert.equal(consumeFormHandoff("work-calculator", validateWorkFormHandoffData, 10_001), null);
});

test("rejects payloads over 8,192 UTF-8 bytes without overwriting the slot", () => {
  clearFormHandoff();
  assert.equal(
    writeFormHandoff({ sourceTool: "tenure-calculator", targetTool: "payroll-calculator", data: { mode: "net" } }, 5_000),
    true,
  );
  const oversized = { note: "가".repeat(2_800) };
  assert.equal(
    writeFormHandoff({ sourceTool: "tenure-calculator", targetTool: "payroll-calculator", data: oversized }, 5_000),
    false,
  );
  const consumed = consumeFormHandoff("payroll-calculator", validatePayrollFormHandoffData, 5_001);
  assert.deepEqual(consumed?.data, { mode: "net" });

  const base = JSON.stringify({
    version: 1,
    sourceTool: "tenure-calculator",
    targetTool: "payroll-calculator",
    createdAt: 7_000,
    data: { note: "" },
  });
  const exactFit = "a".repeat(FORM_HANDOFF_MAX_BYTES - new TextEncoder().encode(base).byteLength);
  assert.equal(
    writeFormHandoff({ sourceTool: "tenure-calculator", targetTool: "payroll-calculator", data: { note: exactFit } }, 7_000),
    true,
  );
  assert.equal(
    writeFormHandoff(
      { sourceTool: "tenure-calculator", targetTool: "payroll-calculator", data: { note: `${exactFit}a` } },
      7_000,
    ),
    false,
  );
  assert.deepEqual(
    consumeFormHandoff("payroll-calculator", (raw) => raw, 7_001)?.data,
    { note: exactFit },
  );
});

test("validators enforce field whitelist, date validity, and safe amounts", () => {
  clearFormHandoff();
  assert.equal(isValidIsoDate("2024-02-29"), true);
  assert.equal(isValidIsoDate("2026-02-29"), false);
  assert.equal(isValidIsoDate("2026-02-30"), false);
  assert.equal(isValidIsoDate("2026-1-01"), false);
  assert.equal(isValidIsoDate(20260101), false);
  assert.equal(isSafeNonNegativeInteger(0), true);
  assert.equal(isSafeNonNegativeInteger(1_349_282), true);
  assert.equal(isSafeNonNegativeInteger(-1), false);
  assert.equal(isSafeNonNegativeInteger(1.5), false);
  assert.equal(isSafeNonNegativeInteger(Number.MAX_SAFE_INTEGER + 1), false);
  assert.equal(isSafeNonNegativeInteger(Infinity), false);
  assert.equal(isSafeNonNegativeInteger("100"), false);

  assert.deepEqual(
    validatePayrollFormHandoffData({
      mode: "weekly",
      annualLeavePay: 0,
      hireDate: "2026-01-01",
      retirementDate: "2026-12-31",
    }),
    { mode: "weekly", annualLeavePay: 0, hireDate: "2026-01-01", retirementDate: "2026-12-31" },
  );
  assert.deepEqual(validatePayrollFormHandoffData({ mode: "net" }), { mode: "net" });
  assert.equal(validatePayrollFormHandoffData({ mode: "severance", companyName: "Acme" }), null);
  assert.equal(validatePayrollFormHandoffData({ companyName: "Acme" }), null);
  assert.equal(validatePayrollFormHandoffData({ hireDate: "2026-02-30" }), null);
  assert.equal(validatePayrollFormHandoffData({ mode: "severance", hireDate: "2026-02-30" }), null);
  assert.equal(validatePayrollFormHandoffData({ mode: "invalid" }), null);
  assert.equal(validatePayrollFormHandoffData({ mode: "net", annualLeavePay: -1 }), null);
  assert.equal(validatePayrollFormHandoffData({}), null);

  assert.deepEqual(
    validateWorkFormHandoffData({ mode: "business", hireDate: "2026-03-01", asOfDate: "2026-12-31" }),
    { mode: "business", hireDate: "2026-03-01", asOfDate: "2026-12-31" },
  );
  assert.deepEqual(validateWorkFormHandoffData({ mode: "leave" }), { mode: "leave" });
  assert.equal(validateWorkFormHandoffData({ mode: "leave", memo: "free text" }), null);
  assert.equal(validateWorkFormHandoffData({ asOfDate: "2026-02-30" }), null);
  assert.equal(validateWorkFormHandoffData({}), null);

  assert.equal(
    writeFormHandoff({ sourceTool: "tenure-calculator", targetTool: "payroll-calculator", data: { companyName: "Acme" } }, 1),
    true,
  );
  assert.equal(consumeFormHandoff("payroll-calculator", validatePayrollFormHandoffData, 2), null);
});

test("never touches sessionStorage or localStorage", () => {
  clearFormHandoff();
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ["sessionStorage", "localStorage"]) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      get() {
        throw new Error(`${key} must not be accessed`);
      },
    });
  }
  try {
    assert.equal(
      writeFormHandoff(
        { sourceTool: "tenure-calculator", targetTool: "work-calculator", data: { mode: "leave", hireDate: "2026-05-01" } },
        100,
      ),
      true,
    );
    assert.deepEqual(consumeFormHandoff("work-calculator", validateWorkFormHandoffData, 101)?.data, {
      mode: "leave",
      hireDate: "2026-05-01",
    });
    assert.equal(consumeFormHandoff("work-calculator", validateWorkFormHandoffData, 102), null);
  } finally {
    clearFormHandoff();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

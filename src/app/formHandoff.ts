export type FormHandoffSource = "tenure-calculator" | "work-calculator";
export type FormHandoffTarget = "payroll-calculator" | "work-calculator";
export type FormHandoffPrimitive = string | number | boolean;

export interface FormHandoffPayload<
  TData extends Record<string, FormHandoffPrimitive> = Record<string, FormHandoffPrimitive>,
> {
  version: 1;
  sourceTool: FormHandoffSource;
  targetTool: FormHandoffTarget;
  createdAt: number;
  data: TData;
}

export type FormHandoffValidator<TData extends Record<string, FormHandoffPrimitive>> = (
  raw: Record<string, FormHandoffPrimitive>,
  payload: FormHandoffPayload,
) => TData | null;

export const FORM_HANDOFF_MAX_BYTES = 8192;
export const FORM_HANDOFF_TTL_MS = 300_000;

const SOURCE_TOOLS: readonly FormHandoffSource[] = ["tenure-calculator", "work-calculator"];
const TARGET_TOOLS: readonly FormHandoffTarget[] = ["payroll-calculator", "work-calculator"];
const PAYROLL_MODES = ["weekly", "net", "severance"] as const;
const WORK_MODES = ["business", "leave"] as const;
const PAYROLL_FIELDS = new Set(["mode", "annualLeavePay", "hireDate", "retirementDate"]);
const WORK_FIELDS = new Set(["mode", "hireDate", "asOfDate"]);

let slot: FormHandoffPayload | null = null;
let slotTimer: ReturnType<typeof setTimeout> | undefined;

function clearSlot(): void {
  slot = null;
  if (slotTimer !== undefined) {
    clearTimeout(slotTimer);
    slotTimer = undefined;
  }
}

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(time)) return false;
  return new Date(time).toISOString().slice(0, 10) === value;
}

export function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPrimitiveValue(value: unknown): value is FormHandoffPrimitive {
  return typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
}

function isExpired(current: FormHandoffPayload, now: number): boolean {
  return now - current.createdAt >= FORM_HANDOFF_TTL_MS || now < current.createdAt;
}

export function validatePayrollFormHandoffData(
  raw: Record<string, FormHandoffPrimitive>,
): Record<string, FormHandoffPrimitive> | null {
  const result: Record<string, FormHandoffPrimitive> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!PAYROLL_FIELDS.has(key)) return null;
    if (key === "mode") {
      if (typeof value !== "string" || !(PAYROLL_MODES as readonly string[]).includes(value)) return null;
      result.mode = value;
    } else if (key === "annualLeavePay") {
      if (!isSafeNonNegativeInteger(value)) return null;
      result.annualLeavePay = value;
    } else if (key === "hireDate" || key === "retirementDate") {
      if (!isValidIsoDate(value)) return null;
      result[key] = value;
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

export function validateWorkFormHandoffData(
  raw: Record<string, FormHandoffPrimitive>,
): Record<string, FormHandoffPrimitive> | null {
  const result: Record<string, FormHandoffPrimitive> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!WORK_FIELDS.has(key)) return null;
    if (key === "mode") {
      if (typeof value !== "string" || !(WORK_MODES as readonly string[]).includes(value)) return null;
      result.mode = value;
    } else if (key === "hireDate" || key === "asOfDate") {
      if (!isValidIsoDate(value)) return null;
      result[key] = value;
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

export function writeFormHandoff(
  input: {
    sourceTool: FormHandoffSource;
    targetTool: FormHandoffTarget;
    data: Record<string, FormHandoffPrimitive>;
  },
  now = Date.now(),
): boolean {
  if (!SOURCE_TOOLS.includes(input.sourceTool) || !TARGET_TOOLS.includes(input.targetTool)) return false;
  if (!input.data || typeof input.data !== "object" || Array.isArray(input.data)) return false;
  for (const value of Object.values(input.data)) {
    if (!isPrimitiveValue(value)) return false;
  }
  const payload: FormHandoffPayload = {
    version: 1,
    sourceTool: input.sourceTool,
    targetTool: input.targetTool,
    createdAt: now,
    data: { ...input.data },
  };
  const serialized = JSON.stringify(payload);
  if (new TextEncoder().encode(serialized).byteLength > FORM_HANDOFF_MAX_BYTES) return false;
  clearSlot();
  slot = payload;
  slotTimer = setTimeout(() => {
    if (slot === payload) clearSlot();
  }, FORM_HANDOFF_TTL_MS);
  slotTimer.unref?.();
  return true;
}

export function consumeFormHandoff<TData extends Record<string, FormHandoffPrimitive>>(
  targetTool: FormHandoffTarget,
  validator: FormHandoffValidator<TData>,
  now = Date.now(),
): { sourceTool: FormHandoffSource; targetTool: FormHandoffTarget; createdAt: number; data: TData } | null {
  const current = slot;
  if (!current) return null;
  if (isExpired(current, now)) {
    clearSlot();
    return null;
  }
  if (current.targetTool !== targetTool) return null;
  clearSlot();
  const data = validator(current.data, current);
  if (data === null) return null;
  return { sourceTool: current.sourceTool, targetTool: current.targetTool, createdAt: current.createdAt, data };
}

export function clearFormHandoff(): void {
  clearSlot();
}

export function purgeExpiredFormHandoff(now = Date.now()): void {
  if (slot && isExpired(slot, now)) clearSlot();
}

export function preloadFormHandoffTarget(targetTool: FormHandoffTarget): Promise<void> {
  if (targetTool === "payroll-calculator") {
    return import("../features/payroll-calculator/PayrollCalculatorPage").then(() => undefined);
  }
  return import("../features/work-calculator/WorkCalculatorPage").then(() => undefined);
}

if (typeof window !== "undefined") {
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) purgeExpiredFormHandoff();
  });
}

import type { IsolatedReceiverId, ReceiverId } from "./fileAccepts.ts";

export const WORK_DESK_STORAGE_KEYS = {
  profile: "worklazy:work-profile",
  presets: "worklazy:tool-presets",
  routines: "worklazy:routines",
  retentionDismissed: "worklazy:retention-dismissed",
  utilityStats: "worklazy:utility-stats",
} as const;

export const WORK_DESK_SESSION_KEYS = {
  activeRoutine: "worklazy:active-routine",
  routineTabId: "worklazy:routine-tab-id",
} as const;

export type WorkDeskStorageKind = keyof typeof WORK_DESK_STORAGE_KEYS;

export const WORK_DESK_LIMITS = {
  profileMaxBytes: 8 * 1024,
  presetsMaxBytes: 64 * 1024,
  presetsMaxCount: 30,
  routinesMaxBytes: 32 * 1024,
  routinesMaxCustomCount: 15,
  routineSessionBridgeMaxTabs: 8,
  routineSessionBridgeTtlMs: 15 * 60 * 1000,
  routineSessionOneShotTtlMs: 60 * 1000,
  routineMinSteps: 2,
  routineMaxSteps: 5,
  retentionDismissedMaxBytes: 2 * 1024,
  utilityStatsMaxBytes: 2 * 1024,
  profileFieldMaxLength: 60,
  companyHolidaysMaxCount: 30,
  frequentCitiesMaxCount: 12,
  presetNameMaxLength: 60,
  routineNameMaxLength: 60,
} as const;

export type LeaveBasis = "hire" | "fiscal";

export interface WorkProfile {
  v: 1;
  name?: string;
  englishName?: string;
  title?: string;
  department?: string;
  company?: string;
  phone?: string;
  extension?: string;
  email?: string;
  watermarkText?: string;
  hireDate?: string;
  leaveBasis?: LeaveBasis;
  fiscalStartMonth?: number;
  companyHolidays?: string[];
  homeCityId?: string;
  frequentCityIds?: string[];
  updatedAt: number;
}

export type WorkProfileInput = Omit<WorkProfile, "v" | "updatedAt">;

export type ToolPresetOptionValue = boolean | number | string;

export interface ToolPresetItem {
  id: string;
  toolId: string;
  name: string;
  savedAt: number;
  options: Record<string, ToolPresetOptionValue>;
}

export interface ToolPresetsState {
  v: 1;
  items: ToolPresetItem[];
}

export type WorkDeskReceiverId = ReceiverId | "pre-send-check";

export interface RoutineStep {
  toolId: string;
  entryPath: string;
  receiverId?: WorkDeskReceiverId;
  isolatedReceiverId?: IsolatedReceiverId;
  presetId?: string;
  autoHandoff: boolean;
}

export interface RoutineDefinition {
  id: string;
  name: string;
  nameKey?: string;
  builtIn?: boolean;
  steps: RoutineStep[];
}

export interface RoutineSessionBridgeEntry {
  seq: number;
  cleared: boolean;
  routineId?: string;
  stepIndex?: number;
  updatedAt: number;
}

export interface RoutinePendingHandoff {
  tabId: string;
  seq: number;
  routineId: string;
  stepIndex: number;
  expiresAt: number;
}

export interface RoutineOneShotClear {
  oneShotClear: true;
  tabId: string;
  seq: number;
  expiresAt: number;
}

export interface RoutinesState {
  v: 1;
  items: RoutineDefinition[];
  sessionBridge?: Record<string, RoutineSessionBridgeEntry>;
  pendingHandoff?: RoutinePendingHandoff;
  oneShotClear?: RoutineOneShotClear;
}

export interface ActiveRoutineSession {
  routineId: string;
  stepIndex: number;
  seq: number;
}

export interface RetentionDismissedState {
  v: 1;
  toolIds: string[];
}

export interface UtilityStatsState {
  v: 1;
  completedRuns: number;
  preflightChecks: number;
  issuesCaught: number;
  metadataScrubbed: number;
  updatedAt: number;
}

export interface UtilityStatsDelta {
  completedRuns?: number;
  preflightChecks?: number;
  issuesCaught?: number;
  metadataScrubbed?: number;
}

export interface WorkDeskEnabledFlags {
  profile: boolean;
  presets: boolean;
  routines: boolean;
  retentionDismissed: boolean;
  utilityStats: boolean;
}

export interface WorkDeskSnapshot {
  profile: WorkProfile;
  presets: readonly ToolPresetItem[];
  customRoutines: readonly RoutineDefinition[];
  retentionDismissed: readonly string[];
  utilityStats: UtilityStatsState;
  enabled: WorkDeskEnabledFlags;
  hasAnyData: boolean;
}

export interface WorkDeskBackupPayload {
  v: 1;
  exportedAt: number;
  profile: WorkProfile;
  presets: ToolPresetItem[];
  routines: RoutineDefinition[];
  retentionDismissed: string[];
  utilityStats: UtilityStatsState;
}

export interface WorkDeskBackupPreview {
  profileFieldCount: number;
  presetCount: number;
  customRoutineCount: number;
  dismissedToolCount: number;
  completedRuns: number;
  skippedItems: number;
}

export interface WorkDeskBackupValidationResult {
  valid: boolean;
  errorCode?: "invalid-json" | "unsupported-version" | "invalid-schema" | "size-limit";
  payload?: WorkDeskBackupPayload;
  preview?: WorkDeskBackupPreview;
}

export interface PreSendRulePreset {
  checkProfile: boolean;
  checkOriginalAndSum: boolean;
  checkPastDateZones: boolean;
  checkHolidaySchedule: boolean;
  checkOutliers: boolean;
  checkComments: boolean;
  checkHiddenText: boolean;
  checkPreviewCache: boolean;
  checkLocalPaths: boolean;
  checkExif: boolean;
  checkPiiChecksum: boolean;
  checkDraftSoft: boolean;
  checkAttachments: boolean;
  scrubMetadataDefault: boolean;
  scrubPreviewDefault: boolean;
  strictWarningGate: boolean;
  fiscalStartMonth: number;
}

export type PreSendRuleBooleanKey = Exclude<keyof PreSendRulePreset, "fiscalStartMonth">;

export interface DecodedPreSendPreset {
  toolSlug: "pre-send-check";
  preset: PreSendRulePreset;
  disabledRuleKeys: PreSendRuleBooleanKey[];
}

export interface RulePresetQueryState {
  status: "none" | "applied" | "invalid" | "ignored-mixed-query";
  preset: PreSendRulePreset | null;
  disabledRuleKeys: PreSendRuleBooleanKey[];
}

export interface PwaInstallState {
  canPromptInstall: boolean;
  installed: boolean;
  iosDevice: boolean;
}

export interface RetentionNextTarget {
  label: string;
  entryPath: string;
  receiverId?: WorkDeskReceiverId;
  isolatedReceiverId?: IsolatedReceiverId;
  roles?: ("template" | "data" | "before" | "after")[];
  tab?: "edit" | "batch";
}

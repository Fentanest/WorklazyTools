import { useSyncExternalStore } from "react";
import type { PwaInstallState } from "../app/workDeskTypes.ts";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void> | void;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
}

interface StandaloneMediaQueryList {
  matches: boolean;
  addEventListener?: (type: "change", listener: () => void) => void;
  removeEventListener?: (type: "change", listener: () => void) => void;
  addListener?: (listener: () => void) => void;
  removeListener?: (listener: () => void) => void;
}

const SSR_SNAPSHOT: PwaInstallState = {
  canPromptInstall: false,
  installed: false,
  iosDevice: false,
};

let state: PwaInstallState = SSR_SNAPSHOT;
let environmentRead = false;
let deferredPrompt: BeforeInstallPromptEvent | null = null;
let activeListeners = 0;
let detachListeners: (() => void) | null = null;
const listeners = new Set<() => void>();

function publish() {
  for (const listener of [...listeners]) listener();
}

function readEnvironment(): { installed: boolean; iosDevice: boolean } {
  if (typeof window === "undefined") return { installed: false, iosDevice: false };
  let standalone = false;
  try {
    standalone = typeof window.matchMedia === "function"
      ? window.matchMedia("(display-mode: standalone)").matches
      : false;
  } catch {
    standalone = false;
  }
  const navigatorValue = window.navigator as Navigator & { standalone?: boolean; maxTouchPoints?: number };
  const userAgent = navigatorValue?.userAgent ?? "";
  const platform = navigatorValue?.platform ?? "";
  const iosDevice = /iPad|iPhone|iPod/.test(userAgent)
    || (platform === "MacIntel" && (navigatorValue?.maxTouchPoints ?? 0) > 1);
  const installed = standalone || navigatorValue?.standalone === true;
  return { installed, iosDevice };
}

function applyState(patch: Partial<PwaInstallState>, notify = true) {
  const next: PwaInstallState = {
    canPromptInstall: patch.canPromptInstall ?? state.canPromptInstall,
    installed: patch.installed ?? state.installed,
    iosDevice: patch.iosDevice ?? state.iosDevice,
  };
  if (next.canPromptInstall === state.canPromptInstall
    && next.installed === state.installed
    && next.iosDevice === state.iosDevice) return;
  state = next;
  if (notify) publish();
}

function refreshEnvironment(notify = true) {
  const environment = readEnvironment();
  applyState(environment, notify);
  environmentRead = true;
}

function attachListeners() {
  const beforeInstall = (event: Event) => {
    if (typeof event.preventDefault === "function") event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    applyState({ canPromptInstall: true });
  };
  const installed = () => {
    deferredPrompt = null;
    applyState({ installed: true, canPromptInstall: false });
  };
  const displayModeChange = () => {
    refreshEnvironment(true);
  };
  window.addEventListener("beforeinstallprompt", beforeInstall);
  window.addEventListener("appinstalled", installed);
  let media: StandaloneMediaQueryList | null = null;
  try {
    media = typeof window.matchMedia === "function"
      ? window.matchMedia("(display-mode: standalone)") as StandaloneMediaQueryList
      : null;
  } catch {
    media = null;
  }
  if (media) {
    if (typeof media.addEventListener === "function") media.addEventListener("change", displayModeChange);
    else if (typeof media.addListener === "function") media.addListener(displayModeChange);
  }
  detachListeners = () => {
    window.removeEventListener("beforeinstallprompt", beforeInstall);
    window.removeEventListener("appinstalled", installed);
    if (media) {
      if (typeof media.removeEventListener === "function") media.removeEventListener("change", displayModeChange);
      else if (typeof media.removeListener === "function") media.removeListener(displayModeChange);
    }
  };
  refreshEnvironment(true);
}

export function initPwaInstallStore(): () => void {
  if (typeof window === "undefined") return () => {};
  activeListeners++;
  if (activeListeners === 1) attachListeners();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeListeners = Math.max(0, activeListeners - 1);
    if (activeListeners === 0 && detachListeners) {
      detachListeners();
      detachListeners = null;
    }
  };
}

export async function triggerPwaInstallPrompt(): Promise<"accepted" | "dismissed" | "unavailable"> {
  const promptEvent = deferredPrompt;
  if (!promptEvent) return "unavailable";
  deferredPrompt = null;
  applyState({ canPromptInstall: false });
  try {
    const promptResult = promptEvent.prompt();
    if (promptResult && typeof (promptResult as Promise<void>).then === "function") await promptResult;
    if (promptEvent.userChoice && typeof promptEvent.userChoice.then === "function") {
      const choice = await promptEvent.userChoice;
      return choice?.outcome === "accepted" ? "accepted" : "dismissed";
    }
    return "accepted";
  } catch {
    return "unavailable";
  }
}

export function getPwaInstallSnapshot(): PwaInstallState {
  if (!environmentRead) refreshEnvironment(false);
  return state;
}

export function subscribePwaInstall(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function usePwaInstall(): PwaInstallState {
  return useSyncExternalStore(subscribePwaInstall, getPwaInstallSnapshot, () => SSR_SNAPSHOT);
}

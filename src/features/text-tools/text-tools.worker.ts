/// <reference lib="webworker" />

import { inspectText } from "./textInspection.ts";
import { transformText, type TextAction } from "./textTransforms.ts";

self.onmessage = (event: MessageEvent<{ type: "transform" | "inspect"; text: string; action?: TextAction; language?: string }>) => {
  try {
    if (event.data.type === "transform") {
      self.postMessage({ type: "result", text: transformText(event.data.text, event.data.action ?? "trim-lines") });
      return;
    }
    const { findings, ruleCount } = inspectText(event.data.text, event.data.language);
    self.postMessage({ type: "inspection", findings, ruleCount });
  } catch (error) {
    self.postMessage({ type: "error", message: error instanceof Error ? error.message : event.data.language === "en" ? "The text could not be processed." : "텍스트를 처리하지 못했습니다." });
  }
};

export {};

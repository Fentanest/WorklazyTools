import { fileAccepts, type ReceiverId } from "../../app/fileAccepts.ts";
import { MAX_HANDOFF_TEXT_BYTES, validateHandoff, type HandoffInput } from "../../app/memoryHandoff.ts";

export interface MarkdownTextTarget {
  receiverId: ReceiverId;
  entryPath: string;
}

type TextReceiverDefinition = { paths: readonly string[]; payload?: "text" };

const TEXT_TARGET_IDS = ["text-tools", "text-compare"] as const;

/** Runtime check so Wave 1B text receivers activate immediately once registered in fileAccepts. */
export function getAvailableMarkdownTextTargets(): MarkdownTextTarget[] {
  const accepts = fileAccepts as unknown as Record<string, TextReceiverDefinition | undefined>;
  return TEXT_TARGET_IDS
    .filter(id => accepts[id]?.payload === "text" && accepts[id]?.paths.length)
    .map(id => ({ receiverId: id as ReceiverId, entryPath: accepts[id]!.paths[0] }));
}

export type MarkdownHandoffBuildResult =
  | { ok: true; input: HandoffInput }
  | { ok: false; reason: "target-unavailable" | "text-size" };

export function buildMarkdownTextHandoffInput(target: MarkdownTextTarget, markdown: string): MarkdownHandoffBuildResult {
  if (!getAvailableMarkdownTextTargets().some(available => available.receiverId === target.receiverId
    && available.entryPath === target.entryPath)) return { ok: false, reason: "target-unavailable" };
  const input: HandoffInput = {
    receiverId: target.receiverId,
    entryPath: target.entryPath,
    files: [],
    text: markdown,
    origin: "generated",
    source: "document-markdown",
  };
  if (validateHandoff(input) === "text-size" || new TextEncoder().encode(markdown).byteLength > MAX_HANDOFF_TEXT_BYTES) {
    return { ok: false, reason: "text-size" };
  }
  return { ok: true, input };
}

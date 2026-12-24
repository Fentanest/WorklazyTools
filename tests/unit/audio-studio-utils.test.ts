import assert from "node:assert/strict";
import test from "node:test";

import {
  MIN_SELECTION_SECONDS,
  VOICE_PRESET_PITCH,
  ZOOM_LEVELS,
  clampSelection,
  defaultSelection,
  editLabel,
  formatTimelineLabel,
  isExpectedMediaAbort,
  isSupportedAudio,
  resultDocument,
  selectionAfterEdit,
  toAudioError,
} from "../../src/features/audio-studio/audioStudioUtils.ts";

const keyedT = ((key: string) => key) as never;

test("defaultSelection uses a quarter of the duration capped at five seconds", () => {
  assert.equal(defaultSelection(0.001), undefined);
  assert.deepEqual(defaultSelection(40), { start: 0, end: 5 });
  assert.deepEqual(defaultSelection(12), { start: 0, end: 3 });
  assert.deepEqual(defaultSelection(0.05), { start: 0, end: 0.05 });
});

test("clampSelection keeps a minimum selection inside the document duration", () => {
  assert.equal(clampSelection(undefined, 10), undefined);
  assert.equal(clampSelection({ start: 0, end: 5 }, 0.001), undefined);
  assert.deepEqual(clampSelection({ start: 8, end: 20 }, 10), { start: 8, end: 10 });
  assert.deepEqual(clampSelection({ start: 9.999, end: 9.999 }, 10), { start: 9.99, end: 10 });
});

test("resultDocument replaces edited PCM channels and rejects a result without channels", () => {
  const current = { channels: [new Float32Array([0, 0])], sampleRate: 44100, length: 2, duration: 2 / 44100, sourceName: "input.wav" };
  const channels = [new Float32Array([0.5, 0.5, 0.5])];
  const next = resultDocument(current, { channels, length: 3, duration: 3 / 44100 });
  assert.deepEqual(next.channels, channels);
  assert.equal(next.length, 3);
  assert.equal(next.sourceName, "input.wav");
  assert.throws(() => resultDocument(current, { length: 0, duration: 0 }), /Edited audio channels are missing/);
});

test("selectionAfterEdit advances the selection according to the edit command", () => {
  assert.deepEqual(selectionAfterEdit("MUTE", { start: 1, end: 3 }, undefined, 10, 0), { start: 1, end: 3 });
  assert.deepEqual(selectionAfterEdit("TRIM", { start: 1, end: 3 }, undefined, 4, 0), { start: 0, end: 4 });
  assert.deepEqual(selectionAfterEdit("PASTE", undefined, { duration: 2 } as never, 10, 3), { start: 3, end: 5 });
  assert.deepEqual(selectionAfterEdit("CUT", { start: 4, end: 6 }, undefined, 10, 4), { start: 4, end: 5 });
});

test("isSupportedAudio accepts audio MIME types and known extensions", () => {
  assert.equal(isSupportedAudio(new File([], "clip", { type: "audio/wav" })), true);
  assert.equal(isSupportedAudio(new File([], "voice.FLAC", { type: "" })), true);
  assert.equal(isSupportedAudio(new File([], "notes.txt", { type: "text/plain" })), false);
});

test("formatTimelineLabel formats mm:ss and switches to hh:mm:ss after an hour", () => {
  assert.equal(formatTimelineLabel(0), "00:00");
  assert.equal(formatTimelineLabel(125.9), "02:05");
  assert.equal(formatTimelineLabel(3661), "01:01:01");
});

test("isExpectedMediaAbort recognizes aborted media loads only", () => {
  assert.equal(isExpectedMediaAbort(new DOMException("Aborted", "AbortError")), true);
  assert.equal(isExpectedMediaAbort(new Error("The user aborted a request.")), true);
  assert.equal(isExpectedMediaAbort(new Error("Unable to decode audio")), false);
});

test("editLabel, toAudioError and constants match the audio contract", () => {
  assert.equal(MIN_SELECTION_SECONDS, 0.01);
  assert.deepEqual(ZOOM_LEVELS, [12, 24, 48, 96, 180, 300]);
  assert.deepEqual(VOICE_PRESET_PITCH, { low: -4, high: 4, child: 7 });
  assert.equal(editLabel("FADE_IN", keyedT), "audio.edit.FADE_IN");
  assert.equal(toAudioError(new Error("Unable to decode"), keyedT), "audio.errors.decode");
  assert.equal(toAudioError(new Error("out of bounds memory"), keyedT), "audio.errors.memory");
  assert.equal(toAudioError(new Error("encoder failed"), keyedT), "encoder failed");
});

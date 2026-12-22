import assert from "node:assert/strict";
import test from "node:test";

import { createAudioFileName } from "../../src/features/audio-studio/audioHelpers.ts";
import {
  buildAtempoFilter,
  computeWaveformPeaks,
  createSampleAudioDocument,
  detectSilenceRegions,
  isEntirelySilent,
  mergeAudioClips,
  removeSilenceRegions,
} from "../../src/features/audio-studio/audioPcm.ts";

test("mergeAudioClips resamples clips, aligns channels and clamps the crossfade", () => {
  const mono = new Float32Array(8).fill(1);
  const stereo = [new Float32Array(8).fill(0.5), new Float32Array(8).fill(0.5)];
  const merged = mergeAudioClips([
    { name: "a.wav", channels: [mono], sampleRate: 8 },
    { name: "b.wav", channels: stereo, sampleRate: 16 },
  ], 0.25);
  assert.equal(merged.sampleRate, 16);
  assert.equal(merged.channels.length, 2);
  assert.equal(merged.length, 20);
  assert.equal(merged.duration, 20 / 16);
  assert.equal(merged.channels[0][0], 1);
  assert.equal(merged.channels[1][0], 1);
  assert.ok(Math.abs(merged.channels[0][12] - 0.9) < 1e-5);
  assert.equal(merged.channels[0][16], 0.5);
  assert.equal(merged.sourceName, "a-merged.wav");

  const clamped = mergeAudioClips([
    { name: "left.wav", channels: [new Float32Array(8).fill(1)], sampleRate: 8 },
    { name: "right.wav", channels: [new Float32Array(8).fill(0.2)], sampleRate: 8 },
  ], 10);
  assert.equal(clamped.length, 12);

  const joined = mergeAudioClips([
    { channels: [new Float32Array(8).fill(1)], sampleRate: 8 },
    { channels: [new Float32Array(8).fill(0.2)], sampleRate: 8 },
  ], 0);
  assert.equal(joined.length, 16);
});

test("buildAtempoFilter validates speed and chains values outside the atempo range", () => {
  assert.equal(buildAtempoFilter(1.5), "atempo=1.5");
  assert.equal(buildAtempoFilter(2), "atempo=2");
  assert.equal(buildAtempoFilter(0.5), "atempo=0.5");
  assert.equal(buildAtempoFilter(4), "atempo=2,atempo=2");
  assert.equal(buildAtempoFilter(0.25), "atempo=0.5,atempo=0.5");
  assert.throws(() => buildAtempoFilter(0));
  assert.throws(() => buildAtempoFilter(Number.NaN));
});

test("detectSilenceRegions finds padded silent runs and removeSilenceRegions preserves the undo source", () => {
  const sampleRate = 1000;
  const length = 3000;
  const channel = new Float32Array(length);
  for (let index = 0; index < 1000; index += 1) channel[index] = 0.5;
  for (let index = 2000; index < 3000; index += 1) channel[index] = -0.5;
  const original = channel.slice();

  const padded = detectSilenceRegions([channel], sampleRate, { thresholdDb: -40, minSilenceSeconds: 0.5, paddingSeconds: 0.1 });
  assert.deepEqual(padded, [{ start: 1100, end: 1900 }]);
  const unpadded = detectSilenceRegions([channel], sampleRate, { thresholdDb: -40, minSilenceSeconds: 0.5, paddingSeconds: 0 });
  assert.deepEqual(unpadded, [{ start: 1000, end: 2000 }]);

  const undoDocument = { channels: [channel.slice()], sampleRate, length, duration: length / sampleRate, sourceName: "tone.wav" };
  const result = removeSilenceRegions(undoDocument.channels, sampleRate, unpadded, 5);
  assert.equal(result.length, 1995);
  assert.ok(Math.abs(result.duration - 1.995) < 1e-9);
  assert.ok(Math.abs(result.channels[0][995] - (0.5 - 1 / 6)) < 1e-5);
  assert.ok(Math.abs(result.channels[0][999] - (0.5 - 5 / 6)) < 1e-5);
  assert.equal(result.channels[0][1000], -0.5);
  assert.deepEqual(Array.from(channel), Array.from(original));
  assert.deepEqual(Array.from(undoDocument.channels[0]), Array.from(original));
  assert.equal(undoDocument.channels[0].length, 3000);
});

test("isEntirelySilent distinguishes fully silent audio from audible audio", () => {
  assert.equal(isEntirelySilent([new Float32Array(100)]), true);
  assert.equal(isEntirelySilent([new Float32Array(100).fill(0.5)]), false);
});

test("computeWaveformPeaks downsamples channels to maxPoints and keeps peak magnitude", () => {
  const left = new Float32Array(10_000);
  left[5000] = -0.8;
  const right = new Float32Array(10_000);
  right[100] = 0.4;
  const peaks = computeWaveformPeaks([left, right], 100);
  assert.equal(peaks.length, 2);
  assert.equal(peaks[0].length, 100);
  assert.equal(peaks[1].length, 100);
  assert.ok(Math.abs(peaks[0][50] - 0.8) < 1e-6);
  assert.ok(Math.abs(peaks[1][1] - 0.4) < 1e-6);
  assert.equal(computeWaveformPeaks([new Float32Array(0)], 10)[0].length, 1);
});

test("createSampleAudioDocument builds a 3.2 second stereo sample with tone, silence and fade", () => {
  const document = createSampleAudioDocument(8000);
  assert.equal(document.sampleRate, 8000);
  assert.equal(document.channels.length, 2);
  assert.equal(document.length, Math.round(3.2 * 8000));
  assert.ok(Math.abs(document.duration - 3.2) < 1e-6);
  let tonePeak = 0;
  for (let index = 0; index < Math.floor(0.9 * 8000); index += 1) tonePeak = Math.max(tonePeak, Math.abs(document.channels[0][index]));
  assert.ok(tonePeak > 0.01);
  assert.equal(document.channels[0][Math.floor(1.4 * 8000)], 0);
  const regions = detectSilenceRegions(document.channels, document.sampleRate, { thresholdDb: -40, minSilenceSeconds: 0.5, paddingSeconds: 0.1 });
  assert.ok(regions.some((region) => region.start >= Math.floor(0.9 * 8000) && region.end <= Math.ceil(1.9 * 8000)));

  let middlePeak = 0;
  for (let index = Math.floor(2.0 * 8000); index < Math.floor(2.5 * 8000); index += 1) middlePeak = Math.max(middlePeak, Math.abs(document.channels[0][index]));
  let tailPeak = 0;
  for (let index = Math.floor(3.15 * 8000); index < document.length; index += 1) tailPeak = Math.max(tailPeak, Math.abs(document.channels[0][index]));
  assert.ok(middlePeak > 0);
  assert.ok(tailPeak < middlePeak);
});

test("createAudioFileName supports wav, mp3, m4a and flac extensions", () => {
  assert.equal(createAudioFileName("clip.wav", "wav", "edited"), "clip-edited.wav");
  assert.equal(createAudioFileName("clip.wav", "mp3", "edited"), "clip-edited.mp3");
  assert.equal(createAudioFileName("clip.wav", "m4a", "edited"), "clip-edited.m4a");
  assert.equal(createAudioFileName("clip.wav", "flac", "edited"), "clip-edited.flac");
});

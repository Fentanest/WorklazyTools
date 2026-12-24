import assert from "node:assert/strict";
import test from "node:test";

import {
  compareVideoStreamAudioProfiles,
  compareVideoStreamInputProfiles,
  planCopiedAudioSamples,
  resolveStreamCopySegmentTiming,
  selectAudioStreamSamples,
  selectVideoStreamSamples,
  type VideoStreamInputProfile,
  type VideoStreamSampleInfo,
} from "../../src/features/video-studio/videoStreamCopy.ts";
import { quantizeRangesToFrameGrid } from "../../src/features/video-studio/videoRanges.ts";

const profile: VideoStreamInputProfile = {
  codec: "h264",
  video: {
    codecName: "avc1.64001e",
    sampleEntry: "avc1",
    configuration: new Uint8Array([1, 100, 0, 30]),
    width: 640,
    height: 360,
  },
  audio: {
    codecName: "mp4a.40.2",
    sampleEntry: "mp4a",
    configuration: new Uint8Array([0x11, 0x90]),
    channelCount: 2,
    sampleRate: 48_000,
  },
};

test("concat direct copy requires identical codec names, sample entries, configurations, dimensions, and audio settings", () => {
  const clone = structuredClone(profile);
  assert.equal(compareVideoStreamInputProfiles([profile, clone], true), true);
  assert.equal(compareVideoStreamInputProfiles([profile, { ...clone, video: { ...clone.video, width: 1280 } }], true), false);
  assert.equal(compareVideoStreamInputProfiles([profile, { ...clone, video: { ...clone.video, configuration: new Uint8Array([1, 100, 0, 31]) } }], true), false);
  assert.equal(compareVideoStreamInputProfiles([profile, { ...clone, audio: { ...clone.audio!, channelCount: 1 } }], true), false);
  assert.equal(compareVideoStreamInputProfiles([profile, { ...clone, audio: undefined }], true), false);
  assert.equal(compareVideoStreamInputProfiles([profile, { ...clone, audio: undefined }], false), true);
  assert.equal(compareVideoStreamAudioProfiles([profile, clone]), true);
  assert.equal(compareVideoStreamAudioProfiles([profile, { ...clone, audio: { ...clone.audio!, sampleRate: 44_100 } }]), false);
  assert.equal(compareVideoStreamAudioProfiles([profile, { ...clone, audio: undefined }]), false);
});

test("trim selection snaps to the nearest preceding keyframe and ends by decode timestamp", () => {
  const video = [
    sample(0, 0, 2, true),
    sample(1, 1, 4, false),
    sample(2, 2, 3, false),
    sample(3, 3, 4, true),
    sample(4, 4, 6, false),
    sample(5, 5, 7, false),
  ];
  const selection = selectVideoStreamSamples(video, 4.6, 6.1, 0);
  assert.ok(selection);
  assert.equal(selection.snappedPresentationSeconds, 4);
  assert.deepEqual(selection.samples.map((item) => item.number), [3, 4, 5]);
  assert.equal(selection.firstDecodeSeconds, 3);
  assert.equal(selection.endDecodeSeconds, 6);

  const audio = Array.from({ length: 8 }, (_, index) => sample(index, index, index, true));
  assert.deepEqual(selectAudioStreamSamples(audio, selection.firstDecodeSeconds, 6.1, 0).map((item) => item.number), [3, 4, 5, 6]);
});

test("copied audio locks each concatenated range to the frame-grid video end", () => {
  const audioSamples: VideoStreamSampleInfo[] = Array.from({ length: 800 }, (_, index) => ({
    number: index,
    offset: index * 100,
    size: 100,
    dts: index * 1024,
    cts: index * 1024,
    duration: 1024,
    timescale: 48_000,
    isSync: true,
  }));
  const ranges = Array.from({ length: 12 }, (_, index) => ({
    start: index * 1.25,
    end: index * 1.25 + 1.25,
  }));
  const quantized = quantizeRangesToFrameGrid(ranges, 30);
  const sources = ranges.map((range) => ({
    samples: audioSamples.filter((audioSample) => audioSample.dts / audioSample.timescale >= range.start - 1e-9),
    mediaTimeOffsetSeconds: 0,
    startSeconds: range.start,
    endSeconds: range.end,
  }));
  const plans = planCopiedAudioSamples(sources, quantized);
  assert.equal(plans.length, 12);
  let audioEndMicroseconds = 0;
  for (const plan of plans) {
    assert.ok(plan.length > 0);
    for (const placement of plan) {
      assert.equal(placement.durationMicroseconds, 21_333);
    }
    const last = plan[plan.length - 1];
    audioEndMicroseconds = last.timestampMicroseconds + last.durationMicroseconds;
  }
  const videoEndMicroseconds = quantized[quantized.length - 1].outputEndMicroseconds;
  assert.ok(
    Math.abs(audioEndMicroseconds - videoEndMicroseconds) <= 10_700,
    `audio end ${audioEndMicroseconds} vs video end ${videoEndMicroseconds}`,
  );
});

test("copied audio aligns each merged file to its quantized video start and drops samples past segment end", () => {
  const makeAudio = (durationSeconds: number, leadSeconds = 0): VideoStreamSampleInfo[] => {
    const startOffsetTicks = Math.round(leadSeconds * 48_000);
    const count = Math.floor(Math.max(0, durationSeconds - leadSeconds) * 48_000 / 1024);
    return Array.from({ length: count }, (_, index) => ({
      number: index,
      offset: index * 100,
      size: 100,
      dts: startOffsetTicks + index * 1024,
      cts: startOffsetTicks + index * 1024,
      duration: 1024,
      timescale: 48_000,
      isSync: true,
    }));
  };

  // D1 case 1: file a (8s video, 7.5s audio) + file b (8s video trimmed to 4s).
  const fileASamples = makeAudio(7.5);
  const fileBSamples = makeAudio(8.0);
  const rangesAB = [{ start: 0, end: 8 }, { start: 0, end: 4 }];
  const quantizedAB = quantizeRangesToFrameGrid(rangesAB, 30);
  const plansAB = planCopiedAudioSamples([
    { samples: fileASamples, mediaTimeOffsetSeconds: 0, startSeconds: 0, endSeconds: 8 },
    { samples: fileBSamples, mediaTimeOffsetSeconds: 0, startSeconds: 0, endSeconds: 4 },
  ], quantizedAB);
  assert.equal(plansAB[1][0].timestampMicroseconds, 8_000_000, "second file audio must align to 8.0s, not 7.5s");
  const tone030Index = Math.round(0.3 * 48_000 / 1024);
  const tone030Placement = plansAB[1].find((item) => item.sample.number === tone030Index);
  assert.ok(tone030Placement, "0.3s sample in file b must be present");
  assert.ok(
    Math.abs(tone030Placement.timestampMicroseconds - 8_300_000) <= 21_334,
    `0.3s sample placed at ${tone030Placement.timestampMicroseconds}us instead of ~8.30s`,
  );
  const cut430Index = Math.round(4.3 * 48_000 / 1024);
  assert.equal(
    plansAB[1].some((item) => item.sample.number >= cut430Index),
    false,
    "samples past 4.0s trim end must not be included",
  );
  assert.equal(
    plansAB[1].every((item) => item.sample.cts / item.sample.timescale < 4.0 - 1e-9),
    true,
  );

  // D1 case 2: six 3s files each with 2.93s audio (0.07s shorter) must not accumulate drift.
  const sixRanges = Array.from({ length: 6 }, () => ({ start: 0, end: 3 }));
  const sixQuantized = quantizeRangesToFrameGrid(sixRanges, 30);
  const sixPlans = planCopiedAudioSamples(
    sixRanges.map(() => ({ samples: makeAudio(2.93), mediaTimeOffsetSeconds: 0, startSeconds: 0, endSeconds: 3 })),
    sixQuantized,
  );
  const sixthTone = sixPlans[5].find((item) => item.sample.number === tone030Index);
  assert.ok(sixthTone);
  assert.ok(
    Math.abs(sixthTone.timestampMicroseconds - 15_300_000) <= 21_334,
    `sixth file 0.3s sample placed at ${sixthTone.timestampMicroseconds}us instead of ~15.30s`,
  );

  // Leading silence in a merged file is preserved rather than pulled to 0.
  const leadPlans = planCopiedAudioSamples([
    { samples: makeAudio(3.0, 0.3), mediaTimeOffsetSeconds: 0, startSeconds: 0, endSeconds: 3 },
    { samples: makeAudio(3.0, 0.2), mediaTimeOffsetSeconds: 0, startSeconds: 0, endSeconds: 3 },
  ], quantizeRangesToFrameGrid([{ start: 0, end: 3 }, { start: 0, end: 3 }], 30));
  assert.ok(Math.abs(leadPlans[0][0].timestampMicroseconds - 300_000) <= 1_000);
  assert.ok(Math.abs(leadPlans[1][0].timestampMicroseconds - 3_200_000) <= 1_000);
});

test("resolveStreamCopySegmentTiming aligns audio origin to presentation start and ignores inflated final B-frame duration", () => {
  const timescale = 15_360;
  const frameTicks = 512;
  const editOffsetSeconds = 1024 / timescale;
  const bframeSamples: VideoStreamSampleInfo[] = [
    { number: 0, offset: 0, size: 100, dts: 0, cts: 1024, duration: frameTicks, timescale, isSync: true },
    { number: 1, offset: 100, size: 100, dts: 512, cts: 2560, duration: frameTicks, timescale, isSync: false },
    { number: 2, offset: 200, size: 100, dts: 1024, cts: 1536, duration: frameTicks, timescale, isSync: false },
    { number: 3, offset: 300, size: 100, dts: 1536, cts: 2048, duration: 1024, timescale, isSync: false },
  ];
  const selection = selectVideoStreamSamples(bframeSamples, 0, 1, editOffsetSeconds);
  assert.ok(selection);
  const timing = resolveStreamCopySegmentTiming(selection, editOffsetSeconds, 4 / 30);
  assert.ok(Math.abs(timing.videoOriginDecodeSeconds - (-2 / 30)) <= 1e-6);
  assert.ok(Math.abs(timing.audioOriginSeconds - 0) <= 1e-6);
  assert.ok(Math.abs(timing.videoDurationSeconds - (4 / 30)) <= 1e-6);
  assert.ok(Math.abs(timing.audioEndLimitSeconds - (4 / 30)) <= 1e-6);
});

function sample(number: number, dts: number, cts: number, isSync: boolean): VideoStreamSampleInfo {
  return {
    number,
    offset: number * 100,
    size: 100,
    dts,
    cts,
    duration: 1,
    timescale: 1,
    isSync,
  };
}

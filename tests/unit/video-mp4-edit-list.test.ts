import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createFile, type ISOFile, type Movie, type Sample, type Track } from "mp4box";
import { Muxer, ArrayBufferTarget } from "mp4-muxer";

import { insertVideoEditListInMoov } from "../../src/features/video-studio/videoMp4EditList.ts";
import {
  resolveStreamCopySegmentTiming,
  selectAudioStreamSamples,
  selectVideoStreamSamples,
  type VideoStreamSampleInfo,
} from "../../src/features/video-studio/videoStreamCopy.ts";

interface TopLevelBox {
  type: string;
  start: number;
  size: number;
  headerSize: number;
}

function topLevelBoxes(bytes: Uint8Array, view: DataView) {
  const boxes: TopLevelBox[] = [];
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    let size = view.getUint32(offset, false);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    let headerSize = 8;
    if (size === 1) {
      size = view.getUint32(offset + 8, false) * 4294967296 + view.getUint32(offset + 12, false);
      headerSize = 16;
    }
    boxes.push({ type, start: offset, size, headerSize });
    offset += size;
  }
  return boxes;
}

function exactArrayBuffer(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function findDescriptor(root: any, tag: number): any {
  if (!root) return undefined;
  if (root.tag === tag) return root;
  for (const child of root.descs || []) {
    const found = findDescriptor(child, tag);
    if (found) return found;
  }
  return undefined;
}

function parseMovie(bytes: Uint8Array) {
  const parser = createFile(false) as ISOFile<unknown, unknown>;
  let movie: Movie | undefined;
  parser.onReady = (value) => { movie = value; };
  const buffer = exactArrayBuffer(bytes) as ArrayBuffer & { fileStart?: number };
  buffer.fileStart = 0;
  parser.appendBuffer(buffer as never, true);
  parser.flush();
  assert.ok(movie, "mp4box could not parse the generated MP4");
  return { parser, movie };
}

function readTrackSamples(parser: ISOFile<unknown, unknown>, track: Track) {
  return parser.getTrackSamplesInfo(track.id) as Array<Sample & { description?: any }>;
}

function createMuxedBFrameMp4(directory: string) {
  const source = join(directory, "source.mp4");
  execFileSync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=1.5",
    "-f", "lavfi", "-i", "sine=frequency=997:sample_rate=48000:duration=1.5",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-bf", "2",
    "-g", "30", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
    "-shortest", source,
  ]);
  const sourceBytes = readFileSync(source);
  const sourceU8 = new Uint8Array(sourceBytes.buffer, sourceBytes.byteOffset, sourceBytes.byteLength);
  const { parser, movie } = parseMovie(sourceU8);
  const videoTrack = movie.videoTracks[0];
  const audioTrack = movie.audioTracks[0];
  const videoSamples = readTrackSamples(parser, videoTrack);
  const audioSamples = readTrackSamples(parser, audioTrack);
  const avcC = videoSamples[0].description.avcC;
  const avcConfig = sourceU8.subarray(avcC.start + (avcC.hdr_size ?? 8), avcC.start + avcC.size);
  const audioEntry = audioSamples[0].description;
  const esds = audioEntry.esds || audioEntry.wave?.esds || audioEntry.wave?.esdss?.[0];
  const audioConfig = esds?.esd?.findDescriptor?.(5)?.data || findDescriptor(esds?.esd, 5)?.data;
  assert.ok(audioConfig?.byteLength, "AAC configuration was not found");

  const videoOffset = videoTrack.edits?.length ? videoTrack.edits[0].media_time / videoTrack.timescale : 0;
  const audioOffset = audioTrack.edits?.length ? audioTrack.edits[0].media_time / audioTrack.timescale : 0;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: "avc", width: 160, height: 90 },
    audio: { codec: "aac", numberOfChannels: 2, sampleRate: 48000 },
    fastStart: false,
    firstTimestampBehavior: "cross-track-offset",
  });
  let firstVideo = true;
  for (const sample of videoSamples) {
    const data = sourceU8.slice(sample.offset, sample.offset + sample.size);
    const decodeSeconds = sample.dts / sample.timescale - videoOffset;
    const presentationSeconds = sample.cts / sample.timescale - videoOffset;
    const presentationMicroseconds = Math.round(presentationSeconds * 1_000_000);
    const decodeMicroseconds = Math.round(decodeSeconds * 1_000_000);
    muxer.addVideoChunkRaw(
      data,
      sample.is_sync ? "key" : "delta",
      presentationMicroseconds,
      Math.round(sample.duration / sample.timescale * 1_000_000),
      firstVideo ? {
        decoderConfig: {
          codec: videoTrack.codec,
          codedWidth: 160,
          codedHeight: 90,
          description: exactArrayBuffer(avcConfig),
        },
      } : undefined,
      presentationMicroseconds - decodeMicroseconds,
    );
    firstVideo = false;
  }
  let firstAudio = true;
  for (const sample of audioSamples) {
    const data = sourceU8.slice(sample.offset, sample.offset + sample.size);
    const presentationSeconds = sample.cts / sample.timescale - audioOffset;
    const timestamp = Math.round(presentationSeconds * 1_000_000);
    if (timestamp < 0) continue;
    muxer.addAudioChunkRaw(
      data,
      "key",
      timestamp,
      Math.round(sample.duration / sample.timescale * 1_000_000),
      firstAudio ? {
        decoderConfig: {
          codec: audioTrack.codec,
          numberOfChannels: 2,
          sampleRate: 48000,
          description: exactArrayBuffer(audioConfig),
        },
      } : undefined,
    );
    firstAudio = false;
  }
  muxer.finalize();
  return new Uint8Array(target.buffer);
}

function streamStartTimes(filePath: string) {
  const stdout = execFileSync("ffprobe", [
    "-v", "error", "-show_entries", "stream=codec_type,start_time", "-of", "json", filePath,
  ], { encoding: "utf8" });
  const streams = JSON.parse(stdout).streams as Array<{ codec_type: string; start_time?: string }>;
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  assert.ok(video && audio, "Expected video and audio streams");
  return { video: Number(video.start_time), audio: Number(audio.start_time) };
}

test("insertVideoEditListInMoov aligns B-frame video start time with audio", () => {
  const directory = mkdtempSync(join(tmpdir(), "video-mp4-edit-list-"));
  try {
    const muxed = createMuxedBFrameMp4(directory);
    const view = new DataView(muxed.buffer, muxed.byteOffset, muxed.byteLength);
    const boxes = topLevelBoxes(muxed, view);
    const moov = boxes.find((box) => box.type === "moov");
    assert.ok(moov, "moov box is missing");
    const beforePath = join(directory, "before.mp4");
    writeFileSync(beforePath, muxed);
    const before = streamStartTimes(beforePath);
    assert.ok(Math.abs(before.video - 0.066667) <= 0.005, `unpatched video start_time=${before.video}`);
    assert.ok(Math.abs(before.audio) <= 0.005, `unpatched audio start_time=${before.audio}`);

    const moovBytes = muxed.slice(moov.start, moov.start + moov.size);
    const patchedMoov = insertVideoEditListInMoov(moovBytes, before.video);
    assert.equal(patchedMoov.byteLength, moovBytes.byteLength + 36);
    const patchedFile = new Uint8Array(muxed.length + (patchedMoov.byteLength - moovBytes.byteLength));
    patchedFile.set(muxed.subarray(0, moov.start), 0);
    patchedFile.set(patchedMoov, moov.start);
    const afterPath = join(directory, "after.mp4");
    writeFileSync(afterPath, patchedFile);
    const after = streamStartTimes(afterPath);
    assert.ok(Math.abs(after.video - after.audio) <= 0.005, `patched start times video=${after.video} audio=${after.audio}`);
    assert.ok(Math.abs(after.video) <= 0.005, `patched video start_time=${after.video}`);

    const reparsed = parseMovie(patchedFile);
    const edits = (reparsed.movie.videoTracks[0] as Track & { edits?: Array<Record<string, number>> }).edits;
    assert.equal(edits?.length, 1, `edits=${JSON.stringify(edits)}`);
    assert.ok((edits?.[0]?.media_time ?? 0) > 0, `edit media_time=${edits?.[0]?.media_time}`);
    assert.equal(edits?.[0]?.media_rate_integer, 1);
    assert.equal(edits?.[0]?.media_rate_fraction, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function normalizeSamples(samples: Array<Sample & { description?: any }>): VideoStreamSampleInfo[] {
  return samples.map((sample) => ({
    number: sample.number,
    offset: sample.offset,
    size: sample.size,
    dts: sample.dts,
    cts: sample.cts,
    duration: sample.duration,
    timescale: sample.timescale,
    isSync: sample.is_sync,
  }));
}

function measureFlashBeepPeakDeltasMs(filePath: string) {
  const vOut = execFileSync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath, "-an",
    "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
    "-f", "null", "-",
  ], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 15_000 });
  const flashes: number[] = [];
  let lastPts: number | null = null;
  for (const line of vOut.split(/\r?\n/)) {
    const ptsMatch = /pts_time:(-?\d+(?:\.\d+)?)/.exec(line);
    if (ptsMatch) lastPts = Number(ptsMatch[1]);
    const yMatch = /lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/.exec(line);
    if (yMatch && lastPts !== null) {
      if (Number(yMatch[1]) > 120) flashes.push(lastPts);
      lastPts = null;
    }
  }
  const sampleRate = 48_000;
  const pcmBuf = execFileSync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath, "-vn",
    "-af", `aresample=${sampleRate}:async=1:first_pts=0`,
    "-ac", "1", "-ar", String(sampleRate), "-f", "f32le", "pipe:1",
  ], { maxBuffer: 64 * 1024 * 1024, timeout: 15_000 });
  const samples = new Float32Array(pcmBuf.buffer, pcmBuf.byteOffset, Math.floor(pcmBuf.byteLength / 4));
  const beeps: number[] = [];
  const win = 96;
  let inBeep = false;
  let weightedSum = 0;
  let energySum = 0;
  for (let i = 0; i + win <= samples.length; i += 24) {
    let energy = 0;
    for (let j = 0; j < win; j += 1) energy += samples[i + j] * samples[i + j];
    const rms = Math.sqrt(energy / win);
    const t = (i + win / 2) / sampleRate;
    if (rms > 0.12) {
      if (!inBeep) {
        inBeep = true;
        weightedSum = 0;
        energySum = 0;
      }
      weightedSum += t * energy;
      energySum += energy;
    } else if (inBeep) {
      inBeep = false;
      beeps.push(weightedSum / energySum);
    }
  }
  if (inBeep && energySum > 0) beeps.push(weightedSum / energySum);
  const deltasMs: number[] = [];
  for (const beepCenter of beeps) {
    let bestFlash: number | null = null;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (const flashPts of flashes) {
      const flashCenter = flashPts + 1 / 60;
      const diff = Math.abs(beepCenter - flashCenter);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestFlash = flashCenter;
      }
    }
    if (bestFlash !== null && bestDiff < 0.35) {
      deltasMs.push(Number(((beepCenter - bestFlash) * 1000).toFixed(1)));
    }
  }
  return { flashes, beeps, deltasMs };
}

function muxStreamCopyFlashBeepSegments(
  sourceU8: Uint8Array,
  ranges: ReadonlyArray<{ start: number; end: number }>,
) {
  const { parser, movie } = parseMovie(sourceU8);
  const videoTrack = movie.videoTracks[0];
  const audioTrack = movie.audioTracks[0];
  const rawVideoSamples = readTrackSamples(parser, videoTrack);
  const rawAudioSamples = readTrackSamples(parser, audioTrack);
  const avcC = rawVideoSamples[0].description.avcC;
  const avcConfig = sourceU8.subarray(avcC.start + (avcC.hdr_size ?? 8), avcC.start + avcC.size);
  const audioEntry = rawAudioSamples[0].description;
  const esds = audioEntry.esds || audioEntry.wave?.esds || audioEntry.wave?.esdss?.[0];
  const audioConfig = esds?.esd?.findDescriptor?.(5)?.data || findDescriptor(esds?.esd, 5)?.data;
  assert.ok(audioConfig?.byteLength, "AAC configuration was not found");

  const videoOffset = videoTrack.edits?.length ? videoTrack.edits[0].media_time / videoTrack.timescale : 0;
  const audioOffset = audioTrack.edits?.length ? audioTrack.edits[0].media_time / audioTrack.timescale : 0;
  const videoSamples = normalizeSamples(rawVideoSamples);
  const audioSamples = normalizeSamples(rawAudioSamples);

  const selections = ranges.map((range) => {
    const video = selectVideoStreamSamples(videoSamples, range.start, range.end, videoOffset);
    assert.ok(video, `video selection missing for ${range.start}..${range.end}`);
    const timing = resolveStreamCopySegmentTiming(video, videoOffset, range.end);
    const audio = selectAudioStreamSamples(audioSamples, timing.audioOriginSeconds, timing.audioEndLimitSeconds, audioOffset);
    const audioEnd = audio.length
      ? (audio[audio.length - 1].dts + audio[audio.length - 1].duration) / audio[audio.length - 1].timescale - audioOffset
      : Number.NEGATIVE_INFINITY;
    const audioDuration = Number.isFinite(audioEnd) ? Math.max(0, audioEnd - timing.audioOriginSeconds) : 0;
    return {
      video,
      audio,
      timing,
      durationSeconds: Math.max(timing.videoDurationSeconds, audioDuration),
    };
  });

  const firstVideoCtoSeconds = Math.max(
    0,
    Math.round((selections[0].video.snappedPresentationSeconds - selections[0].video.firstDecodeSeconds) * 1_000_000),
  ) / 1_000_000;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: "avc", width: 160, height: 90 },
    audio: { codec: "aac", numberOfChannels: 2, sampleRate: 48000 },
    fastStart: false,
    firstTimestampBehavior: "cross-track-offset",
  });
  let segmentOffsetMicroseconds = 0;
  let firstVideo = true;
  let firstAudio = true;
  for (const selection of selections) {
    for (const sample of selection.video.samples) {
      const decodeSeconds = sample.dts / sample.timescale - videoOffset;
      const presentationSeconds = sample.cts / sample.timescale - videoOffset;
      const decodeMicroseconds = Math.max(0, Math.round((decodeSeconds - selection.timing.videoOriginDecodeSeconds) * 1_000_000)) + segmentOffsetMicroseconds;
      const presentationMicroseconds = Math.max(0, Math.round((presentationSeconds - selection.timing.videoOriginDecodeSeconds) * 1_000_000)) + segmentOffsetMicroseconds;
      muxer.addVideoChunkRaw(
        sourceU8.slice(sample.offset, sample.offset + sample.size),
        sample.isSync ? "key" : "delta",
        presentationMicroseconds,
        Math.max(1, Math.round(sample.duration / sample.timescale * 1_000_000)),
        firstVideo ? {
          decoderConfig: {
            codec: videoTrack.codec,
            codedWidth: 160,
            codedHeight: 90,
            description: exactArrayBuffer(avcConfig),
          },
        } : undefined,
        presentationMicroseconds - decodeMicroseconds,
      );
      firstVideo = false;
    }
    for (const sample of selection.audio) {
      const presentationSeconds = sample.cts / sample.timescale - audioOffset;
      const presentationMicroseconds = Math.max(0, Math.round((presentationSeconds - selection.timing.audioOriginSeconds) * 1_000_000)) + segmentOffsetMicroseconds;
      muxer.addAudioChunkRaw(
        sourceU8.slice(sample.offset, sample.offset + sample.size),
        "key",
        presentationMicroseconds,
        Math.max(1, Math.round(sample.duration / sample.timescale * 1_000_000)),
        firstAudio ? {
          decoderConfig: {
            codec: audioTrack.codec,
            numberOfChannels: 2,
            sampleRate: 48000,
            description: exactArrayBuffer(audioConfig),
          },
        } : undefined,
      );
      firstAudio = false;
    }
    segmentOffsetMicroseconds += Math.max(1, Math.round(selection.durationSeconds * 1_000_000));
  }
  muxer.finalize();
  const raw = new Uint8Array(target.buffer);
  if (!(firstVideoCtoSeconds > 0)) return raw;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const moov = topLevelBoxes(raw, view).find((box) => box.type === "moov");
  assert.ok(moov, "moov box is missing");
  const patchedMoov = insertVideoEditListInMoov(raw.slice(moov.start, moov.start + moov.size), firstVideoCtoSeconds);
  const output = new Uint8Array(raw.length + (patchedMoov.byteLength - moov.size));
  output.set(raw.subarray(0, moov.start), 0);
  output.set(patchedMoov, moov.start);
  return output;
}

test("B-frame stream copy keeps flash and beep content aligned for trim and concat", () => {
  const directory = mkdtempSync(join(tmpdir(), "video-mp4-bframe-av-sync-"));
  try {
    const sourcePath = join(directory, "flash-beep-8s.mp4");
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=black:s=160x90:r=30:d=8,geq=lum='if(eq(mod(N,30),0)*gt(N,0),235,16)':cb=128:cr=128",
      "-f", "lavfi", "-i", "aevalsrc='if(gte(t,1)*lt(mod(t,1),0.033333),0.8*sin(2*PI*1000*t),0)':s=48000:c=stereo:d=8",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-bf", "2",
      "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
      "-shortest", "-movflags", "+faststart", sourcePath,
    ], { timeout: 15_000 });
    const sourceBytes = readFileSync(sourcePath);
    const sourceU8 = new Uint8Array(sourceBytes.buffer, sourceBytes.byteOffset, sourceBytes.byteLength);

    const trim2to6Path = join(directory, "trim-2-6.mp4");
    writeFileSync(trim2to6Path, muxStreamCopyFlashBeepSegments(sourceU8, [{ start: 2, end: 6 }]));
    const trimSync = measureFlashBeepPeakDeltasMs(trim2to6Path);
    assert.ok(trimSync.deltasMs.length >= 4, `trim pairs=${JSON.stringify(trimSync)}`);
    for (const deltaMs of trimSync.deltasMs) {
      assert.ok(Math.abs(deltaMs) <= 25, `trim 2..6s audio-video delta ${deltaMs}ms exceeds 25ms (${JSON.stringify(trimSync.deltasMs)})`);
    }

    const concatPath = join(directory, "concat-16s.mp4");
    writeFileSync(concatPath, muxStreamCopyFlashBeepSegments(sourceU8, [{ start: 0, end: 8 }, { start: 0, end: 8 }]));
    const concatSync = measureFlashBeepPeakDeltasMs(concatPath);
    assert.equal(concatSync.deltasMs.length, 14, `concat pairs=${JSON.stringify(concatSync)}`);
    for (const deltaMs of concatSync.deltasMs) {
      assert.ok(Math.abs(deltaMs) <= 25, `concat audio-video delta ${deltaMs}ms exceeds 25ms (${JSON.stringify(concatSync.deltasMs)})`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("insertVideoEditListInMoov leaves non-positive times and malformed boxes unchanged", () => {
  const garbage = new Uint8Array([0, 0, 0, 12, 109, 111, 111, 118, 1, 2, 3, 4]);
  assert.equal(insertVideoEditListInMoov(garbage, 0.1), garbage);
  assert.equal(insertVideoEditListInMoov(garbage, 0), garbage);
  assert.equal(insertVideoEditListInMoov(garbage, Number.NaN), garbage);
});

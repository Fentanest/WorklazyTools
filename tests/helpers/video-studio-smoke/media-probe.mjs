import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const FFMPEG_TIMEOUT_MS = 300_000;

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
export function readPngSize(bytes) {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) {
    throw new Error("Expected a PNG screenshot");
  }
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}
export async function executableVersion(executable) {
  return (await execFileAsync(executable, ["--version"])).stdout.trim();
}
export async function measureToneFrequencyHz(filePath, startSeconds, durationSeconds) {
  const sampleRate = 48_000;
  const { stdout } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-ss", startSeconds.toFixed(3), "-t", durationSeconds.toFixed(3),
    "-i", filePath,
    "-vn", "-ac", "1", "-ar", String(sampleRate), "-f", "f32le", "pipe:1",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
  const samples = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 4));
  if (samples.length < sampleRate * 0.5) throw new Error(`Not enough decoded audio to measure tone in ${filePath}`);
  let firstCrossing = -1;
  let lastCrossing = -1;
  let crossings = 0;
  for (let index = 1; index < samples.length; index += 1) {
    if (samples[index - 1] <= 0 && samples[index] > 0) {
      const fraction = samples[index] === samples[index - 1]
        ? 0
        : -samples[index - 1] / (samples[index] - samples[index - 1]);
      const time = (index - 1 + fraction) / sampleRate;
      if (firstCrossing < 0) firstCrossing = time;
      if (lastCrossing >= 0) crossings += 1;
      lastCrossing = time;
    }
  }
  if (crossings < 1 || lastCrossing <= firstCrossing) throw new Error(`No tone frequency detected in ${filePath}`);
  return crossings / (lastCrossing - firstCrossing);
}
export async function ffprobeFile(filePath) {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "error",
    "-show_format", "-show_streams", "-show_packets",
    "-show_entries", "stream=index,codec_type,codec_name,width,height,r_frame_rate,sample_rate,duration:format=duration:packet=stream_index,pts_time,dts_time,duration_time,size,flags",
    "-of", "json", filePath,
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 128 * 1024 * 1024 });
  return JSON.parse(stdout);
}
export function streamOfType(probe, codecType) {
  const stream = probe.streams.find((candidate) => candidate.codec_type === codecType);
  if (!stream) throw new Error(`Missing ${codecType} stream`);
  return stream;
}
export function packetsOfStream(probe, streamIndex) {
  return probe.packets.filter((packet) => Number(packet.stream_index) === Number(streamIndex));
}
export function packetSizes(packets) {
  return packets.map((packet) => Number(packet.size));
}
export function syncMetrics(videoPackets, audioPackets, sampleRate) {
  if (!videoPackets.length || !audioPackets.length || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error("Incomplete packet data");
  }
  const firstVideo = videoPackets[0];
  const firstAudio = audioPackets[0];
  const lastVideo = videoPackets.at(-1);
  const lastAudio = audioPackets.at(-1);
  const deltaStartSeconds = Number(firstAudio.pts_time) - Number(firstVideo.pts_time);
  const deltaEndSeconds = Number(lastAudio.pts_time) + Number(lastAudio.duration_time)
    - Number(lastVideo.pts_time) - Number(lastVideo.duration_time);
  return {
    deltaStartSeconds,
    deltaEndSeconds,
    driftSeconds: deltaEndSeconds - deltaStartSeconds,
    driftLimitSeconds: 1024 / sampleRate,
  };
}
export function monotonicDts(packets) {
  return packets.every((packet, index) => {
    const current = Number(packet.dts_time);
    if (!Number.isFinite(current)) return false;
    if (index === 0) return true;
    const previous = Number(packets[index - 1].dts_time);
    return current >= previous;
  });
}
export async function fullDecodeCheck(filePath) {
  try {
    const { stderr } = await execFileAsync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-i", filePath, "-f", "null", "-",
    ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
    return { exitCode: 0, stderr };
  } catch (error) {
    return { exitCode: error.code ?? 1, stderr: String(error.stderr || error.message) };
  }
}
export async function measureTimelineAudioDb(filePath, startSeconds, durationSeconds) {
  const { stderr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "info",
    "-i", filePath,
    "-vn",
    "-af", `aresample=48000:async=1:first_pts=0,apad=whole_dur=${(startSeconds + durationSeconds + 0.5).toFixed(3)},atrim=start=${startSeconds.toFixed(3)}:duration=${durationSeconds.toFixed(3)},volumedetect`,
    "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const match = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  if (!match) throw new Error(`timeline volumedetect mean_volume missing for ${filePath}`);
  return Number(match[1]);
}
export async function measureAudioDb(filePath, startSeconds, durationSeconds) {
  const { stderr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "info",
    "-ss", startSeconds.toFixed(3), "-t", durationSeconds.toFixed(3), "-i", filePath,
    "-vn", "-af", "volumedetect", "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const match = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  if (!match) throw new Error(`volumedetect mean_volume missing for ${filePath}`);
  return Number(match[1]);
}
export async function measureYAvg(filePath, startSeconds, durationSeconds) {
  const { stdout, stderr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-ss", startSeconds.toFixed(3), "-t", durationSeconds.toFixed(3), "-i", filePath,
    "-an", "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const values = [...`${stdout}\n${stderr}`.matchAll(/lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  if (!values.length) throw new Error(`signalstats YAVG missing for ${filePath}`);
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
export async function measureFrameYAvgs(filePath, startSeconds, endSeconds) {
  const { stdout, stderr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath,
    "-an",
    "-vf", `trim=start=${startSeconds.toFixed(6)}:end=${endSeconds.toFixed(6)},signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-`,
    "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const values = [...`${stdout}\n${stderr}`.matchAll(/lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  if (!values.length) throw new Error(`frame signalstats YAVG missing for ${filePath} [${startSeconds}, ${endSeconds}]`);
  return values;
}
export async function measureAllFrameYAvgs(filePath) {
  const { stdout, stderr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath,
    "-an",
    "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
    "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const values = [...`${stdout}\n${stderr}`.matchAll(/lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
  if (!values.length) throw new Error(`all-frame signalstats YAVG missing for ${filePath}`);
  return values;
}
export async function measureRawDecodedAudio(filePath) {
  const sampleRate = 48_000;
  const { stdout: packetJson } = await execFileAsync("ffprobe", [
    "-v", "error", "-select_streams", "a:0",
    "-show_packets", "-show_entries", "packet=pts_time,dts_time,duration_time",
    "-of", "json", filePath,
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const packets = JSON.parse(packetJson).packets ?? [];
  let closePackets = 0;
  for (let index = 1; index < packets.length; index += 1) {
    const prev = Number(packets[index - 1].pts_time);
    const curr = Number(packets[index].pts_time);
    if (Number.isFinite(prev) && Number.isFinite(curr) && curr - prev < 0.005) {
      closePackets += 1;
    }
  }
  // Decode every audio packet sequentially to raw PCM (without timeline async dropping/resampling).
  const { stdout: pcmBuf } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath,
    "-vn", "-ac", "1", "-ar", String(sampleRate),
    "-f", "f32le", "-acodec", "pcm_f32le", "pipe:1",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
  const samples = new Float32Array(pcmBuf.buffer, pcmBuf.byteOffset, Math.floor(pcmBuf.byteLength / 4));
  let maxAbs = 0;
  let activeWindows = 0;
  const windowSize = 480; // 10ms at 48kHz
  for (let offset = 0; offset < samples.length; offset += windowSize) {
    let windowMax = 0;
    const end = Math.min(samples.length, offset + windowSize);
    for (let index = offset; index < end; index += 1) {
      const value = Math.abs(samples[index]);
      if (value > windowMax) windowMax = value;
      if (value > maxAbs) maxAbs = value;
    }
    if (windowMax > 0.02) activeWindows += 1;
  }
  return {
    packetCount: packets.length,
    closePackets,
    decodedDurationSeconds: Number((samples.length / sampleRate).toFixed(3)),
    maxAbs: Number(maxAbs.toFixed(6)),
    activeSeconds: Number((activeWindows * 0.01).toFixed(3)),
  };
}
export async function measureToneOnsetSeconds(filePath, searchStartSeconds, searchDurationSeconds, threshold = 0.05) {
  const sampleRate = 48_000;
  const { stdout } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath,
    "-vn",
    "-af", `aresample=${sampleRate}:async=1:first_pts=0,atrim=start=${searchStartSeconds.toFixed(6)}:duration=${searchDurationSeconds.toFixed(6)}`,
    "-ac", "1", "-ar", String(sampleRate), "-f", "f32le", "pipe:1",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
  const samples = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 4));
  const windowSize = 96; // 2ms RMS window at 48kHz
  for (let offset = 0; offset + windowSize <= samples.length; offset += 24) {
    let sumSq = 0;
    for (let index = 0; index < windowSize; index += 1) {
      const value = samples[offset + index];
      sumSq += value * value;
    }
    if (Math.sqrt(sumSq / windowSize) >= threshold) {
      return searchStartSeconds + offset / sampleRate;
    }
  }
  throw new Error(`No tone onset detected in ${filePath} [${searchStartSeconds}, ${searchStartSeconds + searchDurationSeconds}]`);
}
export async function measureFlashBeepSync(filePath) {
  const { stdout: vOut, stderr: vErr } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath, "-an",
    "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
    "-f", "null", "-",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
  const flashes = [];
  let lastPts = null;
  for (const line of `${vOut}\n${vErr}`.split(/\r?\n/)) {
    const ptsMatch = /pts_time:(-?\d+(?:\.\d+)?)/.exec(line);
    if (ptsMatch) lastPts = Number(ptsMatch[1]);
    const yMatch = /lavfi\.signalstats\.YAVG=(\d+(?:\.\d+)?)/.exec(line);
    if (yMatch && lastPts !== null) {
      if (Number(yMatch[1]) > 120) flashes.push(lastPts);
      lastPts = null;
    }
  }
  const sampleRate = 48_000;
  const { stdout: pcmBuf } = await execFileAsync("ffmpeg", [
    "-hide_banner", "-nostats", "-loglevel", "error",
    "-i", filePath, "-vn",
    "-af", `aresample=${sampleRate}:async=1:first_pts=0`,
    "-ac", "1", "-ar", String(sampleRate), "-f", "f32le", "pipe:1",
  ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
  const samples = new Float32Array(pcmBuf.buffer, pcmBuf.byteOffset, Math.floor(pcmBuf.byteLength / 4));
  const beeps = [];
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
  const deltasMs = [];
  for (const beepCenter of beeps) {
    let bestFlashCenter = null;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (const flashPts of flashes) {
      const flashCenter = flashPts + 1 / 60;
      const diff = Math.abs(beepCenter - flashCenter);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestFlashCenter = flashCenter;
      }
    }
    if (bestFlashCenter !== null && bestDiff < 0.35) {
      deltasMs.push(Number(((beepCenter - bestFlashCenter) * 1000).toFixed(1)));
    }
  }
  const maxAbsDeltaMs = deltasMs.length ? Math.max(...deltasMs.map(Math.abs)) : Number.POSITIVE_INFINITY;
  return { flashCount: flashes.length, beepCount: beeps.length, deltasMs, maxAbsDeltaMs };
}
export async function ffprobeStreamStartTimes(filePath) {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "error", "-show_entries", "stream=codec_type,start_time",
    "-of", "json", filePath,
  ], { timeout: FFMPEG_TIMEOUT_MS });
  const streams = JSON.parse(stdout).streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  if (!video || !audio) throw new Error(`Missing video or audio stream in ${filePath}`);
  return { video: Number(video.start_time), audio: Number(audio.start_time) };
}
export async function ffprobeDuration(filePath) {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "error", "-show_entries", "format=duration",
    "-of", "default=nokey=1:noprint_wrappers=1", filePath,
  ], { timeout: FFMPEG_TIMEOUT_MS });
  return Number(stdout.trim());
}

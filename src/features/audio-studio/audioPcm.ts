import type { AudioDocumentData, AudioSilenceRegion } from "./types";

export interface AudioClipInput {
  name?: string;
  channels: Float32Array[];
  sampleRate: number;
}

export interface AudioPcmResult {
  channels: Float32Array[];
  length: number;
  duration: number;
}

export interface SilenceDetectionOptions {
  thresholdDb?: number;
  minSilenceSeconds?: number;
  paddingSeconds?: number;
}

export function resampleLinear(channel: Float32Array, targetLength: number): Float32Array {
  if (targetLength <= 0) return new Float32Array(0);
  if (channel.length === targetLength) return channel.slice();
  const output = new Float32Array(targetLength);
  if (!channel.length) return output;
  if (channel.length === 1) {
    output.fill(channel[0]);
    return output;
  }
  const scale = channel.length / targetLength;
  for (let index = 0; index < targetLength; index += 1) {
    const position = index * scale;
    const left = Math.min(channel.length - 1, Math.floor(position));
    const right = Math.min(channel.length - 1, left + 1);
    const fraction = position - left;
    output[index] = channel[left] * (1 - fraction) + channel[right] * fraction;
  }
  return output;
}

function alignChannelCount(channels: Float32Array[], targetCount: number) {
  const output: Float32Array[] = [];
  for (let index = 0; index < targetCount; index += 1) {
    const source = channels[Math.min(index, channels.length - 1)] || channels[0];
    output.push(source || new Float32Array(0));
  }
  return output;
}

export function mergeAudioClips(clips: AudioClipInput[], crossfadeSeconds: number): AudioDocumentData {
  if (!clips.length) throw new Error("At least one audio clip is required.");
  const validClips = clips.filter((clip) => clip.channels.length > 0 && clip.sampleRate > 0 && Number.isFinite(clip.sampleRate));
  if (!validClips.length) throw new Error("Audio clips contain no samples.");
  const targetSampleRate = Math.max(...validClips.map((clip) => clip.sampleRate));
  const targetChannels = Math.max(...validClips.map((clip) => clip.channels.length));
  const prepared = validClips.map((clip) => {
    const sourceLength = clip.channels[0]?.length || 0;
    const targetLength = Math.max(1, Math.round(sourceLength * targetSampleRate / clip.sampleRate));
    return alignChannelCount(clip.channels, targetChannels).map((channel) => resampleLinear(channel, targetLength));
  });

  const requestedFade = Number.isFinite(crossfadeSeconds) ? Math.max(0, crossfadeSeconds) : 0;
  const fades: number[] = [];
  let outputLength = prepared[0][0].length;
  for (let index = 1; index < prepared.length; index += 1) {
    const previousLength = prepared[index - 1][0].length;
    const nextLength = prepared[index][0].length;
    const maxFade = Math.floor(Math.min(previousLength, nextLength) / 2);
    const fade = Math.max(0, Math.min(maxFade, Math.round(requestedFade * targetSampleRate)));
    fades.push(fade);
    outputLength += nextLength - fade;
  }

  const output = Array.from({ length: targetChannels }, () => new Float32Array(outputLength));
  for (let channel = 0; channel < targetChannels; channel += 1) output[channel].set(prepared[0][channel], 0);
  let writePosition = prepared[0][0].length;
  for (let index = 1; index < prepared.length; index += 1) {
    const fade = fades[index - 1];
    const clip = prepared[index];
    const clipLength = clip[0].length;
    if (fade > 0) {
      const overlapStart = writePosition - fade;
      for (let channel = 0; channel < targetChannels; channel += 1) {
        const previous = output[channel];
        const next = clip[channel];
        for (let offset = 0; offset < fade; offset += 1) {
          const ratio = (offset + 1) / (fade + 1);
          previous[overlapStart + offset] = previous[overlapStart + offset] * (1 - ratio) + next[offset] * ratio;
        }
      }
      for (let channel = 0; channel < targetChannels; channel += 1) {
        output[channel].set(clip[channel].subarray(fade), writePosition);
      }
      writePosition += clipLength - fade;
    } else {
      for (let channel = 0; channel < targetChannels; channel += 1) {
        output[channel].set(clip[channel], writePosition);
      }
      writePosition += clipLength;
    }
  }

  const firstNamed = validClips.find((clip) => clip.name)?.name;
  const sourceName = firstNamed ? `${firstNamed.replace(/\.[^.]+$/, "")}-merged.wav` : "merged-audio.wav";
  return {
    channels: output,
    sampleRate: targetSampleRate,
    length: outputLength,
    duration: outputLength / targetSampleRate,
    sourceName,
  };
}

export function buildAtempoFilter(speed: number): string {
  if (!Number.isFinite(speed) || speed <= 0) throw new Error("Audio speed must be a positive finite number.");
  const filters: string[] = [];
  let remaining = speed;
  while (remaining > 2) {
    filters.push("atempo=2");
    remaining /= 2;
  }
  while (remaining < 0.5) {
    filters.push("atempo=0.5");
    remaining /= 0.5;
  }
  filters.push(`atempo=${formatTempo(remaining)}`);
  return filters.join(",");
}

function formatTempo(value: number) {
  return value.toFixed(6).replace(/\.?0+$/, "") || "1";
}

export function clampAudioSpeed(speed: number) {
  if (!Number.isFinite(speed)) return 1;
  return Math.max(0.5, Math.min(2, speed));
}

export function detectSilenceRegions(
  channels: Float32Array[],
  sampleRate: number,
  options: SilenceDetectionOptions = {},
): AudioSilenceRegion[] {
  if (!channels.length || !channels[0].length || !Number.isFinite(sampleRate) || sampleRate <= 0) return [];
  const thresholdDb = Math.max(-120, Math.min(0, Number.isFinite(options.thresholdDb) ? options.thresholdDb as number : -40));
  const threshold = 10 ** (thresholdDb / 20);
  const minSilenceSeconds = Math.max(0, Number.isFinite(options.minSilenceSeconds) ? options.minSilenceSeconds as number : 0.5);
  const paddingSeconds = Math.max(0, Number.isFinite(options.paddingSeconds) ? options.paddingSeconds as number : 0.1);
  const minSilenceSamples = Math.max(1, Math.round(minSilenceSeconds * sampleRate));
  const paddingSamples = Math.round(paddingSeconds * sampleRate);
  const length = channels[0].length;
  const regions: AudioSilenceRegion[] = [];
  let runStart = -1;

  const flush = (runEnd: number) => {
    if (runStart < 0) return;
    if (runEnd - runStart >= minSilenceSamples) {
      const start = runStart + paddingSamples;
      const end = runEnd - paddingSamples;
      if (end > start) regions.push({ start, end });
    }
    runStart = -1;
  };

  for (let index = 0; index < length; index += 1) {
    let peak = 0;
    for (let channel = 0; channel < channels.length; channel += 1) {
      const value = Math.abs(channels[channel][index] || 0);
      if (value > peak) peak = value;
    }
    if (peak <= threshold) {
      if (runStart < 0) runStart = index;
    } else {
      flush(index);
    }
  }
  flush(length);
  return regions;
}

export function isEntirelySilent(channels: Float32Array[], thresholdDb = -40) {
  if (!channels.length || !channels[0].length) return false;
  const threshold = 10 ** (Math.max(-120, Math.min(0, thresholdDb)) / 20);
  for (const channel of channels) {
    for (let index = 0; index < channel.length; index += 1) {
      if (Math.abs(channel[index] || 0) > threshold) return false;
    }
  }
  return true;
}

export function removeSilenceRegions(
  channels: Float32Array[],
  sampleRate: number,
  regions: AudioSilenceRegion[],
  crossfadeSamples: number,
): AudioPcmResult {
  if (!channels.length) return { channels: [], length: 0, duration: 0 };
  const totalLength = channels[0].length;
  const normalized = regions
    .map((region) => ({
      start: Math.max(0, Math.min(totalLength, Math.floor(region.start))),
      end: Math.max(0, Math.min(totalLength, Math.floor(region.end))),
    }))
    .filter((region) => region.end > region.start)
    .sort((left, right) => left.start - right.start);
  const merged: AudioSilenceRegion[] = [];
  for (const region of normalized) {
    const last = merged.at(-1);
    if (last && region.start <= last.end) last.end = Math.max(last.end, region.end);
    else merged.push({ ...region });
  }

  const segments: AudioSilenceRegion[] = [];
  let cursor = 0;
  for (const region of merged) {
    if (region.start > cursor) segments.push({ start: cursor, end: region.start });
    cursor = Math.max(cursor, region.end);
  }
  if (cursor < totalLength) segments.push({ start: cursor, end: totalLength });
  if (!segments.length) {
    const empty = channels.map(() => new Float32Array(0));
    return { channels: empty, length: 0, duration: 0 };
  }

  const fadeLimit = Math.max(0, Math.floor(Number.isFinite(crossfadeSamples) ? crossfadeSamples : 0));
  const boundaryFades: number[] = [];
  for (let index = 0; index < segments.length - 1; index += 1) {
    const previousLength = segments[index].end - segments[index].start;
    const nextLength = segments[index + 1].end - segments[index + 1].start;
    boundaryFades.push(Math.min(fadeLimit, Math.floor(previousLength / 2), Math.floor(nextLength / 2)));
  }

  let outputLength = segments.reduce((sum, segment) => sum + (segment.end - segment.start), 0);
  for (const fade of boundaryFades) outputLength -= fade;
  const output = channels.map(() => new Float32Array(outputLength));

  for (let channel = 0; channel < channels.length; channel += 1) {
    const source = channels[channel];
    let write = 0;
    for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
      const segment = segments[segmentIndex];
      const headFade = segmentIndex > 0 ? boundaryFades[segmentIndex - 1] : 0;
      const tailFade = segmentIndex < boundaryFades.length ? boundaryFades[segmentIndex] : 0;
      const bodyStart = segment.start + headFade;
      const bodyEnd = Math.max(bodyStart, segment.end - tailFade);
      const body = source.subarray(bodyStart, bodyEnd);
      output[channel].set(body, write);
      write += body.length;
      if (segmentIndex < boundaryFades.length) {
        const fade = boundaryFades[segmentIndex];
        const nextSegment = segments[segmentIndex + 1];
        const previousStart = segment.end - fade;
        for (let offset = 0; offset < fade; offset += 1) {
          const ratio = (offset + 1) / (fade + 1);
          const previous = source[previousStart + offset] || 0;
          const next = source[nextSegment.start + offset] || 0;
          output[channel][write + offset] = previous * (1 - ratio) + next * ratio;
        }
        write += fade;
      }
    }
  }

  return { channels: output, length: outputLength, duration: sampleRate > 0 ? outputLength / sampleRate : 0 };
}

export function computeWaveformPeaks(channels: Float32Array[], maxPoints = 4000): Float32Array[] {
  const limit = Math.max(1, Math.floor(Number.isFinite(maxPoints) ? maxPoints : 4000));
  if (!channels.length) return [];
  return channels.map((channel) => {
    if (!channel.length) return new Float32Array([0]);
    if (channel.length <= limit) {
      const output = new Float32Array(channel.length);
      for (let index = 0; index < channel.length; index += 1) output[index] = Math.min(1, Math.abs(channel[index] || 0));
      return output;
    }
    const output = new Float32Array(limit);
    const samplesPerPoint = channel.length / limit;
    for (let point = 0; point < limit; point += 1) {
      const start = Math.floor(point * samplesPerPoint);
      const end = Math.min(channel.length, Math.max(start + 1, Math.floor((point + 1) * samplesPerPoint)));
      let peak = 0;
      for (let index = start; index < end; index += 1) {
        const value = Math.abs(channel[index] || 0);
        if (value > peak) peak = value;
      }
      output[point] = Math.min(1, peak);
    }
    return output;
  });
}

export function createSampleAudioDocument(sampleRate = 44_100): AudioDocumentData {
  const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : 44_100;
  const duration = 3.2;
  const length = Math.round(duration * rate);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const twoPi = Math.PI * 2;
  const tone = (time: number) => Math.sin(twoPi * 440 * time) * 0.35;
  const chord = (time: number) => (Math.sin(twoPi * 554.37 * time) + Math.sin(twoPi * 659.25 * time)) * 0.18;
  for (let index = 0; index < length; index += 1) {
    const time = index / rate;
    let value = 0;
    if (time < 0.9) value = tone(time);
    else if (time < 1.9) value = 0;
    else if (time < 2.8) value = chord(time);
    else if (time < duration) value = chord(time) * Math.max(0, Math.min(1, (duration - time) / (duration - 2.8)));
    left[index] = value;
    right[index] = value;
  }
  return {
    channels: [left, right],
    sampleRate: rate,
    length,
    duration: length / rate,
    sourceName: "sample-audio.wav",
  };
}

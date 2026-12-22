import { ToolIntro } from "../../components/ToolIntro";
import {
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  FileAudio2,
  LoaderCircle,
  Pause,
  Play,
  Redo2,
  Repeat2,
  Scissors,
  SlidersHorizontal,
  SkipBack,
  Sparkles,
  Trash2,
  Undo2,
  VolumeX,
  Waves,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useAppliedTheme, getSemanticColors } from "../../theme";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin, { type Region } from "wavesurfer.js/dist/plugins/regions.esm.js";
import TimelinePlugin from "wavesurfer.js/dist/plugins/timeline.esm.js";

import { OperationProgress } from "../../components/OperationProgress";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { UtilityField, UtilityInput, UtilityNotice, UtilityPage, UtilitySectionCard } from "../../components/UtilitySurface";
import { FileDropZone, PageHeader, ToggleRow, formatBytes } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { audioBufferToDocument, audioHistoryLimit, createAudioFileName, formatAudioTime, sniffAudioSampleRate } from "./audioHelpers";
import { acceptsFile } from "../../app/fileAccepts";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { AudioExportPanel, VoiceEffectPanel, type AudioExportFormat, type VoicePreset } from "./AudioStudioPanels";
import { AudioClipPanel, AudioRecordPanel, AudioSilencePanel, AudioSpeedPanel, type AudioRecordMode } from "./AudioStudioW3Panels";
import { computeWaveformPeaks, createSampleAudioDocument, detectSilenceRegions, isEntirelySilent, mergeAudioClips } from "./audioPcm";
import { runAudioProcessor, terminateAudioProcessorSession } from "./audioProcessorClient";
import type { AudioClipItem, AudioClipboardData, AudioDocumentData, AudioEditCommand, AudioProcessorResult, AudioVoiceEffectSettings } from "./types";
import { useAudioDocument } from "./useAudioDocument";

interface AudioSelection {
  start: number;
  end: number;
}

const MIN_SELECTION_SECONDS = 0.01;
const ZOOM_LEVELS = [12, 24, 48, 96, 180, 300] as const;
const VOICE_PRESET_PITCH: Record<Exclude<VoicePreset, "robot" | "custom">, number> = { low: -4, high: 4, child: 7 };

import { DirectEntryConfirmation, DirectEntryNotice } from "../../components/DirectEntryNotice";
import { audioDirectDirty, type AudioDirectPreset } from "./audioDirect";
import { useAudioDirect } from "./audioDirectLifecycle";
export function AudioStudioPage({ preset }: { preset?: AudioDirectPreset }) {
  const { t, i18n } = useTranslation("features");
  const language = i18n.language === "en" ? "en" : "ko";
  const [decoding, setDecoding] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [clips, setClips] = useState<AudioClipItem[]>([]);
  const [crossfadeSeconds, setCrossfadeSeconds] = useState(0.5);
  const { document, documentRef, replaceDocument, prepareDecode, decodeFile, isCurrentDecode, cancelDecode } = useAudioDocument();
  const [selection, setSelection] = useState<AudioSelection>();
  const [clipboard, setClipboard] = useState<AudioClipboardData>();
  const [undoHistory, setUndoHistory] = useState<AudioDocumentData[]>([]);
  const [redoHistory, setRedoHistory] = useState<AudioDocumentData[]>([]);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [zoomIndex, setZoomIndex] = useState(1);
  const [exportFormat, setExportFormat] = useState<AudioExportFormat>("wav");
  const [mp3Bitrate, setMp3Bitrate] = useState<128 | 192 | 256 | 320>(192);
  const [stripMetadata, setStripMetadata] = useState(true);
  const [gain, setGain] = useState(1);
  const [exportSelection, setExportSelection] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [speedSelectionOnly, setSpeedSelectionOnly] = useState(false);
  const [thresholdDb, setThresholdDb] = useState(-40);
  const [minSilenceSeconds, setMinSilenceSeconds] = useState(0.5);
  const [paddingSeconds, setPaddingSeconds] = useState(0.1);
  const [silenceMessage, setSilenceMessage] = useState("");
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [recordMode, setRecordMode] = useState<AudioRecordMode>("new");
  const recordModeRef = useRef<AudioRecordMode>("new");
  const [voicePreset, setVoicePreset] = useState<VoicePreset>("low");
  const [customPitch, setCustomPitch] = useState(0);
  const voicePresetRef = useRef<VoicePreset>("low");
  const customPitchRef = useRef(0);
  const [effectPreviewUrl, setEffectPreviewUrl] = useState("");
  const [lastResult, setLastResult] = useState("");
  const theme = useAppliedTheme();
  const [audioFailure, setAudioFailure] = useState("");
  const progress = useOperationProgress();
  const documentReady = Boolean(document);

  const waveformContainerRef = useRef<HTMLDivElement>(null);
  const wavesurferRef = useRef<WaveSurfer | undefined>(undefined);
  const regionsRef = useRef<RegionsPlugin | undefined>(undefined);
  const dragSelectionCleanupRef = useRef<(() => void) | undefined>(undefined);
  const selectionRef = useRef<AudioSelection | undefined>(undefined);
  const loopRef = useRef(false);
  const effectPreviewUrlRef = useRef("");
  const effectPreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeControllerRef = useRef<AbortController | undefined>(undefined);
  const pendingDecodeFile = useRef<File | undefined>(undefined);
  const inputTask = useRef<Promise<void>>(Promise.resolve());
  const resumeGeneration = useRef(0);
  const waveLoadGenerationRef = useRef(0);
  const clipIdRef = useRef(0);
  const mediaRecorderRef = useRef<MediaRecorder | undefined>(undefined);
  const mediaStreamRef = useRef<MediaStream | undefined>(undefined);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | undefined>(undefined);
  const recordDiscardRef = useRef(false);
  const unmountedRef = useRef(false);
  useEffect(() => () => { resumeGeneration.current += 1; }, []);
  const direct = useAudioDirect(preset, audioDirectDirty({ document, undoHistory, redoHistory, busy: progress.status === "running", decoding, lastResult, clips }), next => {
    const resume = pendingDecodeFile.current;
    const generation = ++resumeGeneration.current;
    cancelDecode();
    activeControllerRef.current?.abort();
    if (resume) void inputTask.current.then(() => { if (generation === resumeGeneration.current) void openSingleFileRef.current?.(resume); });
    terminateAudioProcessorSession();
    setDecoding(false);
    progress.reset();
    setLastResult("");
    setExportSelection(next?.purpose === "trim" && Boolean(selectionRef.current));
  });
  const handleFilesRef = useRef<((files: File[]) => Promise<void>) | undefined>(undefined);
  const openSingleFileRef = useRef<((file: File) => Promise<void>) | undefined>(undefined);
  const restoreHistoryRef = useRef<(direction: "undo" | "redo") => Promise<void>>(async () => undefined);
  const togglePlaybackRef = useRef<() => Promise<void>>(async () => undefined);
  const applyEditRef = useRef<(command: AudioEditCommand) => Promise<void>>(async () => undefined);

  useEffect(() => { selectionRef.current = selection; }, [selection]);
  useEffect(() => { loopRef.current = loop; }, [loop]);

  const clearEffectPreview = useCallback(() => {
    effectPreviewAudioRef.current?.pause();
    effectPreviewAudioRef.current = null;
    const previousUrl = effectPreviewUrlRef.current;
    effectPreviewUrlRef.current = "";
    setEffectPreviewUrl("");
    if (previousUrl) URL.revokeObjectURL(previousUrl);
  }, []);

  const commitSelection = useCallback((next: AudioSelection | undefined) => {
    selectionRef.current = next;
    setSelection(next);
    if (!next) setExportSelection(false);
  }, []);

  const showSelectionRegion = useCallback((next: AudioSelection | undefined) => {
    commitSelection(next);
    const regions = regionsRef.current;
    if (!regions) return;
    regions.clearRegions();
    if (next && next.end - next.start >= MIN_SELECTION_SECONDS) {
      regions.addRegion({
        start: next.start,
        end: next.end,
        color: getSemanticColors().region,
        drag: true,
        resize: true,
        minLength: MIN_SELECTION_SECONDS,
      });
    }
  }, [commitSelection]);

  const releaseWaveformSource = useCallback(() => {
    waveLoadGenerationRef.current += 1;
    const wavesurfer = wavesurferRef.current;
    if (!wavesurfer) return;
    wavesurfer.pause();
    const media = getWebAudioMedia(wavesurfer);
    if (media) media.buffer = null;
    wavesurfer.empty();
  }, []);

  const clearRecordTimer = useCallback(() => {
    if (recordTimerRef.current !== undefined) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = undefined;
    }
  }, []);

  const stopRecordingTracks = useCallback(() => {
    const stream = mediaStreamRef.current;
    mediaStreamRef.current = undefined;
    stream?.getTracks().forEach((track) => track.stop());
  }, []);

  const resetRecordingState = useCallback(() => {
    clearRecordTimer();
    mediaRecorderRef.current = undefined;
    recordChunksRef.current = [];
    setRecording(false);
    setRecordSeconds(0);
  }, [clearRecordTimer]);

  const decodeClipFile = useCallback(async (file: File): Promise<AudioClipItem> => {
    const bytes = await file.arrayBuffer();
    const sampleRate = sniffAudioSampleRate(bytes, file.name);
    const context = new AudioContext(sampleRate ? { sampleRate } : undefined);
    try {
      const decoded = await context.decodeAudioData(bytes);
      const decodedDocument = audioBufferToDocument(decoded, file.name);
      return {
        id: `clip-${++clipIdRef.current}`,
        name: file.name,
        channels: decodedDocument.channels,
        sampleRate: decodedDocument.sampleRate,
        length: decodedDocument.length,
        duration: decodedDocument.duration,
      };
    } finally {
      await context.close().catch(() => undefined);
    }
  }, []);

  const applyRecordedDocument = useCallback((recorded: AudioDocumentData) => {
    const current = documentRef.current;
    if (recordModeRef.current === "append" && current) {
      const merged = mergeAudioClips([
        { name: current.sourceName, channels: current.channels, sampleRate: current.sampleRate },
        { name: recorded.sourceName, channels: recorded.channels, sampleRate: recorded.sampleRate },
      ], 0);
      const limit = audioHistoryLimit(current);
      setUndoHistory((history) => [...history, { ...current, selection: selectionRef.current }].slice(-limit));
      setRedoHistory([]);
      replaceDocument(merged);
      commitSelection(clampSelection(selectionRef.current, merged.duration) || defaultSelection(merged.duration));
      const message = t("audio.record.appended");
      progress.succeed(message);
      setLastResult(message);
      return;
    }
    releaseWaveformSource();
    setFiles([]);
    setClipboard(undefined);
    setUndoHistory([]);
    setRedoHistory([]);
    setLastResult("");
    clearEffectPreview();
    commitSelection(undefined);
    regionsRef.current?.clearRegions();
    replaceDocument(recorded);
    commitSelection(defaultSelection(recorded.duration));
    const message = t("audio.record.loaded");
    progress.succeed(message);
    setLastResult(message);
  }, [clearEffectPreview, commitSelection, documentRef, progress, releaseWaveformSource, replaceDocument, t]);

  const startRecording = useCallback(async () => {
    setAudioFailure("");
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setAudioFailure(t("audio.record.unsupported"));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (unmountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mediaStreamRef.current = stream;
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      recordChunksRef.current = [];
      recordDiscardRef.current = false;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        setAudioFailure(t("audio.record.failed"));
        stopRecordingTracks();
        resetRecordingState();
      };
      recorder.onstop = () => {
        const chunks = recordChunksRef.current;
        const mimeType = recorder.mimeType || chunks[0]?.type || "audio/webm";
        const discard = recordDiscardRef.current;
        stopRecordingTracks();
        resetRecordingState();
        if (discard) return;
        const blob = new Blob(chunks, { type: mimeType });
        if (!blob.size) {
          setAudioFailure(t("audio.record.empty"));
          return;
        }
        void (async () => {
          progress.start(t("audio.record.decoding"));
          try {
            const recorded = await decodeAudioBlob(blob);
            if (unmountedRef.current) return;
            applyRecordedDocument(recorded);
          } catch (error) {
            progress.fail(toAudioError(error, t));
          }
        })();
      };
      recorder.start();
      setRecording(true);
      setRecordSeconds(0);
      const startedAt = Date.now();
      clearRecordTimer();
      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((Date.now() - startedAt) / 1000);
      }, 200);
    } catch (error) {
      stopRecordingTracks();
      const name = error instanceof DOMException ? error.name : error instanceof Error ? error.name : "";
      if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") setAudioFailure(t("audio.record.permissionDenied"));
      else if (name === "NotFoundError" || name === "DevicesNotFoundError") setAudioFailure(t("audio.record.noDevice"));
      else setAudioFailure(t("audio.record.failed"));
    }
  }, [applyRecordedDocument, clearRecordTimer, progress, resetRecordingState, stopRecordingTracks, t]);

  const stopRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    recordDiscardRef.current = false;
    clearRecordTimer();
    setRecording(false);
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        stopRecordingTracks();
        resetRecordingState();
        setAudioFailure(t("audio.record.failed"));
      }
    } else {
      stopRecordingTracks();
      resetRecordingState();
    }
  }, [clearRecordTimer, resetRecordingState, stopRecordingTracks, t]);

  const cancelRecording = useCallback(() => {
    recordDiscardRef.current = true;
    clearRecordTimer();
    stopRecordingTracks();
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // Tracks are already stopped; reset state below.
      }
    }
    resetRecordingState();
  }, [clearRecordTimer, resetRecordingState, stopRecordingTracks]);


  useEffect(() => {
    const wavesurfer = wavesurferRef.current;
    const regions = regionsRef.current;
    if (!wavesurfer || !regions) return;
    const colors = getSemanticColors();
    wavesurfer.setOptions({ waveColor: colors.wave, progressColor: colors.progress, cursorColor: colors.cursor });
    
    // Update existing regions
    regions.getRegions().forEach(region => {
      region.setOptions({ color: colors.region });
    });
    
    // Update drag selection color
    dragSelectionCleanupRef.current?.();
    dragSelectionCleanupRef.current = regions.enableDragSelection({
      color: colors.region,
      drag: true,
      resize: true,
      minLength: MIN_SELECTION_SECONDS,
    }, 4);
  }, [theme]);

  useEffect(() => {
    const container = waveformContainerRef.current;
    if (!container) return;
    let regions: RegionsPlugin | undefined;
    let timeline: TimelinePlugin | undefined;
    let wavesurfer: WaveSurfer;
    try {
      regions = RegionsPlugin.create();
      timeline = TimelinePlugin.create({
        height: 28,
        style: { color: "#777783", fontSize: "12px" },
        formatTimeCallback: (seconds) => formatTimelineLabel(seconds),
      });
      wavesurfer = WaveSurfer.create({
        container,
        height: 190,
        backend: "WebAudio",
        waveColor: getSemanticColors().wave,
        progressColor: getSemanticColors().progress,
        cursorColor: getSemanticColors().cursor,
        cursorWidth: 2,
        barWidth: 2,
        barGap: 1,
        barRadius: 2,
        minPxPerSec: ZOOM_LEVELS[zoomIndex],
        normalize: true,
        autoScroll: true,
        autoCenter: true,
        dragToSeek: true,
        plugins: [regions, timeline],
      });
    } catch (error) {
      // React catches effect errors at the route boundary. Release partial setup.
      timeline?.destroy();
      regions?.destroy();
      throw error;
    }
    wavesurferRef.current = wavesurfer;
    regionsRef.current = regions;
    const activeRegions = regions;
    dragSelectionCleanupRef.current = regions.enableDragSelection({
      color: getSemanticColors().region,
      drag: true,
      resize: true,
      minLength: MIN_SELECTION_SECONDS,
    }, 4);
    const unsubscribeCreated = regions.on("region-created", (region) => {
      activeRegions.getRegions().filter((candidate) => candidate.id !== region.id).forEach((candidate) => candidate.remove());
      commitSelection(regionSelection(region));
    });
    const unsubscribeUpdated = regions.on("region-updated", (region) => commitSelection(regionSelection(region)));
    const unsubscribeRegionOut = regions.on("region-out", (region) => {
      if (loopRef.current && wavesurfer.isPlaying() && selectionRef.current?.end === region.end) region.play(true);
    });
    const unsubscribeReady = wavesurfer.on("ready", (duration) => {
      setCurrentTime(0);
      const desired = clampSelection(selectionRef.current || defaultSelection(duration), duration);
      showSelectionRegion(desired);
    });
    const unsubscribeTime = wavesurfer.on("timeupdate", setCurrentTime);
    const unsubscribePlay = wavesurfer.on("play", () => setIsPlaying(true));
    const unsubscribePause = wavesurfer.on("pause", () => setIsPlaying(false));
    const unsubscribeFinish = wavesurfer.on("finish", () => {
      setIsPlaying(false);
      if (!loopRef.current || selectionRef.current) return;
      wavesurfer.setTime(0);
      void wavesurfer.play().catch(() => setAudioFailure(t("audio.status.waveOpen")));
    });
    const unsubscribeError = wavesurfer.on("error", (error) => {
      if (isExpectedMediaAbort(error)) return;
      setAudioFailure(t("audio.status.waveOpen"));
    });
    return () => {
      dragSelectionCleanupRef.current?.();
      unsubscribeCreated();
      unsubscribeUpdated();
      unsubscribeRegionOut();
      unsubscribeReady();
      unsubscribeTime();
      unsubscribePlay();
      unsubscribePause();
      unsubscribeFinish();
      unsubscribeError();
      regionsRef.current = undefined;
      wavesurferRef.current = undefined;
      wavesurfer.destroy();
    };
  }, [commitSelection, documentReady, showSelectionRegion, t]);

  useEffect(() => {
    const wavesurfer = wavesurferRef.current;
    if (!wavesurfer || !document) return;
    let cancelled = false;
    const generation = ++waveLoadGenerationRef.current;
    wavesurfer.pause();
    const previousMedia = getWebAudioMedia(wavesurfer);
    if (previousMedia) previousMedia.buffer = null;
    const peaks = computeWaveformPeaks(document.channels);
    void (async () => {
      try {
        await wavesurfer.load("", peaks, document.duration);
        if (cancelled || generation !== waveLoadGenerationRef.current) return;
        const media = getWebAudioMedia(wavesurfer);
        const audioContext = media?.audioContext;
        if (!media || !audioContext) return;
        const audioBuffer = audioContext.createBuffer(document.channels.length, document.length, document.sampleRate);
        document.channels.forEach((channel, index) => audioBuffer.getChannelData(index).set(channel));
        media.buffer = audioBuffer;
        wavesurfer.setTime(0);
        setCurrentTime(0);
      } catch (error) {
        if (isExpectedMediaAbort(error)) return;
        setAudioFailure(t("audio.status.waveDisplay"));
      }
    })();
    return () => { cancelled = true; };
  }, [document, t]);

  useEffect(() => () => {
    activeControllerRef.current?.abort();
    terminateAudioProcessorSession();
    cancelDecode();
    effectPreviewAudioRef.current?.pause();
    effectPreviewAudioRef.current = null;
    if (effectPreviewUrlRef.current) URL.revokeObjectURL(effectPreviewUrlRef.current);
    selectionRef.current = undefined;
  }, [cancelDecode]);

  useEffect(() => () => {
    unmountedRef.current = true;
    recordDiscardRef.current = true;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      try { recorder.stop(); } catch { /* ignore */ }
    }
    clearRecordTimer();
    const stream = mediaStreamRef.current;
    mediaStreamRef.current = undefined;
    stream?.getTracks().forEach((track) => track.stop());
  }, [clearRecordTimer]);

  useEffect(() => {
    clearEffectPreview();
  }, [clearEffectPreview, customPitch, selection?.end, selection?.start, voicePreset]);

  useEffect(() => {
    setSilenceMessage("");
  }, [document, thresholdDb, minSilenceSeconds, paddingSeconds]);

  const openSingleFile = async (file: File) => {
    setAudioFailure("");
    if (!isSupportedAudio(file)) {
      progress.start(t("audio.status.checking"));
      progress.fail(t("audio.status.unsupported"));
      return;
    }
    activeControllerRef.current?.abort();
    terminateAudioProcessorSession();
    const controller = new AbortController();
    activeControllerRef.current = controller;
    pendingDecodeFile.current = file;
    setDecoding(true);
    const generation = await prepareDecode();
    if (controller.signal.aborted) return;
    releaseWaveformSource();

    setFiles([file]);
    setClipboard(undefined);
    setUndoHistory([]);
    setRedoHistory([]);
    setLastResult("");
    clearEffectPreview();
    commitSelection(undefined);
    regionsRef.current?.clearRegions();
    progress.start(t("audio.status.decoding", { name: file.name }));
    try {
      const nextDocument = await decodeFile(file, generation, controller.signal, () => progress.update(22, t("audio.status.webAudio")));
      if (!nextDocument) return;
      if (controller.signal.aborted || !isCurrentDecode(generation)) return;
      replaceDocument(nextDocument);
      const initialSelection = defaultSelection(nextDocument.duration);
      commitSelection(initialSelection);
      if (direct.acceptedPreset?.purpose === "trim") setExportSelection(Boolean(initialSelection));
      progress.succeed(t("audio.status.ready", { name: file.name }));
      setLastResult(`${formatAudioTime(nextDocument.duration)} · ${t("audio.channels", { count: nextDocument.channels.length })} · ${nextDocument.sampleRate.toLocaleString(i18n.language)}Hz`);
    } catch (error) {
      if (isCurrentDecode(generation)) progress.fail(error instanceof DOMException && error.name === "AbortError" ? t("audio.status.cancelled") : toAudioError(error, t));
    } finally {
      if (activeControllerRef.current === controller) { activeControllerRef.current = undefined; setDecoding(false); pendingDecodeFile.current = undefined; }
    }
  };

  const addClipsFromFiles = async (incoming: File[]) => {
    setAudioFailure("");
    const supported = incoming.filter(isSupportedAudio);
    if (!supported.length) {
      progress.start(t("audio.status.checking"));
      progress.fail(t("audio.status.unsupported"));
      return;
    }
    const currentDocument = documentRef.current;
    const seedClip: AudioClipItem | undefined = clips.length === 0 && currentDocument && supported.length === 1
      ? {
          id: `clip-${++clipIdRef.current}`,
          name: currentDocument.sourceName,
          channels: currentDocument.channels,
          sampleRate: currentDocument.sampleRate,
          length: currentDocument.length,
          duration: currentDocument.duration,
        }
      : undefined;
    setFiles((current) => [...current, ...supported]);
    progress.start(t("audio.clips.decoding", { name: supported[0].name }));
    try {
      const decoded: AudioClipItem[] = [];
      for (let index = 0; index < supported.length; index += 1) {
        progress.update(10 + Math.round((index / supported.length) * 80), t("audio.clips.decoding", { name: supported[index].name }));
        decoded.push(await decodeClipFile(supported[index]));
      }
      setClips((current) => [...(seedClip ? [seedClip] : []), ...current, ...decoded]);
      const message = t("audio.clips.ready", { count: decoded.length + (seedClip ? 1 : 0) });
      progress.succeed(message);
      setLastResult(message);
    } catch (error) {
      progress.fail(toAudioError(error, t));
    }
  };

  const handleFiles = (incoming: File[]): Promise<void> => {
    const supported = incoming.filter(isSupportedAudio);
    if (!supported.length) {
      progress.start(t("audio.status.checking"));
      progress.fail(t("audio.status.unsupported"));
      return Promise.resolve();
    }
    if (supported.length === 1 && !documentRef.current && clips.length === 0) {
      const task = openSingleFile(supported[0]);
      inputTask.current = task;
      return task;
    }
    const task = addClipsFromFiles(supported);
    inputTask.current = task;
    return task;
  };
  openSingleFileRef.current = openSingleFile;
  handleFilesRef.current = handleFiles;

  const handoffGeneration = useRef(0);
  useHandoffReceiver("audio-studio", {
    kind: "inspection",
    invalidate: () => {
      handoffGeneration.current++;
      activeControllerRef.current?.abort();
      pendingDecodeFile.current = undefined;
      setDecoding(false);
    },
    receive: async (entry, context) => {
      const epoch = ++handoffGeneration.current;
      const file = entry.files[0];
      if (entry.files.length !== 1 || !acceptsFile("audio-studio", file)) {
        return { status: "rejected", accepted: [], rejected: entry.files.map(item => ({ file: item, reasonCode: "inspection" })) };
      }
      await openSingleFile(file);
      if (context.signal.aborted || epoch !== handoffGeneration.current) return { status: "cancelled", accepted: [], rejected: [] };
      return { status: "accepted", accepted: [file], rejected: [] };
    },
  });

  useEffect(() => {
    const handoffId = new URLSearchParams(window.location.search).get("handoff");
    if (!handoffId || !/^[a-zA-Z0-9-]{8,100}$/.test(handoffId)) return;
    if (!("BroadcastChannel" in window)) { setAudioFailure(t("audio.status.handoffUnavailable")); return; }
    let channel: BroadcastChannel;
    try { channel = new BroadcastChannel(`worklazy-audio-handoff-${handoffId}`); }
    catch { setAudioFailure(t("audio.status.handoffUnavailable")); return; }
    let received = false;
    const announceReady = () => {
      if (!received) {
        try { channel.postMessage({ type: "ready" }); }
        catch { received = true; window.clearInterval(readyInterval); channel.close(); setAudioFailure(t("audio.status.handoffUnavailable")); }
      }
    };
    channel.onmessage = async (event: MessageEvent<{ type?: string; blob?: unknown; fileName?: unknown; mimeType?: unknown; lastModified?: unknown }>) => {
      if (received || event.data?.type !== "audio-file" || !(event.data.blob instanceof Blob)) return;
      received = true;
      const fileName = typeof event.data.fileName === "string" && event.data.fileName ? event.data.fileName : "video-studio-audio.mp3";
      const mimeType = typeof event.data.mimeType === "string" ? event.data.mimeType : event.data.blob.type;
      const lastModified = typeof event.data.lastModified === "number" ? event.data.lastModified : Date.now();
      const file = new File([event.data.blob], fileName, { type: mimeType, lastModified });
      window.clearInterval(readyInterval);
      try {
        await openSingleFileRef.current?.(file);
        channel.postMessage({ type: "received" });
      } catch { setAudioFailure(t("audio.status.handoffUnavailable")); }
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.hash}`);
      channel.close();
    };
    channel.onmessageerror = () => { received = true; window.clearInterval(readyInterval); channel.close(); setAudioFailure(t("audio.status.handoffUnavailable")); };
    const readyInterval = window.setInterval(announceReady, 500);
    announceReady();
    return () => {
      received = true;
      window.clearInterval(readyInterval);
      channel.close();
    };
  }, [t]);

  const moveClip = (index: number, direction: -1 | 1) => {
    setClips((current) => {
      const target = index + direction;
      if (index < 0 || index >= current.length || target < 0 || target >= current.length) return current;
      const next = current.slice();
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const removeClip = (index: number) => {
    setClips((current) => current.filter((_, itemIndex) => itemIndex !== index));
  };

  const reorderClips = (from: number, to: number) => {
    setClips((current) => {
      if (from < 0 || from >= current.length || to < 0 || to >= current.length || from === to) return current;
      const next = current.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  const mergeClips = () => {
    if (clips.length < 2) {
      setLastResult(t("audio.clips.mergeNeedTwo"));
      return;
    }
    const currentDocument = documentRef.current;
    const currentSelection = selectionRef.current;
    progress.start(t("audio.clips.merging"));
    try {
      const merged = mergeAudioClips(clips.map((clip) => ({ name: clip.name, channels: clip.channels, sampleRate: clip.sampleRate })), crossfadeSeconds);
      if (currentDocument) {
        const limit = audioHistoryLimit(currentDocument);
        setUndoHistory((history) => [...history, { ...currentDocument, selection: currentSelection }].slice(-limit));
      } else {
        setUndoHistory([]);
      }
      setRedoHistory([]);
      setClipboard(undefined);
      clearEffectPreview();
      replaceDocument(merged);
      commitSelection(defaultSelection(merged.duration));
      const message = t("audio.clips.mergeDone", { count: clips.length });
      progress.succeed(message);
      setLastResult(message);
    } catch (error) {
      progress.fail(toAudioError(error, t));
    }
  };

  const generateSample = () => {
    setAudioFailure("");
    cancelDecode();
    activeControllerRef.current?.abort();
    terminateAudioProcessorSession();
    setDecoding(false);
    pendingDecodeFile.current = undefined;
    const sample = createSampleAudioDocument();
    releaseWaveformSource();
    setFiles([]);
    setClips([]);
    setClipboard(undefined);
    setUndoHistory([]);
    setRedoHistory([]);
    setLastResult("");
    clearEffectPreview();
    commitSelection(undefined);
    regionsRef.current?.clearRegions();
    replaceDocument(sample);
    commitSelection(defaultSelection(sample.duration));
    progress.start(t("audio.sample.loading"));
    progress.succeed(t("audio.sample.loaded"));
    setLastResult(`${formatAudioTime(sample.duration)} · ${t("audio.channels", { count: sample.channels.length })} · ${sample.sampleRate.toLocaleString(i18n.language)}Hz`);
  };

  const applySpeed = async () => {
    const currentDocument = documentRef.current;
    if (!currentDocument) return;
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
      setAudioFailure(t("audio.speed.invalid"));
      return;
    }
    const currentSelection = selectionRef.current;
    const useSelection = speedSelectionOnly && Boolean(currentSelection) && (currentSelection?.end || 0) - (currentSelection?.start || 0) >= MIN_SELECTION_SECONDS;
    const controller = new AbortController();
    activeControllerRef.current = controller;
    wavesurferRef.current?.pause();
    progress.start(t("audio.edit.APPLY_SPEED"));
    setLastResult("");
    try {
      const result = await runAudioProcessor({
        command: "APPLY_SPEED",
        document: currentDocument,
        speed,
        start: useSelection && currentSelection ? currentSelection.start : undefined,
        end: useSelection && currentSelection ? currentSelection.end : undefined,
        language,
      }, progress.update, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.channels) throw new Error(t("audio.status.missingResult"));
      const nextDocument = resultDocument(currentDocument, result);
      const limit = audioHistoryLimit(currentDocument);
      setUndoHistory((history) => [...history, { ...currentDocument, selection: currentSelection }].slice(-limit));
      setRedoHistory([]);
      replaceDocument(nextDocument);
      commitSelection(clampSelection(currentSelection, nextDocument.duration) || defaultSelection(nextDocument.duration));
      const message = t("audio.speed.done", { speed: speed.toFixed(2) });
      progress.succeed(message);
      setLastResult(message);
    } catch (error) {
      if (controller.signal.aborted) return;
      progress.fail(error instanceof DOMException && error.name === "AbortError" ? t("audio.status.cancelled") : toAudioError(error, t));
    } finally {
      if (activeControllerRef.current === controller) activeControllerRef.current = undefined;
    }
  };

  const removeSilence = async () => {
    const currentDocument = documentRef.current;
    if (!currentDocument) return;
    if (isEntirelySilent(currentDocument.channels, thresholdDb)) {
      setSilenceMessage(t("audio.silence.allSilent"));
      return;
    }
    const regions = detectSilenceRegions(currentDocument.channels, currentDocument.sampleRate, { thresholdDb, minSilenceSeconds, paddingSeconds });
    if (!regions.length) {
      setSilenceMessage(t("audio.silence.none"));
      return;
    }
    setSilenceMessage("");
    const currentSelection = selectionRef.current;
    const controller = new AbortController();
    activeControllerRef.current = controller;
    wavesurferRef.current?.pause();
    progress.start(t("audio.edit.REMOVE_SILENCE"));
    setLastResult("");
    try {
      const result = await runAudioProcessor({
        command: "REMOVE_SILENCE",
        document: currentDocument,
        silenceRegions: regions,
        crossfadeSamples: Math.max(1, Math.round(currentDocument.sampleRate * 0.005)),
        language,
      }, progress.update, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.channels) throw new Error(t("audio.status.missingResult"));
      const nextDocument = resultDocument(currentDocument, result);
      const limit = audioHistoryLimit(currentDocument);
      setUndoHistory((history) => [...history, { ...currentDocument, selection: currentSelection }].slice(-limit));
      setRedoHistory([]);
      replaceDocument(nextDocument);
      commitSelection(clampSelection(currentSelection, nextDocument.duration) || defaultSelection(nextDocument.duration));
      const removed = Math.max(0, currentDocument.duration - nextDocument.duration);
      const message = t("audio.silence.removed", { count: regions.length, duration: formatAudioTime(removed) });
      progress.succeed(message);
      setLastResult(message);
    } catch (error) {
      if (controller.signal.aborted) return;
      progress.fail(error instanceof DOMException && error.name === "AbortError" ? t("audio.status.cancelled") : toAudioError(error, t));
    } finally {
      if (activeControllerRef.current === controller) activeControllerRef.current = undefined;
    }
  };

  const applyEdit = async (command: AudioEditCommand) => {
    const currentDocument = documentRef.current;
    const currentSelection = selectionRef.current;
    if (!currentDocument) return;
    if (command !== "PASTE" && (!currentSelection || currentSelection.end - currentSelection.start < MIN_SELECTION_SECONDS)) {
      progress.start(t("audio.status.selecting"));
      progress.fail(t("audio.status.selectRegion"));
      return;
    }
    if (command === "PASTE" && !clipboard) {
      progress.start(t("audio.status.checkingClipboard"));
      progress.fail(t("audio.status.copyFirst"));
      return;
    }
    const controller = new AbortController();
    activeControllerRef.current = controller;
    const editCursor = wavesurferRef.current?.getCurrentTime() || 0;
    if (command === "PASTE") wavesurferRef.current?.pause();
    progress.start(editLabel(command, t));
    setLastResult("");
    try {
      const result = await runAudioProcessor({
        command,
        document: currentDocument,
        start: currentSelection?.start,
        end: currentSelection?.end,
        cursor: editCursor,
        clipboard,
        gain,
        language,
      }, progress.update, controller.signal);
      if (controller.signal.aborted) return;
      if (command === "COPY") {
        if (result.clipboard) setClipboard(result.clipboard);
        progress.succeed(t("audio.status.copied", { duration: formatAudioTime(result.clipboard?.duration || 0) }));
        return;
      }
      if (!result.channels) throw new Error(t("audio.status.missingResult"));
      const nextDocument = resultDocument(currentDocument, result);
      const limit = audioHistoryLimit(currentDocument);
      setUndoHistory((history) => [...history, { ...currentDocument, selection: currentSelection }].slice(-limit));
      setRedoHistory([]);
      if (result.clipboard) setClipboard(result.clipboard);
      replaceDocument(nextDocument);
      const nextSelection = selectionAfterEdit(command, currentSelection, clipboard, nextDocument.duration, editCursor);
      commitSelection(nextSelection);
      progress.succeed(t("audio.status.done", { action: editLabel(command, t).replace("…", "") }));
      setLastResult(t("audio.status.edited", { duration: formatAudioTime(nextDocument.duration), count: Math.min(undoHistory.length + 1, limit) }));
    } catch (error) {
      if (controller.signal.aborted) return;
      progress.fail(error instanceof DOMException && error.name === "AbortError" ? t("audio.status.cancelled") : toAudioError(error, t));
    } finally {
      if (activeControllerRef.current === controller) activeControllerRef.current = undefined;
    }
  };

  const restoreHistory = async (direction: "undo" | "redo") => {
    const currentDocument = documentRef.current;
    const source = direction === "undo" ? undoHistory : redoHistory;
    const target = source.at(-1);
    if (!currentDocument || !target) return;
    activeControllerRef.current?.abort();
    progress.start(direction === "undo" ? t("audio.status.restoringUndo") : t("audio.status.restoringRedo"));
    if (direction === "undo") {
      setUndoHistory((history) => history.slice(0, -1));
      setRedoHistory((history) => [...history, currentDocument].slice(-audioHistoryLimit(currentDocument)));
    } else {
      setRedoHistory((history) => history.slice(0, -1));
      setUndoHistory((history) => [...history, currentDocument].slice(-audioHistoryLimit(currentDocument)));
    }
    replaceDocument(target);
    commitSelection(clampSelection(target.selection, target.duration) || defaultSelection(target.duration));
    progress.succeed(direction === "undo" ? t("audio.status.undoDone") : t("audio.status.redoDone"));
    setLastResult(t("audio.status.state", { direction: direction === "undo" ? t("audio.status.previous") : t("audio.status.next"), duration: formatAudioTime(target.duration) }));
  };

  const voiceEffectSettings = (): AudioVoiceEffectSettings => {
    const preset = voicePresetRef.current;
    return preset === "robot"
      ? { mode: "robot", semitones: 0 }
      : { mode: "pitch", semitones: preset === "custom" ? customPitchRef.current : VOICE_PRESET_PITCH[preset] };
  };

  const runVoiceEffect = async (previewOnly: boolean) => {
    const currentDocument = documentRef.current;
    const currentSelection = selectionRef.current;
    if (!currentDocument) return;
    if (!currentSelection || currentSelection.end - currentSelection.start < MIN_SELECTION_SECONDS) {
      progress.start(t("audio.status.selecting"));
      progress.fail(t("audio.status.selectRegion"));
      return;
    }
    clearEffectPreview();
    wavesurferRef.current?.pause();
    const controller = new AbortController();
    activeControllerRef.current = controller;
    progress.start(previewOnly ? t("audio.voice.status.previewing") : t("audio.voice.status.applying"));
    setLastResult("");
    try {
      const result = await runAudioProcessor({
        command: previewOnly ? "PREVIEW_VOICE_EFFECT" : "APPLY_VOICE_EFFECT",
        document: currentDocument,
        start: currentSelection.start,
        end: currentSelection.end,
        voiceEffect: voiceEffectSettings(),
        language,
      }, progress.update, controller.signal);
      if (controller.signal.aborted) return;
      if (previewOnly) {
        if (!result.previewBlob) throw new Error(t("audio.voice.status.previewMissing"));
        const url = URL.createObjectURL(result.previewBlob);
        effectPreviewUrlRef.current = url;
        setEffectPreviewUrl(url);
        progress.succeed(t("audio.voice.status.previewReady"));
        setLastResult(t("audio.voice.status.previewLength", { duration: formatAudioTime(result.duration) }));
        window.requestAnimationFrame(() => void effectPreviewAudioRef.current?.play().catch(() => undefined));
        return;
      }
      if (!result.channels) throw new Error(t("audio.status.missingResult"));
      const nextDocument = resultDocument(currentDocument, result);
      const limit = audioHistoryLimit(currentDocument);
      setUndoHistory((history) => [...history, currentDocument].slice(-limit));
      setRedoHistory([]);
      replaceDocument(nextDocument);
      commitSelection(clampSelection(currentSelection, nextDocument.duration));
      progress.succeed(t("audio.voice.status.applied"));
      setLastResult(t("audio.voice.status.appliedResult", { duration: formatAudioTime(currentSelection.end - currentSelection.start), count: Math.min(undoHistory.length + 1, limit) }));
    } catch (error) {
      if (controller.signal.aborted) return;
      progress.fail(error instanceof DOMException && error.name === "AbortError" ? t("audio.status.cancelled") : toAudioError(error, t));
    } finally {
      if (activeControllerRef.current === controller) activeControllerRef.current = undefined;
    }
  };

  const exportAudio = async () => {
    const currentDocument = documentRef.current;
    if (!currentDocument) return;
    const currentSelection = selectionRef.current;
    const shouldExportSelection = exportSelection && Boolean(currentSelection);
    if (exportSelection && !currentSelection) setExportSelection(false);
    const controller = new AbortController();
    activeControllerRef.current = controller;
    const extension = exportFormat;
    const fileName = createAudioFileName(currentDocument.sourceName, extension, t("audio.fileSuffix"));
    const exportCommand = exportFormat === "wav" ? "EXPORT_WAV" : exportFormat === "mp3" ? "EXPORT_MP3" : exportFormat === "m4a" ? "EXPORT_M4A" : "EXPORT_FLAC";
    progress.start(t("audio.status.exportPrepare", { format: extension.toUpperCase() }));
    setLastResult("");
    try {
      const result = await runAudioProcessor({
        command: exportCommand,
        document: currentDocument,
        fileName,
        bitrate: mp3Bitrate,
        start: currentSelection?.start,
        end: currentSelection?.end,
        exportSelection: shouldExportSelection,
        stripMetadata,
        language,
      }, progress.update, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.output) throw new Error(t("audio.status.missingFile"));
      downloadAudio(result.output.buffer, result.output.mimeType, result.output.fileName);
      progress.succeed(t("audio.status.created", { name: result.output.fileName }));
      setLastResult(t("audio.status.downloaded", { name: result.output.fileName }));
    } catch (error) {
      if (controller.signal.aborted) return;
      progress.fail(error instanceof DOMException && error.name === "AbortError" ? t("audio.status.exportCancelled") : toAudioError(error, t));
    } finally {
      if (activeControllerRef.current === controller) activeControllerRef.current = undefined;
    }
  };

  const updateZoom = (direction: -1 | 1) => {
    const next = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, zoomIndex + direction));
    setZoomIndex(next);
    wavesurferRef.current?.zoom(ZOOM_LEVELS[next]);
  };

  const togglePlayback = async () => {
    const wavesurfer = wavesurferRef.current;
    if (!wavesurfer) return;
    if (wavesurfer.isPlaying()) {
      wavesurfer.pause();
      return;
    }
    const media = getWebAudioMedia(wavesurfer);
    if (media?.audioContext?.state === "suspended") await media.audioContext.resume();
    const selected = selectionRef.current;
    if (loop && selected) {
      const position = wavesurfer.getCurrentTime();
      if (position < selected.start || position >= selected.end) wavesurfer.setTime(selected.start);
      await wavesurfer.play(undefined, selected.end);
      return;
    }
    await wavesurfer.play();
  };

  const updateSelectionNumber = (field: "start" | "end", value: number) => {
    if (!document || !selection || !Number.isFinite(value)) return;
    const next = field === "start"
      ? { start: Math.max(0, Math.min(value, selection.end - MIN_SELECTION_SECONDS)), end: selection.end }
      : { start: selection.start, end: Math.min(document.duration, Math.max(value, selection.start + MIN_SELECTION_SECONDS)) };
    showSelectionRegion(next);
  };

  restoreHistoryRef.current = restoreHistory;
  togglePlaybackRef.current = togglePlayback;
  applyEditRef.current = applyEdit;

  const busy = progress.status === "running";
  const selectionDuration = selection ? Math.max(0, selection.end - selection.start) : 0;
  const effectivePitch = voicePreset === "custom" ? customPitch : voicePreset === "robot" ? 0 : VOICE_PRESET_PITCH[voicePreset];
  const pcmSize = useMemo(() => document?.channels.reduce((sum, channel) => sum + channel.byteLength, 0) || 0, [document]);
  const silenceRegions = useMemo(() => document ? detectSilenceRegions(document.channels, document.sampleRate, { thresholdDb, minSilenceSeconds, paddingSeconds }) : [], [document, thresholdDb, minSilenceSeconds, paddingSeconds]);
  const silenceAll = useMemo(() => document ? isEntirelySilent(document.channels, thresholdDb) : false, [document, thresholdDb]);
  const silenceRemovedSeconds = useMemo(() => silenceRegions.reduce((sum, region) => sum + (region.end - region.start), 0) / (document?.sampleRate || 1), [document?.sampleRate, silenceRegions]);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (isEditableKeyboardTarget(event.target)) return;
      if (event.code === "Space" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        if (!documentRef.current || event.repeat) return;
        event.preventDefault();
        void togglePlaybackRef.current();
        return;
      }
      if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.key === "Home" || event.key === "End" || event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        const currentDocument = documentRef.current;
        if (!currentDocument) return;
        event.preventDefault();
        const wavesurfer = wavesurferRef.current;
        const current = wavesurfer?.getCurrentTime() || 0;
        let next = current;
        if (event.key === "Home") next = 0;
        else if (event.key === "End") next = currentDocument.duration;
        else {
          const step = event.shiftKey ? 5 : 1;
          next = Math.max(0, Math.min(currentDocument.duration, current + (event.key === "ArrowRight" ? step : -step)));
        }
        wavesurfer?.setTime(next);
        setCurrentTime(next);
        return;
      }
      if (event.key === "Delete" && !busy && selectionRef.current) {
        event.preventDefault();
        void applyEditRef.current("DELETE");
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || busy) return;
      const key = event.key.toLowerCase();
      if (key === "c" && selectionRef.current) { event.preventDefault(); void applyEditRef.current("COPY"); return; }
      if (key === "x" && selectionRef.current) { event.preventDefault(); void applyEditRef.current("CUT"); return; }
      if (key === "v" && clipboard) { event.preventDefault(); void applyEditRef.current("PASTE"); return; }
      const direction = key === "y" || (key === "z" && event.shiftKey) ? "redo" : key === "z" ? "undo" : undefined;
      if (!direction) return;
      const available = direction === "undo" ? undoHistory.length > 0 : redoHistory.length > 0;
      if (!available) return;
      event.preventDefault();
      void restoreHistoryRef.current(direction);
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [busy, clipboard, redoHistory.length, undoHistory.length]);

  return (
    <UtilityPage toolId="audio-studio">
      <div className="audio-studio-page">
      <DirectEntryConfirmation open={direct.pending} onAccept={direct.accept} onReject={direct.reject} />
      {direct.acceptedPreset && <DirectEntryNotice purpose="trim" title={language === "ko" ? "오디오 자르기" : "Trim audio"} description={language === "ko" ? "파일을 넣고 파형의 범위를 조정한 뒤 선택한 구간만 저장하세요." : "Add audio, adjust the waveform selection, and export the selected range."} />}
      <PageHeader intro={<ToolIntro toolId="audio-studio" guideSlug="audio" />} eyebrow="AUDIO WAVEFORM STUDIO" title={t("audio.title")} description={t("audio.description")}>
        <PrivacyBanner compact />
      </PageHeader>

      {audioFailure && <UtilityNotice kind="error" role="alert">{audioFailure}</UtilityNotice>}
      <UtilitySectionCard step={1} title={t("audio.select")} description={t("audio.selectHelp")} className="">
        <FileDropZone disabled={busy || decoding} files={files} onFiles={handleFiles} multiple accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac" hint={t("audio.hint")} accent="violet" />
        <div className="audio-sample-row mt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[13px] text-muted-foreground">{t("audio.sample.description")}</span>
          <Button type="button" data-testid="audio-generate-sample" variant="secondary" className="min-h-[42px] rounded-xl" disabled={busy || decoding} onClick={generateSample}><Sparkles size={17} /> {t("audio.sample.generate")}</Button>
        </div>
        <AudioRecordPanel
          recording={recording}
          seconds={recordSeconds}
          mode={recordMode}
          hasDocument={Boolean(document)}
          busy={busy}
          onStart={() => void startRecording()}
          onStop={stopRecording}
          onCancel={cancelRecording}
          onMode={(next) => { recordModeRef.current = next; setRecordMode(next); }}
        />
        <UtilityNotice className="mt-3" kind="info">{t("audio.compatibility")}</UtilityNotice>
        {document && (
          <Card className="audio-file-summary mt-3 min-w-0 flex-row items-center gap-2.5 overflow-visible rounded-2xl border border-primary/20 bg-primary/10 p-3 py-3 text-primary shadow-none ring-0  dark:bg-primary/10 dark:text-primary">
            <FileAudio2 className="shrink-0" size={21} />
            <span className="flex min-w-0 flex-col"><strong className="overflow-hidden text-ellipsis whitespace-nowrap text-[15px] text-foreground">{document.sourceName}</strong><small className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{formatAudioTime(document.duration)} · {t("audio.channels", { count: document.channels.length })} · {document.sampleRate.toLocaleString(i18n.language)}Hz · {t("audio.memory", { size: formatBytes(pcmSize) })}</small></span>
          </Card>
        )}
      </UtilitySectionCard>

      {clips.length > 0 && (
        <AudioClipPanel
          clips={clips}
          crossfadeSeconds={crossfadeSeconds}
          busy={busy || decoding}
          onCrossfade={setCrossfadeSeconds}
          onMove={moveClip}
          onRemove={removeClip}
          onReorder={reorderClips}
          onAddFiles={handleFiles}
          onMerge={mergeClips}
        />
      )}

      {document && (
        <UtilitySectionCard step={2} title={t("audio.waveTitle")} description={t("audio.waveHelp")} className="">
          <div className="audio-waveform-toolbar mb-2 flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2 text-primary dark:text-primary"><Waves size={18} /><strong className="text-[15px] text-foreground">{t("audio.highResolution")}</strong><small className="text-[13px] text-muted-foreground">{t("audio.pxSecond", { count: ZOOM_LEVELS[zoomIndex] })}</small></span>
            <div className="flex gap-1">
              <Button className="size-9 rounded-xl bg-primary/10 text-primary hover:bg-primary/10 dark:text-primary" variant="ghost" size="icon" type="button" aria-label={t("audio.zoomOut")} disabled={zoomIndex === 0} onClick={() => updateZoom(-1)}><ZoomOut size={18} /></Button>
              <Button className="size-9 rounded-xl bg-primary/10 text-primary hover:bg-primary/10 dark:text-primary" variant="ghost" size="icon" type="button" aria-label={t("audio.zoomIn")} disabled={zoomIndex === ZOOM_LEVELS.length - 1} onClick={() => updateZoom(1)}><ZoomIn size={18} /></Button>
            </div>
          </div>
          <div className="audio-waveform-shell overflow-hidden rounded-2xl border border-border bg-muted p-[11px_11px_5px] shadow-inner">
            <div className="audio-waveform min-h-[218px] max-[620px]:min-h-[190px] [&_::part(cursor)]:[filter:drop-shadow(0_0_3px_rgba(255,55,95,.4))] [&_::part(region)]:rounded-md [&_::part(region)]:border-x-2 [&_::part(region)]:border-primary/20 [&_::part(scroll)]:[scrollbar-color:var(--brand)_transparent] [&_::part(scroll)]:[scrollbar-width:thin]" ref={waveformContainerRef} />
          </div>

          <div className="audio-selection-panel mt-3 grid grid-cols-[minmax(160px,1fr)_minmax(180px,auto)_minmax(160px,1fr)] items-end gap-2.5 max-[620px]:grid-cols-2">
            <UtilityField><span>{t("audio.start")}</span><AudioSelectionInput value={selection?.start || 0} min={0} max={(selection?.end || document.duration) - MIN_SELECTION_SECONDS} onCommit={(value) => updateSelectionNumber("start", value)} /></UtilityField>
            <div className="flex min-h-[58px] flex-col items-center justify-center rounded-xl bg-primary/10 px-3 py-2 text-primary max-[620px]:col-span-2 max-[620px]:row-start-1 max-[620px]:min-h-[50px] dark:text-primary"><small className="text-xs text-muted-foreground">{t("audio.duration")}</small><strong className="mt-1 text-[15px] text-foreground tabular-nums">{formatAudioTime(selectionDuration)}</strong></div>
            <UtilityField><span>{t("audio.end")}</span><AudioSelectionInput value={selection?.end || 0} min={(selection?.start || 0) + MIN_SELECTION_SECONDS} max={document.duration} onCommit={(value) => updateSelectionNumber("end", value)} /></UtilityField>
          </div>

          <div className="audio-transport mt-3 grid grid-cols-[42px_52px_minmax(260px,1fr)_minmax(230px,auto)] items-center gap-2 rounded-2xl border border-border bg-muted p-2 max-[620px]:grid-cols-[42px_52px_minmax(0,1fr)]">
            <Button className="size-[42px] rounded-full border-border bg-card text-primary dark:text-primary" variant="outline" size="icon-lg" type="button" aria-label={t("audio.rewind")} onClick={() => wavesurferRef.current?.setTime(0)}><SkipBack size={20} /></Button>
            <Button className="audio-play-button size-[50px] rounded-full bg-primary text-white shadow-lg shadow-primary/20 hover:bg-primary/90" size="icon-lg" type="button" aria-label={isPlaying ? t("audio.pause") : t("audio.play")} aria-keyshortcuts="Space" onClick={() => void togglePlayback()}>{isPlaying ? <Pause size={22} /> : <Play size={22} />}</Button>
            <div className="audio-timecode flex min-w-0 items-baseline justify-center gap-2 tabular-nums max-[620px]:flex-col max-[620px]:items-end max-[620px]:gap-0.5"><strong className="text-lg tracking-wide text-foreground max-[620px]:text-base">{formatAudioTime(currentTime)}</strong><span className="text-sm text-muted-foreground max-[620px]:hidden">/</span><small className="text-sm text-muted-foreground max-[620px]:text-xs">{formatAudioTime(document.duration)}</small></div>
            <div className="audio-loop-control flex items-center gap-1 text-primary max-[620px]:col-span-3 dark:text-primary"><Repeat2 className="shrink-0" size={17} /><ToggleRow label={t("audio.loop")} checked={loop} onChange={setLoop} /></div>
          </div>

          <div className="audio-edit-toolbar mt-3 grid grid-cols-4 gap-2 max-[620px]:grid-cols-2" aria-label={t("audio.toolbar")}>
            <AudioToolButton disabled={busy || !selection} onClick={() => void applyEdit("MUTE")}><VolumeX size={18} /><span>{t("audio.mute")}</span></AudioToolButton>
            <AudioToolButton disabled={busy || !selection} onClick={() => void applyEdit("CUT")}><Scissors size={18} /><span>{t("audio.cut")}</span></AudioToolButton>
            <AudioToolButton disabled={busy || !selection} onClick={() => void applyEdit("COPY")}><Copy size={18} /><span>{t("audio.copy")}</span></AudioToolButton>
            <AudioToolButton disabled={busy || !clipboard} onClick={() => void applyEdit("PASTE")}><ClipboardPaste size={18} /><span>{t("audio.paste")}</span></AudioToolButton>
            <AudioToolButton disabled={busy || !selection} onClick={() => void applyEdit("DELETE")}><Trash2 size={18} /><span>{t("audio.delete")}</span></AudioToolButton>
            <AudioToolButton disabled={busy || !selection} onClick={() => void applyEdit("FADE_IN")}><Waves size={18} /><span>{t("audio.edit.FADE_IN")}</span></AudioToolButton>
            <AudioToolButton disabled={busy || !selection} onClick={() => void applyEdit("FADE_OUT")}><Waves size={18} /><span>{t("audio.edit.FADE_OUT")}</span></AudioToolButton>
            <AudioToolButton disabled={busy || !selection} onClick={() => void applyEdit("NORMALIZE")}><SlidersHorizontal size={18} /><span>{t("audio.edit.NORMALIZE")}</span></AudioToolButton>
            <AudioToolButton disabled={busy || !selection} onClick={() => void applyEdit("TRIM")}><Scissors size={18} /><span>{t("audio.edit.TRIM")}</span></AudioToolButton>
            <AudioToolButton aria-keyshortcuts="Control+Z Meta+Z" disabled={busy || !undoHistory.length} onClick={() => void restoreHistory("undo")}><Undo2 size={18} /><span>{t("audio.undo")}</span><small className="absolute top-1 right-2 grid size-[17px] place-items-center rounded-full bg-primary text-[10px] text-primary-foreground">{undoHistory.length}</small></AudioToolButton>
            <AudioToolButton aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y Meta+Y" disabled={busy || !redoHistory.length} onClick={() => void restoreHistory("redo")}><Redo2 size={18} /><span>{t("audio.redo")}</span><small className="absolute top-1 right-2 grid size-[17px] place-items-center rounded-full bg-primary text-[10px] text-primary-foreground">{redoHistory.length}</small></AudioToolButton>
          </div>
          <div className="audio-gain-control mt-3 flex items-center gap-3 rounded-xl bg-muted p-3 max-[620px]:flex-col max-[620px]:items-stretch"><label className="grid min-w-0 flex-1 grid-cols-[auto_minmax(100px,1fr)_46px] items-center gap-3 text-[13px] font-bold text-muted-foreground"><span>{t("audio.selectionGain")}</span><input className="w-full [accent-color:var(--brand)]" type="range" min={0} max={2} step={0.05} value={gain} onChange={(event) => setGain(Number(event.target.value))} /><b className="text-right text-primary tabular-nums dark:text-primary">{gain.toFixed(2)}×</b></label><Button type="button" className="rounded-xl" variant="secondary" disabled={busy || !selection} onClick={() => void applyEdit("GAIN")}>{t("audio.edit.GAIN")}</Button></div>

          <AudioSpeedPanel
            speed={speed}
            selectionOnly={speedSelectionOnly}
            selectionAvailable={Boolean(selection)}
            busy={busy}
            onSpeed={(value) => setSpeed(Math.max(0.5, Math.min(2, Math.round(value * 100) / 100)))}
            onSelectionOnly={setSpeedSelectionOnly}
            onApply={() => void applySpeed()}
          />
          <AudioSilencePanel
            thresholdDb={thresholdDb}
            minSilenceSeconds={minSilenceSeconds}
            paddingSeconds={paddingSeconds}
            regionCount={silenceRegions.length}
            removedSeconds={silenceRemovedSeconds}
            allSilent={silenceAll}
            message={silenceMessage}
            busy={busy}
            onThreshold={setThresholdDb}
            onMinLength={setMinSilenceSeconds}
            onPadding={setPaddingSeconds}
            onRemove={() => void removeSilence()}
          />

          <VoiceEffectPanel
            busy={busy}
            selectionAvailable={Boolean(selection)}
            voicePreset={voicePreset}
            effectivePitch={effectivePitch}
            onPreset={(preset) => { voicePresetRef.current = preset; setVoicePreset(preset); }}
            onPitch={(value) => { voicePresetRef.current = "custom"; customPitchRef.current = value; setVoicePreset("custom"); setCustomPitch(value); }}
            onPreview={() => void runVoiceEffect(true)}
            onApply={() => void runVoiceEffect(false)}
            previewUrl={effectPreviewUrl}
            audioRef={effectPreviewAudioRef}
          />
          <div className={`audio-clipboard-status mt-2 flex items-center gap-2 rounded-xl px-2.5 py-2 text-[13px] ${clipboard ? "bg-primary/10 text-primary dark:text-primary" : "bg-muted text-muted-foreground"}`} data-has-clip={clipboard ? "true" : "false"}><ClipboardCopy size={17} /><span>{clipboard ? t("audio.clipboard", { duration: formatAudioTime(clipboard.duration), channels: clipboard.channels.length }) : t("audio.clipboardEmpty")}</span></div>
        </UtilitySectionCard>
      )}

      {document && <AudioExportPanel format={exportFormat} bitrate={mp3Bitrate} busy={busy} selectionDuration={selection ? selectionDuration : undefined} exportSelection={exportSelection} stripMetadata={stripMetadata} onFormat={setExportFormat} onBitrate={setMp3Bitrate} onExportSelection={setExportSelection} onStripMetadata={setStripMetadata} onExport={() => void exportAudio()} />}

      <OperationProgress {...progress} accent="orange" title={t("audio.log")} />
      {busy && <div className="mt-2 flex justify-end"><Button type="button" className="rounded-xl" variant="secondary" onClick={() => { cancelDecode(); activeControllerRef.current?.abort(); progress.fail(t("audio.status.cancelled")); }}><LoaderCircle size={16} /> {t("audio.cancel")}</Button></div>}
      {lastResult && <UtilityNotice className="mt-3" kind="success" role="status" data-testid="audio-result"><FileAudio2 className="mt-0.5 shrink-0" size={18} /><span>{lastResult}</span></UtilityNotice>}

      <ToolGuideWrapper slug="audio" />
      </div>
    </UtilityPage>
  );
}

function regionSelection(region: Region): AudioSelection {
  return { start: region.start, end: region.end };
}

function AudioSelectionInput({ value, min, max, onCommit }: { value: number; min: number; max: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState(() => value.toFixed(3));
  useEffect(() => setDraft(value.toFixed(3)), [value]);
  const commit = () => {
    const parsed = Number(draft);
    const next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : value;
    setDraft(next.toFixed(3));
    onCommit(next);
  };
  return <UtilityInput className="tabular-nums" type="number" min={min} max={max} step="0.001" value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") { setDraft(value.toFixed(3)); event.currentTarget.blur(); } }} />;
}

function AudioToolButton({ children, ...props }: React.ComponentProps<typeof Button>) {
  return <Button {...props} type="button" variant="outline" className="relative min-h-[58px] flex-col gap-1 rounded-xl border-primary/20 bg-primary/10 p-2 text-[13px] font-bold text-primary hover:-translate-y-px hover:bg-primary/10 hover:shadow-md disabled:border-border disabled:bg-muted disabled:text-muted-foreground  dark:text-primary">{children}</Button>;
}

function defaultSelection(duration: number): AudioSelection | undefined {
  if (duration < MIN_SELECTION_SECONDS) return undefined;
  return { start: 0, end: Math.min(duration, Math.max(0.1, Math.min(5, duration / 4))) };
}

function clampSelection(selection: AudioSelection | undefined, duration: number) {
  if (!selection || duration < MIN_SELECTION_SECONDS) return undefined;
  const start = Math.max(0, Math.min(selection.start, duration - MIN_SELECTION_SECONDS));
  const end = Math.max(start + MIN_SELECTION_SECONDS, Math.min(selection.end, duration));
  return { start, end };
}

function resultDocument(current: AudioDocumentData, result: AudioProcessorResult): AudioDocumentData {
  if (!result.channels) throw new Error("Edited audio channels are missing.");
  return { ...current, channels: result.channels, length: result.length, duration: result.duration };
}

function selectionAfterEdit(
  command: AudioEditCommand,
  selection: AudioSelection | undefined,
  clipboard: AudioClipboardData | undefined,
  duration: number,
  cursor: number,
) {
  if (["MUTE", "FADE_IN", "FADE_OUT", "GAIN", "NORMALIZE"].includes(command)) return clampSelection(selection, duration);
  if (command === "TRIM") return duration >= MIN_SELECTION_SECONDS ? { start: 0, end: duration } : undefined;
  if (command === "PASTE") return clampSelection({ start: cursor, end: cursor + (clipboard?.duration || 0) }, duration);
  const start = Math.min(selection?.start || 0, Math.max(0, duration - MIN_SELECTION_SECONDS));
  return clampSelection({ start, end: Math.min(duration, start + 1) }, duration);
}

function editLabel(command: AudioEditCommand, t: TFunction<"features">) {
  const keys = {
    MUTE: "audio.edit.MUTE", CUT: "audio.edit.CUT", COPY: "audio.edit.COPY", PASTE: "audio.edit.PASTE", DELETE: "audio.edit.DELETE", PREVIEW: "audio.edit.PREVIEW",
    FADE_IN: "audio.edit.FADE_IN", FADE_OUT: "audio.edit.FADE_OUT", GAIN: "audio.edit.GAIN", NORMALIZE: "audio.edit.NORMALIZE", TRIM: "audio.edit.TRIM",
    APPLY_SPEED: "audio.edit.APPLY_SPEED", REMOVE_SILENCE: "audio.edit.REMOVE_SILENCE",
  } as const satisfies Record<AudioEditCommand, string>;
  return t(keys[command]);
}

function isSupportedAudio(file: File) {
  return file.type.startsWith("audio/") || /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(file.name);
}

interface WebAudioMediaElement extends HTMLMediaElement {
  buffer?: AudioBuffer | null;
  audioContext?: AudioContext;
}

function getWebAudioMedia(wavesurfer: WaveSurfer) {
  return (wavesurfer.getMediaElement() as unknown as WebAudioMediaElement | null | undefined) || undefined;
}

async function decodeAudioBlob(blob: Blob): Promise<AudioDocumentData> {
  const bytes = await blob.arrayBuffer();
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(bytes);
    return audioBufferToDocument(decoded, "microphone-recording.webm");
  } finally {
    await context.close().catch(() => undefined);
  }
}

function isEditableKeyboardTarget(target: EventTarget | null) {
  return target instanceof HTMLElement && Boolean(target.closest("input, textarea, select, [contenteditable='true'], [role='textbox']"));
}

function isExpectedMediaAbort(error: unknown) {
  return (error instanceof DOMException && error.name === "AbortError") || /(?:user aborted|request was aborted)/i.test(error instanceof Error ? error.message : String(error));
}

function formatTimelineLabel(seconds: number) {
  if (seconds >= 3600) return formatAudioTime(seconds).slice(0, 8);
  const minutes = Math.floor(seconds / 60);
  const remaining = Math.floor(seconds % 60);
  return `${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`;
}

function toAudioError(error: unknown, t: TFunction<"features">) {
  const message = error instanceof Error ? error.message : String(error);
  if (/decodeAudioData|Unable to decode|EncodingError/i.test(message)) return t("audio.errors.decode");
  if (/memory|allocation|out of bounds|Array buffer/i.test(message)) return t("audio.errors.memory");
  return message || t("audio.errors.generic");
}

function downloadAudio(buffer: ArrayBuffer, mimeType: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([buffer], { type: mimeType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

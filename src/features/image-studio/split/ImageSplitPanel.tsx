import { Download, FileText, Plus, Scissors, Trash2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";

import { useMemoryHandoff } from "../../../components/AppShell";
import { UtilityField, UtilityInput, UtilityNotice, UtilitySectionCard } from "../../../components/UtilitySurface";
import { FileDropZone, PrimaryButton } from "../../../components/ui";
import { Button } from "../../../components/ui/button";
import { cn } from "../../../lib/utils";
import { decodeHeicToFile, isHeicFile } from "../../../utils/heicDecode.ts";
import { classifyD6, type D6Tier } from "../editor/d6Policy.ts";
import {
  FormatField,
  RASTER_IMAGE_ACCEPT,
  RangeField,
  filterRasterImages,
  normalizePanelError,
  type ProcessPanelProps,
} from "../imageStudioShared";
import type { BatchImageResult, ImageOutputFormat } from "../types";
import {
  DEFAULT_MIN_SLICE_SIZE_PX,
  DEFAULT_VERTICAL_HEIGHT_PX,
  DEFAULT_VERTICAL_OVERLAP_PX,
  MAX_GRID_LINES,
  MAX_SPLIT_PIECES,
  MAX_VERTICAL_OVERLAP_PX,
  MIN_GRID_LINES,
  a4PortraitHeight,
  autoDetectSlices,
  createGridSlices,
  createVerticalSlices,
  estimateVerticalSliceCount,
  slicesFromCuts,
  validateSplitSliceSize,
  type SplitRect,
} from "./autoDetectSlices.ts";
import { formatSplitCopy, splitCopy, type ImageSplitLanguage } from "./imageSplitCopy.ts";
import { splitImages } from "./imageSplitClient.ts";
import type { SplitEncodeOptions } from "./imageSplitTypes.ts";

type SplitMode = "auto" | "grid" | "vertical";
type CutAxis = "x" | "y";

interface LoadedImage {
  width: number;
  height: number;
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("SPLIT_IMAGE_LOAD"));
    img.src = url;
  });
}

async function measureImage(url: string): Promise<LoadedImage> {
  const img = await loadImageElement(url);
  return { width: img.naturalWidth, height: img.naturalHeight };
}

async function detectSlicesFromUrl(
  previewUrl: string,
  image: LoadedImage,
  sensitivity: number,
  minWidth: number,
  minHeight: number,
) {
  const maxSide = 1024;
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const targetWidth = Math.max(1, Math.round(image.width * scale));
  const targetHeight = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  try {
    const img = await loadImageElement(previewUrl);
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("SPLIT_DETECT_CANVAS");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(img, 0, 0, targetWidth, targetHeight);
    const rgba = context.getImageData(0, 0, targetWidth, targetHeight).data;
    return autoDetectSlices(rgba, targetWidth, targetHeight, {
      sensitivity,
      minWidth,
      minHeight,
      sourceWidth: image.width,
      sourceHeight: image.height,
    });
  } finally {
    canvas.width = 1;
    canvas.height = 1;
  }
}

function parseStrictInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || !/^-?\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function hasCrossingAutoCut(slices: SplitRect[], cuts: { x: number[]; y: number[] }): boolean {
  if (!slices.length) return false;
  for (const cut of cuts.x) {
    if (slices.some((slice) => slice.x < cut && cut < slice.x + slice.width)) return true;
  }
  for (const cut of cuts.y) {
    if (slices.some((slice) => slice.y < cut && cut < slice.y + slice.height)) return true;
  }
  return false;
}

function errorCode(error: unknown): string {
  return typeof error === "object" && error && "code" in error ? String((error as { code?: unknown }).code) : "";
}

function triggerDownload(buffer: ArrayBuffer, fileName: string, mimeType: string) {
  const url = URL.createObjectURL(new Blob([buffer], { type: mimeType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

function previewStyle(image: LoadedImage) {
  const tall = image.height > image.width * 3;
  const scale = tall
    ? Math.min(1, 520 / image.width)
    : Math.min(1, 640 / image.width, 480 / image.height);
  return {
    width: Math.max(1, Math.round(image.width * scale)),
    maxWidth: "100%",
    aspectRatio: `${image.width} / ${image.height}`,
  };
}

export function ImageSplitPanel({ progress, controllerRef, active = true, onDirty, resetResults }: ProcessPanelProps) {
  const { t, i18n } = useTranslation("features");
  const language: ImageSplitLanguage = i18n.language === "en" ? "en" : "ko";
  const copy = splitCopy(language);
  const sender = useMemoryHandoff();
  const previewRef = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState<File>();
  const [image, setImage] = useState<LoadedImage>();
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [fileError, setFileError] = useState("");
  const [error, setError] = useState("");
  const [mode, setMode] = useState<SplitMode>("auto");
  const [sensitivity, setSensitivity] = useState(50);
  const [minWidth, setMinWidth] = useState(DEFAULT_MIN_SLICE_SIZE_PX);
  const [minWidthInput, setMinWidthInput] = useState(String(DEFAULT_MIN_SLICE_SIZE_PX));
  const [minHeight, setMinHeight] = useState(DEFAULT_MIN_SLICE_SIZE_PX);
  const [minHeightInput, setMinHeightInput] = useState(String(DEFAULT_MIN_SLICE_SIZE_PX));
  const [detecting, setDetecting] = useState(false);
  const [autoFound, setAutoFound] = useState<boolean>();
  const [autoSlices, setAutoSlices] = useState<SplitRect[]>([]);
  const [autoManualCuts, setAutoManualCuts] = useState(false);
  const [detectVersion, setDetectVersion] = useState(0);
  const [rows, setRows] = useState(2);
  const [rowsInput, setRowsInput] = useState("2");
  const [columns, setColumns] = useState(2);
  const [columnsInput, setColumnsInput] = useState("2");
  const [cuts, setCuts] = useState<{ x: number[]; y: number[] }>({ x: [], y: [] });
  const [cutDrafts, setCutDrafts] = useState<Record<string, string>>({});
  const [verticalHeightInput, setVerticalHeightInput] = useState(String(DEFAULT_VERTICAL_HEIGHT_PX));
  const [overlapInput, setOverlapInput] = useState(String(DEFAULT_VERTICAL_OVERLAP_PX));
  const [format, setFormat] = useState<ImageOutputFormat>("png");
  const [quality, setQuality] = useState(0.92);
  const [stripMetadata, setStripMetadata] = useState(true);
  const [excluded, setExcluded] = useState<Set<number>>(() => new Set());
  const [results, setResults] = useState<BatchImageResult[]>([]);
  const [tier] = useState<D6Tier>(() => classifyD6({
    primaryPointerCoarse: typeof matchMedia === "function"
      ? matchMedia("(pointer: coarse)").matches ? true : matchMedia("(pointer: fine)").matches ? false : null
      : null,
    maxTouchPoints: typeof navigator !== "undefined" ? navigator.maxTouchPoints : null,
    screenShortEdgeCssPx: typeof screen !== "undefined" ? Math.min(screen.width, screen.height) : null,
  }));

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  useEffect(() => {
    if (resetResults !== undefined) setResults([]);
  }, [resetResults]);

  useLayoutEffect(() => {
    onDirty?.("split", Boolean(file) || results.length > 0);
  }, [file, results.length, onDirty]);

  const clearResults = useCallback(() => {
    setResults([]);
    setError("");
  }, []);

  const prepareIncomingFiles = useCallback(async (incoming: File[]) => {
    const candidate = filterRasterImages(incoming)[0];
    if (!candidate) return;
    setFileError("");
    let url: string | undefined;
    try {
      const prepared = isHeicFile(candidate) ? await decodeHeicToFile(candidate) : candidate;
      url = URL.createObjectURL(prepared);
      const size = await measureImage(url);
      if (!size.width || !size.height) throw new Error("SPLIT_IMAGE_LOAD");
      setFile(prepared);
      setImage(size);
      setPreviewUrl(url);
      setCuts({ x: [], y: [] });
      setCutDrafts({});
      setAutoSlices([]);
      setAutoManualCuts(false);
      setExcluded(new Set());
      setResults([]);
      setAutoFound(undefined);
      setError("");
      setRows(2);
      setRowsInput("2");
      setColumns(2);
      setColumnsInput("2");
      setVerticalHeightInput(String(DEFAULT_VERTICAL_HEIGHT_PX));
      setOverlapInput(String(DEFAULT_VERTICAL_OVERLAP_PX));
    } catch {
      if (url) URL.revokeObjectURL(url);
      setFileError(isHeicFile(candidate) ? t("image.batch.heicUnsupported", { name: candidate.name }) : copy.loadFailed);
    }
  }, [copy.loadFailed, t]);

  useEffect(() => {
    if (mode !== "auto" || !file || !image || !previewUrl) return;
    let cancelled = false;
    setResults([]);
    const timer = window.setTimeout(async () => {
      setDetecting(true);
      try {
        const result = await detectSlicesFromUrl(previewUrl, image, sensitivity, minWidth, minHeight);
        if (cancelled) return;
        setExcluded(new Set());
        setResults([]);
        setCutDrafts({});
        setAutoFound(result.detected);
        setAutoSlices(result.detected ? result.slices : []);
        setAutoManualCuts(false);
        setCuts(result.detected ? { x: result.xCuts, y: result.yCuts } : { x: [], y: [] });
      } catch {
        if (!cancelled) {
          setAutoFound(false);
          setAutoSlices([]);
          setAutoManualCuts(false);
          setCuts({ x: [], y: [] });
          setCutDrafts({});
          setResults([]);
          setError(copy.detectFailed);
        }
      } finally {
        if (!cancelled) setDetecting(false);
      }
    }, 100);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, file, image, previewUrl, sensitivity, minWidth, minHeight, detectVersion, copy.detectFailed]);

  useEffect(() => {
    if (mode !== "grid" || !image) return;
    const grid = createGridSlices(image.width, image.height, rows, columns);
    setCuts({ x: grid.xCuts, y: grid.yCuts });
    setCutDrafts({});
    setExcluded(new Set());
    setResults([]);
  }, [mode, image, rows, columns]);

  const nonVerticalSlices = useMemo(() => {
    if (!image || mode === "vertical") return [];
    if (mode === "auto") {
      if (!autoManualCuts) {
        return autoFound ? autoSlices : [];
      }
      if (cuts.x.length === 0 && cuts.y.length === 0) return [];
    }
    return slicesFromCuts(image.width, image.height, cuts.x, cuts.y).slices;
  }, [image, mode, autoFound, autoSlices, autoManualCuts, cuts]);

  const verticalState = useMemo(() => {
    if (!image || mode !== "vertical") return undefined;
    const pieceHeight = parseStrictInt(verticalHeightInput);
    if (pieceHeight === null || pieceHeight < 1) {
      return { slices: [] as SplitRect[], lastHeight: 0, error: copy.verticalHeightInvalid };
    }
    const overlap = parseStrictInt(overlapInput);
    if (overlap === null || overlap < 0 || overlap > MAX_VERTICAL_OVERLAP_PX) {
      return {
        slices: [] as SplitRect[],
        lastHeight: 0,
        error: formatSplitCopy(copy.verticalOverlapRange, { max: MAX_VERTICAL_OVERLAP_PX }),
      };
    }
    if (overlap >= pieceHeight) {
      return { slices: [] as SplitRect[], lastHeight: 0, error: copy.verticalInvalid };
    }
    if (estimateVerticalSliceCount(image.height, pieceHeight, overlap) > MAX_SPLIT_PIECES) {
      return {
        slices: [] as SplitRect[],
        lastHeight: 0,
        error: formatSplitCopy(copy.verticalTooManyPieces, { max: MAX_SPLIT_PIECES }),
      };
    }
    try {
      const result = createVerticalSlices(image.width, image.height, pieceHeight, overlap);
      return { slices: result.slices, lastHeight: result.lastHeight, error: "" };
    } catch {
      return { slices: [] as SplitRect[], lastHeight: 0, error: copy.verticalInvalid };
    }
  }, [
    image,
    mode,
    verticalHeightInput,
    overlapInput,
    copy.verticalHeightInvalid,
    copy.verticalOverlapRange,
    copy.verticalInvalid,
    copy.verticalTooManyPieces,
  ]);

  const verticalError = mode === "vertical" && image ? (verticalState?.error ?? "") : "";
  const verticalInvalid = Boolean(verticalError);
  const slices: SplitRect[] = mode === "vertical" ? (verticalState?.slices ?? []) : nonVerticalSlices;
  const lastHeight = mode === "vertical" && verticalState ? verticalState.lastHeight : 0;
  const includedCount = slices.reduce((count, _, index) => excluded.has(index) ? count : count + 1, 0);
  const showAutoNotFound = mode === "auto" && Boolean(image) && !detecting && autoFound === false && !autoManualCuts;
  const hidePreviewCutLines = mode === "auto" && !autoManualCuts && hasCrossingAutoCut(autoSlices, cuts);

  const cutBounds = (axis: CutAxis, index: number, list: number[]) => {
    const size = image ? (axis === "x" ? image.width : image.height) : 1;
    const low = index === 0 ? 1 : list[index - 1] + 1;
    const high = index === list.length - 1 ? size - 1 : list[index + 1] - 1;
    return { low, high };
  };

  const updateCut = (axis: CutAxis, index: number, value: number) => {
    if (!image) return;
    const size = axis === "x" ? image.width : image.height;
    setCuts((current) => {
      const list = current[axis];
      if (index < 0 || index >= list.length) return current;
      const low = index === 0 ? 1 : list[index - 1] + 1;
      const high = index === list.length - 1 ? size - 1 : list[index + 1] - 1;
      if (low > high || !Number.isFinite(value)) return current;
      const next = Math.max(low, Math.min(high, Math.round(value)));
      if (next === list[index]) return current;
      return { ...current, [axis]: list.map((cut, itemIndex) => itemIndex === index ? next : cut) };
    });
    if (mode === "auto") setAutoManualCuts(true);
    setExcluded(new Set());
    clearResults();
  };

  const handleCutInputChange = (axis: CutAxis, index: number, raw: string) => {
    const key = `${axis}-${index}`;
    setCutDrafts((current) => ({ ...current, [key]: raw }));
    if (!image) return;
    const parsed = parseStrictInt(raw);
    if (parsed === null) return;
    const { low, high } = cutBounds(axis, index, cuts[axis]);
    if (low <= high && parsed >= low && parsed <= high) {
      updateCut(axis, index, parsed);
    }
  };

  const commitCutDraft = (axis: CutAxis, index: number) => {
    const key = `${axis}-${index}`;
    const draft = cutDrafts[key];
    if (draft === undefined) return;
    setCutDrafts((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    if (!image) return;
    const trimmed = draft.trim();
    if (!trimmed) return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    const { low, high } = cutBounds(axis, index, cuts[axis]);
    if (low <= high) {
      updateCut(axis, index, Math.max(low, Math.min(high, Math.round(parsed))));
    }
  };

  const addCut = (axis: CutAxis) => {
    if (!image) return;
    const size = axis === "x" ? image.width : image.height;
    setCuts((current) => {
      const list = current[axis];
      const edges = [0, ...list, size];
      let bestIndex = -1;
      let bestGap = 0;
      for (let index = 0; index < edges.length - 1; index += 1) {
        const gap = edges[index + 1] - edges[index];
        if (gap > bestGap) {
          bestGap = gap;
          bestIndex = index;
        }
      }
      if (bestIndex < 0 || bestGap < 2) return current;
      const midpoint = Math.round((edges[bestIndex] + edges[bestIndex + 1]) / 2);
      if (midpoint <= edges[bestIndex] || midpoint >= edges[bestIndex + 1]) return current;
      return { ...current, [axis]: [...list, midpoint].sort((a, b) => a - b) };
    });
    setCutDrafts({});
    if (mode === "auto") setAutoManualCuts(true);
    setExcluded(new Set());
    clearResults();
  };

  const removeCut = (axis: CutAxis, index: number) => {
    setCuts((current) => ({ ...current, [axis]: current[axis].filter((_, itemIndex) => itemIndex !== index) }));
    setCutDrafts({});
    if (mode === "auto") setAutoManualCuts(true);
    setExcluded(new Set());
    clearResults();
  };

  const startDrag = (axis: CutAxis, index: number, event: ReactPointerEvent<HTMLDivElement>) => {
    if (!image) return;
    event.preventDefault();
    event.stopPropagation();
    setCutDrafts({});
    const move = (moveEvent: PointerEvent) => {
      const rect = previewRef.current?.getBoundingClientRect();
      if (!rect || rect.width < 1 || rect.height < 1) return;
      const position = axis === "x"
        ? ((moveEvent.clientX - rect.left) / rect.width) * image.width
        : ((moveEvent.clientY - rect.top) / rect.height) * image.height;
      updateCut(axis, index, position);
    };
    const finish = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const handleCutKeyDown = (axis: CutAxis, index: number, cut: number, event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 10 : 1;
    let next: number | undefined;
    if (axis === "x") {
      if (event.key === "ArrowLeft") next = cut - step;
      else if (event.key === "ArrowRight") next = cut + step;
    } else {
      if (event.key === "ArrowUp") next = cut - step;
      else if (event.key === "ArrowDown") next = cut + step;
    }
    if (next === undefined) return;
    event.preventDefault();
    setCutDrafts({});
    updateCut(axis, index, next);
  };

  const switchMode = (nextMode: SplitMode) => {
    setMode(nextMode);
    setCutDrafts({});
    setExcluded(new Set());
    clearResults();
    if (nextMode === "auto") {
      setCuts({ x: [], y: [] });
      setAutoSlices([]);
      setAutoManualCuts(false);
      setAutoFound(undefined);
    }
  };

  const togglePiece = (index: number) => {
    setExcluded((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
    setResults([]);
    setError("");
  };

  const execute = async () => {
    if (!file || !image || !slices.length || verticalInvalid) return;
    const selected = slices.filter((_, index) => !excluded.has(index));
    if (!selected.length) {
      setError(copy.noSlices);
      return;
    }
    for (const slice of selected) {
      const violation = validateSplitSliceSize(slice.width, slice.height, tier);
      if (violation) {
        setError(formatSplitCopy(copy.sliceTooLarge, { max: violation.maxEdge }));
        return;
      }
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    setError("");
    setResults([]);
    progress.start(copy.exporting);
    try {
      const baseName = (file.name.replace(/\.[^.]+$/, "") || "image").replace(/[\\/:*?"<>|]+/g, "-");
      const options: SplitEncodeOptions = { format, quality, stripMetadata, tier, baseName };
      const result = await splitImages(file, selected, options, `${baseName}-split.zip`, progress.update, controller.signal, language, image);
      if (controller.signal.aborted) return;
      triggerDownload(result.buffer, result.fileName, result.mimeType);
      setResults(result.images ?? []);
      progress.succeed(formatSplitCopy(copy.done, { count: selected.length }));
    } catch (cause) {
      if (controller.signal.aborted) return;
      const code = errorCode(cause);
      let message: string;
      if (code === "SPLIT_SLICE_TOO_LARGE") {
        message = cause instanceof Error && cause.message
          ? cause.message
          : formatSplitCopy(copy.sliceTooLarge, { max: tier === "A" ? 4096 : 8192 });
      } else if (code === "SPLIT_NO_SLICES") message = copy.noSlices;
      else if (code === "SPLIT_SLICE_INVALID") message = copy.sliceInvalid;
      else message = cause instanceof Error && cause.message ? cause.message : normalizePanelError(cause, t);
      setError(message);
      progress.fail(message);
    } finally {
      if (controllerRef.current === controller) controllerRef.current = undefined;
    }
  };

  const sendToPdf = () => {
    setError("");
    const outputFiles = results.map((result) => new File([result.blob], result.fileName, { type: result.mimeType }));
    if (!outputFiles.length) return;
    sender.send({
      receiverId: "image-to-pdf",
      entryPath: "/tools/pdf-converter/image-to-pdf",
      files: outputFiles,
      origin: "generated",
      source: "image-studio",
    });
  };

  const displayStyle = image ? previewStyle(image) : undefined;
  const selectedButtonDisabled = !file || !slices.length || includedCount === 0 || verticalInvalid || progress.status === "running";

  return <UtilitySectionCard title={copy.title} description={copy.description}>
    <FileDropZone
      disabled={progress.status === "running" || !active && Boolean(file)}
      files={file ? [file] : []}
      onFiles={prepareIncomingFiles}
      accept={RASTER_IMAGE_ACCEPT}
      hint={copy.hint}
      accent="sky"
    />
    {fileError && <UtilityNotice kind="error" role="alert" className="mt-2">{fileError}</UtilityNotice>}
    {error && <UtilityNotice kind="error" role="alert" className="mt-2" data-testid="image-split-error">{error}</UtilityNotice>}

    <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={copy.modeLabel}>
      {([
        ["auto", copy.modeAuto],
        ["grid", copy.modeGrid],
        ["vertical", copy.modeVertical],
      ] as const).map(([value, label]) => <Button
        key={value}
        type="button"
        variant={mode === value ? "default" : "outline"}
        className={cn("min-h-11 flex-1 rounded-xl px-3 max-[620px]:flex-1", mode === value && "bg-sky-700 text-white hover:bg-sky-800")}
        aria-pressed={mode === value}
        data-testid={`split-mode-${value}`}
        disabled={progress.status === "running"}
        onClick={() => switchMode(value)}
      >{label}</Button>)}
    </div>

    {mode === "auto" && <div className="image-settings-grid mt-3 grid grid-cols-2 gap-2.5 max-[620px]:grid-cols-1" data-testid="split-auto-settings">
      <UtilityField>
        <span>{copy.sensitivity} <b className="tabular-nums text-sky-700 dark:text-sky-300">{sensitivity}</b></span>
        <input className="h-10 w-full [accent-color:var(--color-sky-700)]" data-testid="split-sensitivity" type="range" min={1} max={100} step={1} value={sensitivity} disabled={progress.status === "running"} onChange={(event) => { setSensitivity(Math.max(1, Math.min(100, Number(event.target.value) || 1))); clearResults(); }} />
      </UtilityField>
      <div className="grid grid-cols-2 gap-2.5">
        <UtilityField>
          <span>{copy.minWidth}</span>
          <UtilityInput
            data-testid="split-min-width"
            type="number"
            min={1}
            value={minWidthInput}
            disabled={progress.status === "running"}
            onChange={(event) => {
              const raw = event.target.value;
              setMinWidthInput(raw);
              const parsed = parseStrictInt(raw);
              if (parsed !== null && parsed >= 1) {
                setMinWidth(parsed);
                clearResults();
              }
            }}
            onBlur={() => {
              const trimmed = minWidthInput.trim();
              if (!trimmed) {
                setMinWidthInput(String(minWidth));
                return;
              }
              const parsed = Number(trimmed);
              const next = Number.isFinite(parsed) ? Math.max(1, Math.round(parsed)) : minWidth;
              setMinWidth(next);
              setMinWidthInput(String(next));
            }}
          />
        </UtilityField>
        <UtilityField>
          <span>{copy.minHeight}</span>
          <UtilityInput
            data-testid="split-min-height"
            type="number"
            min={1}
            value={minHeightInput}
            disabled={progress.status === "running"}
            onChange={(event) => {
              const raw = event.target.value;
              setMinHeightInput(raw);
              const parsed = parseStrictInt(raw);
              if (parsed !== null && parsed >= 1) {
                setMinHeight(parsed);
                clearResults();
              }
            }}
            onBlur={() => {
              const trimmed = minHeightInput.trim();
              if (!trimmed) {
                setMinHeightInput(String(minHeight));
                return;
              }
              const parsed = Number(trimmed);
              const next = Number.isFinite(parsed) ? Math.max(1, Math.round(parsed)) : minHeight;
              setMinHeight(next);
              setMinHeightInput(String(next));
            }}
          />
        </UtilityField>
      </div>
      <div className="col-span-full flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" className="min-h-11 rounded-xl" data-testid="split-detect" disabled={!file || detecting || progress.status === "running"} onClick={() => { clearResults(); setDetectVersion((value) => value + 1); }}><Scissors size={16} /> {copy.detectAgain}</Button>
        {detecting && <span className="text-xs text-muted-foreground" role="status">{copy.detecting}</span>}
      </div>
    </div>}

    {mode === "grid" && <div className="image-settings-grid mt-3 grid grid-cols-2 gap-2.5 max-[620px]:grid-cols-1" data-testid="split-grid-settings">
      <UtilityField>
        <span>{copy.rows}</span>
        <UtilityInput
          data-testid="split-rows"
          type="number"
          min={MIN_GRID_LINES}
          max={MAX_GRID_LINES}
          value={rowsInput}
          disabled={progress.status === "running"}
          onChange={(event) => {
            const raw = event.target.value;
            setRowsInput(raw);
            const parsed = parseStrictInt(raw);
            if (parsed !== null && parsed >= MIN_GRID_LINES && parsed <= MAX_GRID_LINES) {
              setRows(parsed);
              clearResults();
            }
          }}
          onBlur={() => {
            const trimmed = rowsInput.trim();
            if (!trimmed) {
              setRowsInput(String(rows));
              return;
            }
            const parsed = Number(trimmed);
            const next = Number.isFinite(parsed)
              ? Math.max(MIN_GRID_LINES, Math.min(MAX_GRID_LINES, Math.round(parsed)))
              : rows;
            if (next !== rows) clearResults();
            setRows(next);
            setRowsInput(String(next));
          }}
        />
      </UtilityField>
      <UtilityField>
        <span>{copy.columns}</span>
        <UtilityInput
          data-testid="split-columns"
          type="number"
          min={MIN_GRID_LINES}
          max={MAX_GRID_LINES}
          value={columnsInput}
          disabled={progress.status === "running"}
          onChange={(event) => {
            const raw = event.target.value;
            setColumnsInput(raw);
            const parsed = parseStrictInt(raw);
            if (parsed !== null && parsed >= MIN_GRID_LINES && parsed <= MAX_GRID_LINES) {
              setColumns(parsed);
              clearResults();
            }
          }}
          onBlur={() => {
            const trimmed = columnsInput.trim();
            if (!trimmed) {
              setColumnsInput(String(columns));
              return;
            }
            const parsed = Number(trimmed);
            const next = Number.isFinite(parsed)
              ? Math.max(MIN_GRID_LINES, Math.min(MAX_GRID_LINES, Math.round(parsed)))
              : columns;
            if (next !== columns) clearResults();
            setColumns(next);
            setColumnsInput(String(next));
          }}
        />
      </UtilityField>
    </div>}

    {mode === "vertical" && <div className="mt-3 grid gap-2.5" data-testid="split-vertical-settings">
      <div className="image-settings-grid grid grid-cols-2 gap-2.5 max-[620px]:grid-cols-1">
        <UtilityField>
          <span>{copy.height}</span>
          <UtilityInput
            data-testid="split-height"
            type="number"
            min={1}
            value={verticalHeightInput}
            disabled={progress.status === "running"}
            onChange={(event) => {
              setVerticalHeightInput(event.target.value);
              setExcluded(new Set());
              clearResults();
            }}
          />
        </UtilityField>
        <UtilityField>
          <span>{copy.overlap}</span>
          <UtilityInput
            data-testid="split-overlap"
            type="number"
            min={0}
            max={MAX_VERTICAL_OVERLAP_PX}
            value={overlapInput}
            disabled={progress.status === "running"}
            onChange={(event) => {
              setOverlapInput(event.target.value);
              setExcluded(new Set());
              clearResults();
            }}
          />
        </UtilityField>
      </div>
      <p className="m-0 text-xs leading-relaxed text-muted-foreground" data-testid="split-overlap-help">{copy.overlapHelp}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          className="min-h-11 rounded-xl"
          data-testid="split-a4"
          disabled={!image || progress.status === "running"}
          onClick={() => {
            if (!image) return;
            setVerticalHeightInput(String(a4PortraitHeight(image.width)));
            setExcluded(new Set());
            clearResults();
          }}
        >{copy.a4Preset}</Button>
        <span className="text-xs text-muted-foreground">{copy.lastHeightLabel}: <strong className="text-foreground tabular-nums" data-testid="split-last-height">{formatSplitCopy(copy.lastHeightValue, { px: lastHeight })}</strong></span>
      </div>
      {verticalInvalid && <UtilityNotice kind="error" role="alert" data-testid="split-vertical-invalid">{verticalError}</UtilityNotice>}
    </div>}

    {showAutoNotFound && <UtilityNotice kind="warning" role="status" className="mt-3" data-testid="split-auto-not-found">{copy.autoNotFound}</UtilityNotice>}

    {image && mode !== "vertical" && <div className="mt-3 rounded-xl border border-border bg-muted/30 p-3" data-testid="split-cut-controls">
      <h3 className="mb-2 text-sm font-bold">{copy.cutsTitle}</h3>
      <div className="grid gap-2">
        {(["x", "y"] as const).map((axis) => {
          const list = cuts[axis];
          const size = axis === "x" ? image.width : image.height;
          return <div className="grid gap-1.5" key={axis}>
            <span className="text-xs font-bold text-muted-foreground">{axis === "x" ? copy.xCutsLabel : copy.yCutsLabel}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {list.map((cut, index) => {
                const draftKey = `${axis}-${index}`;
                return <div className="flex items-center gap-1" key={draftKey}>
                  <UtilityInput
                    data-testid={`split-cut-${axis}-input-${index}`}
                    className="h-10 w-[92px] tabular-nums"
                    type="number"
                    min={1}
                    max={Math.max(1, size - 1)}
                    value={cutDrafts[draftKey] ?? String(cut)}
                    disabled={progress.status === "running"}
                    onChange={(event) => handleCutInputChange(axis, index, event.target.value)}
                    onBlur={() => commitCutDraft(axis, index)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        commitCutDraft(axis, index);
                      }
                    }}
                    aria-label={formatSplitCopy(copy.cutPositionLabel, { n: index + 1 })}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="size-10 rounded-xl"
                    data-testid={`split-cut-${axis}-remove-${index}`}
                    aria-label={formatSplitCopy(copy.removeCut, { n: index + 1 })}
                    disabled={progress.status === "running"}
                    onClick={() => removeCut(axis, index)}
                  ><Trash2 size={15} /></Button>
                </div>;
              })}
              <Button type="button" variant="outline" className="min-h-10 rounded-xl" data-testid={`split-add-${axis}-cut`} disabled={!image || progress.status === "running"} onClick={() => addCut(axis)}><Plus size={15} /> {axis === "x" ? copy.addXCut : copy.addYCut}</Button>
            </div>
          </div>;
        })}
      </div>
    </div>}

    <div className="mt-3 rounded-2xl border border-border bg-muted p-3 shadow-none" data-testid="split-preview-card">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <strong className="flex items-center gap-2 text-[13px] text-sky-700 dark:text-sky-300"><Scissors size={17} /> {copy.previewLabel}</strong>
        <small className="text-xs text-muted-foreground" data-testid="split-piece-count">{formatSplitCopy(copy.pieceCount, { included: includedCount, total: slices.length })}</small>
      </div>
      {!image && <div className="grid min-h-[180px] place-items-center text-xs font-bold text-muted-foreground">{copy.previewEmpty}</div>}
      {image && previewUrl && <div className="max-h-[520px] overflow-auto">
        <div ref={previewRef} data-testid="split-preview" className="relative mx-auto overflow-hidden rounded-xl border border-border bg-[repeating-conic-gradient(#ececf0_0_25%,#f8f8fa_0_50%)] bg-[length:16px_16px] dark:bg-[repeating-conic-gradient(#242426_0_25%,#303033_0_50%)]" style={displayStyle}>
          <img className="absolute inset-0 block h-full w-full select-none" src={previewUrl} alt={file?.name || copy.previewLabel} draggable={false} />
          {slices.map((slice, index) => {
            const isExcluded = excluded.has(index);
            return <button
              key={`${index}-${slice.x}-${slice.y}-${slice.width}-${slice.height}`}
              type="button"
              data-testid="split-piece"
              data-piece-index={index}
              data-excluded={isExcluded ? "true" : "false"}
              aria-pressed={!isExcluded}
              aria-label={formatSplitCopy(copy.pieceLabel, { n: index + 1 })}
              className={cn(
                "absolute z-10 flex items-center justify-center border border-sky-500/70 bg-sky-400/10 p-0 text-center text-[11px] font-bold text-sky-900 transition-colors dark:text-sky-100",
                isExcluded && "bg-slate-900/55 text-white opacity-90",
              )}
              style={{
                left: `${slice.x / image.width * 100}%`,
                top: `${slice.y / image.height * 100}%`,
                width: `${slice.width / image.width * 100}%`,
                height: `${slice.height / image.height * 100}%`,
              }}
              onClick={() => togglePiece(index)}
            >
              <span className="pointer-events-none absolute left-1 top-1 rounded bg-sky-600 px-1.5 py-0.5 text-[11px] leading-none text-white">#{index + 1}</span>
              {isExcluded && <span className="pointer-events-none rounded bg-slate-900/70 px-1.5 py-0.5 text-[10px] leading-none text-white">{copy.pieceExcluded}</span>}
            </button>;
          })}
          {mode !== "vertical" && !hidePreviewCutLines && (["x", "y"] as const).flatMap((axis) => cuts[axis].map((cut, index) => {
            const size = axis === "x" ? image.width : image.height;
            const low = index === 0 ? 1 : cuts[axis][index - 1] + 1;
            const high = index === cuts[axis].length - 1 ? size - 1 : cuts[axis][index + 1] - 1;
            const style = axis === "x"
              ? { left: `${cut / size * 100}%`, top: 0, width: "14px", height: "100%", transform: "translateX(-50%)" }
              : { top: `${cut / size * 100}%`, left: 0, height: "14px", width: "100%", transform: "translateY(-50%)" };
            return <div
              key={`${axis}-cut-${index}`}
              role="slider"
              tabIndex={0}
              aria-orientation={axis === "x" ? "vertical" : "horizontal"}
              aria-label={formatSplitCopy(axis === "x" ? copy.cutXLabel : copy.cutYLabel, { n: index + 1 })}
              aria-valuemin={low}
              aria-valuemax={Math.max(low, high)}
              aria-valuenow={cut}
              data-testid={`split-cut-${axis}-${index}`}
              className={cn(
                "absolute z-20 touch-none outline-none cursor-col-resize focus-visible:outline-2 focus-visible:outline-sky-600",
                axis === "y" && "cursor-row-resize",
              )}
              style={style}
              onPointerDown={(event) => startDrag(axis, index, event)}
              onKeyDown={(event) => handleCutKeyDown(axis, index, cut, event)}
            >
              <span className={cn(
                "pointer-events-none absolute bg-sky-500 shadow-[0_0_0_1px_rgba(255,255,255,.7)]",
                axis === "x" ? "left-1/2 top-0 h-full w-[2px] -translate-x-1/2" : "left-0 top-1/2 h-[2px] w-full -translate-y-1/2",
              )} />
            </div>;
          }))}
        </div>
      </div>}
    </div>

    <div className="image-settings-grid mt-3 grid grid-cols-3 gap-2.5 max-[620px]:grid-cols-1">
      <FormatField value={format} onChange={setFormat} />
      <RangeField label={t("image.batch.quality")} value={quality} min={0.4} max={1} step={0.05} onChange={setQuality} />
      <div className="rounded-xl border border-border bg-muted/30 p-2.5">
        <label className="flex min-h-11 cursor-pointer items-start gap-2 text-[13px]">
          <input type="checkbox" className="mt-0.5 size-5 shrink-0 rounded border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 focus-visible:ring-offset-2 dark:focus-visible:ring-sky-400 dark:focus-visible:ring-offset-background" data-testid="split-strip-metadata" checked={stripMetadata} disabled={progress.status === "running"} onChange={(event) => setStripMetadata(event.target.checked)} />
          <span><strong className="block">{t("image.batch.stripMetadata")}</strong><span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{t("image.batch.stripMetadataHelp")}</span></span>
        </label>
      </div>
    </div>

    <div className="mt-4 flex justify-end max-[620px]:block" data-testid="image-split-action">
      <div className="w-full max-w-[310px] max-[620px]:max-w-none">
        <PrimaryButton accent="sky" disabled={selectedButtonDisabled} loading={progress.status === "running"} onClick={() => void execute()}><Download size={18} /> {t("image.batch.download")}</PrimaryButton>
      </div>
    </div>

    {results.length > 0 && <section className="mt-4" aria-label={copy.resultTitle} data-testid="image-split-results">
      <h3 className="mb-2 font-bold">{copy.resultTitle}</h3>
      <ul className="grid gap-2">
        {results.map((result, index) => <li key={`${result.fileName}-${index}`} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3" data-testid="image-split-result">
          <div className="min-w-0 flex-1 basis-40">
            <strong className="block break-all text-sm">{result.fileName}</strong>
            <span className="text-xs text-muted-foreground">{result.mimeType} · {result.size.toLocaleString(language)} {copy.bytes}</span>
          </div>
        </li>)}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" className="min-h-11 rounded-xl bg-sky-700 text-white hover:bg-sky-800" data-testid="image-split-send-pdf" disabled={progress.status === "running" || results.length > 50} onClick={sendToPdf}><FileText size={17} /> {copy.sendToPdf}</Button>
        {results.length > 50 && <span className="text-xs text-muted-foreground" data-testid="image-split-send-pdf-limit">{copy.sendToPdfLimit}</span>}
        {sender.reason && <span className="text-xs text-red-700 dark:text-red-300" role="status">{copy.sendFailed}</span>}
      </div>
    </section>}
  </UtilitySectionCard>;
}

import { ActiveSelection, Canvas, Circle, FabricImage, FabricObject, IText, Line, PencilBrush, Point, Rect, filters, util, type TMat2D, type TPointerEvent } from "fabric";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { HandoffInput, IntakeContext } from "../../app/memoryHandoff";
import { ImageIcon, Download } from "lucide-react";

import { ToolGuideLink } from "../../components/ToolGuideLink";
import { UtilityInput, UtilityNotice, UtilitySectionCard } from "../../components/UtilitySurface";
import { FileDropZone, PrimaryButton, SegmentedControl, ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { cn } from "../../lib/utils";
import { useConfirmation } from "../../hooks/useConfirmation";
import { ImageEditorContextMenu } from "./ImageEditorContextMenu";
import { ImageEditorMinibar } from "./ImageEditorMinibar";
import { ImageEditorPanel } from "./ImageEditorPanel";
import { ImageEditorToolbar } from "./ImageEditorToolbar";
import { ImageEditorViewportControls } from "./ImageEditorViewportControls";
import { getImageStudioStickerUrl, type ImageStudioSticker } from "./imageStudioStickers";
import { ClipboardHint, RASTER_IMAGE_ACCEPT, filterRasterImages, useClipboardImages } from "./imageStudioShared";
import { applyEditorShapeStyle, createEditorShape, getEditorShapeKind } from "./imageEditorShapes";
import { alignEditorObjects, enforceEditorLayerInvariant, isEditorAdditionalLayer, isEditorOverlay, isEditorRegionEffect, moveEditorLayer } from "./imageEditorLayers";
import {
  EMPTY_EDITOR_SELECTION,
  type EditorAlignment,
  type EditorDrawTool,
  type EditorInteractionMode,
  type EditorLayerItem,
  type EditorMinibarPosition,
  type EditorPanelName,
  type EditorSelectionState,
  type EditorShapeKind,
  type RegionEffect,
} from "./imageEditorTypes";
import { resolveRegionEffectSourceStrength } from "./regionEffectTransform";
import type { ImageOutputFormat } from "./types";
import { setUnsavedWork } from "../../app/toolState";
import { useImageSend } from "./editor/useImageSend";
import { imageDirectDirty, type ImageDirectPreset } from "./imageDirect";
import type { ImageEditorDirectHandle } from "./ImageStudioPage";
import {
  EDITOR_EXPORT_MAX_DIMENSION,
  EDITOR_WORK_MAX_DIMENSION,
  canvasToBlob,
  clampEditorDimension,
  encodeEditorExportCanvas,
  getOriginalQualityExportPlan,
  normalizeEditorDimensions,
  renderEditorExportSize,
  resizeLockedDimensions,
  stripExtension,
  type EditorDimensions,
  type EditorExportMode,
} from "./imageEditorExport";
import {
  CROP_PRESET_RATIOS,
  applyEditorInteractivity,
  canFitCropRatio,
  configureCropOverlay,
  constrainCropOverlay,
  createRegionDragSelection,
  createRegionEffectCanvas,
  fitCropRatioDimensions,
  getCropOverlaySelection,
  getEditorLayerKind,
  getEditorSelectionState,
  isNonPrimaryMouseEvent,
  isRegionMode,
  mapSelectionToImagePixels,
  setEditorActiveObjects,
  syncRegionEffectTransform,
  syncRegionEffectTransforms,
  type CropRatio,
  type EditorFabricObject,
  type RegionLabelPosition,
  type RegionSelection,
} from "./imageEditorCanvasUtils";
import {
  EDITOR_MAX_ZOOM,
  EDITOR_MIN_ZOOM,
  EDITOR_ZOOM_STEPS,
  IDENTITY_VIEWPORT,
  cancelCurrentFabricInteraction,
  installEditorViewportGestures,
  useResponsiveFabricCanvas,
} from "./imageEditorViewport";

const EDITOR_PANEL_STORAGE_KEY = "worklazy:image-editor-panel-collapsed";

function protectImageInput() {
  setUnsavedWork("image-studio", { hasWork: true, kind: "files", scopePath: "/tools/image-studio" });
}

interface EditorContextMenuState {
  left: number;
  top: number;
  target: FabricObject;
  multiple: boolean;
  text: boolean;
}

interface EditorHistorySnapshot {
  canvas: object;
  width: number;
  height: number;
  brightness: number;
  contrast: number;
  hue: number;
  background: string;
  transparentBackground: boolean;
  baseLocked: boolean;
  outputMultiplier: number;
  sourceFrame?: boolean;
}

export function ImageEditor({ active, preset, handleRef, onDirty, onEditedResult, batchCount, batchNotice }: { onEditedResult: (file: File) => void; batchCount: number; batchNotice?: "added" | "limit"; active: boolean; preset?: ImageDirectPreset; handleRef: React.MutableRefObject<ImageEditorDirectHandle | undefined>; onDirty: (dirty: boolean) => void }) {
  const { t: sendT } = useTranslation("common");
  const { confirm: confirmEdit, confirmation: editConfirmation } = useConfirmation();
  const { preparedSend, reason: sendReason, prepareAndSend, retryPrepared, downloadPrepared, invalidatePrepared } = useImageSend();
  const batchAddLock = useRef(false);
  const batchAddTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [addingToBatch, setAddingToBatch] = useState(false);
  useEffect(() => () => clearTimeout(batchAddTimer.current), []);
  const activeRef = useRef(active);
  activeRef.current = active;
  const acceptedPresetRef = useRef(preset);
  acceptedPresetRef.current = preset;
  const editController = useRef<AbortController | undefined>(undefined);
  const pendingImageFile = useRef<File | undefined>(undefined);
  const loadImageTask = useRef<Promise<boolean>>(Promise.resolve(false));
  const intakeGeneration = useRef(0);
  const loadImageHandler = useRef<((file?: File) => Promise<boolean>) | undefined>(undefined);
  const resumeImageGeneration = useRef(0);
  const [loadingImage, setLoadingImage] = useState(false);
  const emptyReadyHistoryLength = useRef<number | undefined>(undefined);
  const { t } = useTranslation("features");
  const canvasElement = useRef<HTMLCanvasElement>(null);
  const stageElement = useRef<HTMLDivElement>(null);
  const canvas = useRef<Canvas | undefined>(undefined);
  const baseImage = useRef<FabricImage | undefined>(undefined);
  const sourceUrl = useRef<string | undefined>(undefined);
  const outputMultiplierRef = useRef(1);
  const cropOverlay = useRef<Rect | undefined>(undefined);
  const effectOverlay = useRef<Rect | undefined>(undefined);
  const cropOrigin = useRef<{ x: number; y: number } | undefined>(undefined);
  const effectOrigin = useRef<{ x: number; y: number } | undefined>(undefined);
  const cropSelectionRef = useRef<RegionSelection | undefined>(undefined);
  const effectSelectionRef = useRef<RegionSelection | undefined>(undefined);
  const cropRatioRef = useRef<CropRatio>(undefined);
  const cropDragRatioRef = useRef<CropRatio>(undefined);
  const regionEffectUrls = useRef(new Set<string>());
  const regionEffectBusyRef = useRef(false);
  const interactionModeRef = useRef<EditorInteractionMode>("select");
  const mobilePanelLayoutRef = useRef(false);
  const sanitizingSelectionRef = useRef(false);
  const layerIdsRef = useRef(new WeakMap<FabricObject, string>());
  const layerObjectsRef = useRef(new Map<string, FabricObject>());
  const nextLayerIdRef = useRef(1);
  const historyRef = useRef<string[]>([]);
  const historyIndexRef = useRef(-1);
  const restoringRef = useRef(false);
  const snapshotTimerRef = useRef<number | undefined>(undefined);
  const [file, setFile] = useState<File>();
  const [text, setText] = useState("Worklazy Tools");
  const [brightness, setBrightness] = useState(0);
  const [contrast, setContrast] = useState(0);
  const [hue, setHue] = useState(0);
  const [format, setFormat] = useState<ImageOutputFormat>("png");
  const [outputMultiplier, setOutputMultiplier] = useState(1);
  const [sourceFrame, setSourceFrame] = useState(false);
  const [canvasDimensions, setCanvasDimensions] = useState<EditorDimensions>({ width: 900, height: 600 });
  const [resampleDimensions, setResampleDimensions] = useState<EditorDimensions>({ width: 900, height: 600 });
  const [canvasResizeDimensions, setCanvasResizeDimensions] = useState<EditorDimensions>({ width: 900, height: 600 });
  const [resampleRatioLocked, setResampleRatioLocked] = useState(true);
  const [exportMode, setExportMode] = useState<EditorExportMode>("original");
  const [exportDimensions, setExportDimensions] = useState<EditorDimensions>({ width: 900, height: 600 });
  const [exportRatioLocked, setExportRatioLocked] = useState(true);
  const [background, setBackground] = useState("#ffffff");
  const [transparentBackground, setTransparentBackground] = useState(false);
  const [baseLocked, setBaseLocked] = useState(true);
  const [interactionMode, setInteractionMode] = useState<EditorInteractionMode>("select");
  const [activePanel, setActivePanel] = useState<EditorPanelName>("select");
  const [drawTool, setDrawTool] = useState<EditorDrawTool>("pencil");
  const [drawColor, setDrawColor] = useState("#1d1d1f");
  const [drawWidth, setDrawWidth] = useState(7);
  const [viewZoom, setViewZoom] = useState(1);
  const [historyState, setHistoryState] = useState({ index: -1, length: 0 });
  const [stageDragging, setStageDragging] = useState(false);
  const [selectionState, setSelectionState] = useState<EditorSelectionState>(EMPTY_EDITOR_SELECTION);
  const [layers, setLayers] = useState<EditorLayerItem[]>([]);
  const [minibarPosition, setMinibarPosition] = useState<EditorMinibarPosition>();
  const [contextMenu, setContextMenu] = useState<EditorContextMenuState>();
  const [editorError, setEditorError] = useState("");
  useEffect(() => {
    if (!editorError) return;
    const frame = requestAnimationFrame(() => {
      const heading = canvasElement.current?.closest('[data-image-owner="editor"]')?.querySelector<HTMLElement>('[data-testid="image-editor-error"]');
      heading?.focus({ preventScroll: true }); heading?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [editorError]);
  const [cropSelection, setCropSelection] = useState<RegionSelection>();
  const [cropRatio, setCropRatio] = useState<CropRatio>(undefined);
  const [effectSelection, setEffectSelection] = useState<RegionSelection>();
  const [regionLabelPosition, setRegionLabelPosition] = useState<RegionLabelPosition>();
  const [regionEffect, setRegionEffect] = useState<RegionEffect>("mosaic");
  const [regionEffectStrength, setRegionEffectStrength] = useState(16);
  const [regionEffectBusy, setRegionEffectBusy] = useState(false);
  const [stickerBusy, setStickerBusy] = useState(false);
  const [panelCollapsed, setPanelCollapsed] = useState(readStoredEditorPanelCollapsed);
  const mobilePanelLayout = useEditorMobilePanelLayout();
  mobilePanelLayoutRef.current = mobilePanelLayout;
  const effectivePanelCollapsed = panelCollapsed && !mobilePanelLayout;
  useEffect(() => { invalidatePrepared(); }, [format, exportMode, exportDimensions.width, exportDimensions.height, exportRatioLocked, invalidatePrepared]);
  const editorSettings = useRef({ brightness, contrast, hue, background, transparentBackground, baseLocked, sourceFrame });
  editorSettings.current = { brightness, contrast, hue, background, transparentBackground, baseLocked, sourceFrame };
  const useCanvasExportFrame = useCallback(() => {
    const changed = editorSettings.current.sourceFrame;
    setSourceFrame(false); editorSettings.current.sourceFrame = false;
    return changed;
  }, []);
  cropRatioRef.current = cropRatio;

  const applyDirectPreset = (next?: ImageDirectPreset) => {
    const resume = pendingImageFile.current;
    const generation = ++resumeImageGeneration.current;
    editController.current?.abort();
    if (resume) void loadImageTask.current.then(() => { if (generation === resumeImageGeneration.current) void loadImageHandler.current?.(resume); });
    editController.current = undefined;
    setLoadingImage(false);
    setRegionEffectBusy(false);
    regionEffectBusyRef.current = false;
    setStickerBusy(false);
    setActivePanel(next?.panel ?? "select");
    setInteractionMode(next?.interactionMode ?? "select");
    interactionModeRef.current = next?.interactionMode ?? "select";
    if (next?.purpose === "mosaic") setRegionEffect(next.regionEffect);
    if (next?.purpose === "watermark") setText(next.text);
  };
  useLayoutEffect(() => { applyDirectPreset(preset); }, [preset]);
  useLayoutEffect(() => { onDirty(imageDirectDirty({ file, historyLength: historyState.length, emptyReadyHistoryLength: emptyReadyHistoryLength.current ?? historyState.length, regionEffectBusy, stickerBusy, status: loadingImage ? "running" : "idle", result: !!preparedSend, otherTabHasInput: batchCount > 0, otherTabHasResult: false, otherTabRunning: false })); }, [file, historyState.length, regionEffectBusy, stickerBusy, loadingImage, batchCount, onDirty, preparedSend]);
  useEffect(() => () => { ++intakeGeneration.current; resumeImageGeneration.current += 1; editController.current?.abort(); }, []);
  const updateOutputMultiplier = useCallback((value: number) => {
    const normalized = Math.max(Number.EPSILON, Number.isFinite(value) ? value : 1);
    outputMultiplierRef.current = normalized;
    setOutputMultiplier(normalized);
  }, []);

  const syncDimensionControls = useCallback((width: number, height: number) => {
    const next = { width: clampEditorDimension(width, EDITOR_WORK_MAX_DIMENSION), height: clampEditorDimension(height, EDITOR_WORK_MAX_DIMENSION) };
    setCanvasDimensions(next);
    setResampleDimensions(next);
    setCanvasResizeDimensions(next);
    setExportDimensions(next);
  }, []);

  const updateMinibarPosition = useCallback(() => {
    const instance = canvas.current;
    const stage = stageElement.current;
    const object = instance?.getActiveObject();
    const role = object && (object as EditorFabricObject).worklazyRole;
    if (!instance || !stage || !object || object === cropOverlay.current || object === effectOverlay.current || role === "region-effect" || role === "crop-overlay") {
      setMinibarPosition(undefined);
      return;
    }
    const canvasBounds = instance.upperCanvasEl.getBoundingClientRect();
    const stageBounds = stage.getBoundingClientRect();
    const objectBounds = object.getBoundingRect();
    const scaleX = canvasBounds.width / Math.max(1, instance.getWidth());
    const scaleY = canvasBounds.height / Math.max(1, instance.getHeight());
    const [zoomX, , , zoomY, panX, panY] = instance.viewportTransform;
    const rawLeft = canvasBounds.left - stageBounds.left + ((objectBounds.left + objectBounds.width / 2) * zoomX + panX) * scaleX;
    const rawTop = canvasBounds.top - stageBounds.top + (objectBounds.top * zoomY + panY) * scaleY - 10;
    const minibar = stage.querySelector<HTMLElement>("[data-testid='image-editor-minibar']");
    const minibarWidth = minibar?.getBoundingClientRect().width || Math.min(310, stage.clientWidth - 16);
    const horizontalInset = Math.min(stage.clientWidth / 2, minibarWidth / 2 + 8);
    setMinibarPosition({
      left: Math.max(horizontalInset, Math.min(stage.clientWidth - horizontalInset, rawLeft)),
      top: Math.max(58, Math.min(stage.clientHeight - 8, rawTop)),
    });
  }, []);

  const syncLayerPanel = useCallback(() => {
    const instance = canvas.current;
    if (!instance) {
      layerObjectsRef.current.clear();
      setLayers([]);
      return;
    }
    const active = new Set(instance.getActiveObjects());
    const nextObjects = instance.getObjects().filter((object) => !isEditorRegionEffect(object) && !isEditorOverlay(object)).reverse();
    layerObjectsRef.current.clear();
    setLayers(nextObjects.map((object) => {
      let id = layerIdsRef.current.get(object);
      if (!id) {
        id = `layer-${nextLayerIdRef.current++}`;
        layerIdsRef.current.set(object, id);
      }
      layerObjectsRef.current.set(id, object);
      const kind = getEditorLayerKind(object);
      return {
        id,
        kind,
        name: object instanceof IText && object.text.trim() ? object.text.trim() : undefined,
        visible: object.visible,
        isBase: object === baseImage.current || (object as EditorFabricObject).worklazyRole === "base",
        active: active.has(object),
      };
    }));
  }, []);

  const updateRegionLabelPosition = useCallback(() => {
    const instance = canvas.current;
    const stage = stageElement.current;
    const selection = interactionModeRef.current === "crop"
      ? cropSelectionRef.current
      : interactionModeRef.current === "effect" ? effectSelectionRef.current : undefined;
    if (!instance || !stage || !selection) {
      setRegionLabelPosition(undefined);
      return;
    }
    const canvasBounds = instance.upperCanvasEl.getBoundingClientRect();
    const stageBounds = stage.getBoundingClientRect();
    const scaleX = canvasBounds.width / Math.max(1, instance.getWidth());
    const scaleY = canvasBounds.height / Math.max(1, instance.getHeight());
    const [zoomX, , , zoomY, panX, panY] = instance.viewportTransform;
    setRegionLabelPosition({
      left: canvasBounds.left - stageBounds.left + ((selection.left + selection.width) * zoomX + panX) * scaleX,
      top: canvasBounds.top - stageBounds.top + ((selection.top + selection.height) * zoomY + panY) * scaleY,
    });
  }, []);

  const updateFloatingOverlays = useCallback(() => {
    updateMinibarPosition();
    updateRegionLabelPosition();
  }, [updateMinibarPosition, updateRegionLabelPosition]);

  const syncCanvasDisplay = useResponsiveFabricCanvas(canvas, stageElement, updateFloatingOverlays);

  useEffect(() => {
    try {
      sessionStorage.setItem(EDITOR_PANEL_STORAGE_KEY, panelCollapsed ? "1" : "0");
    } catch {
      // The editor remains usable when session storage is unavailable.
    }
  }, [panelCollapsed]);

  useEffect(() => {
    if (!contextMenu) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest("[data-testid='image-editor-context-menu']")) setContextMenu(undefined);
    };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setContextMenu(undefined); };
    const close = () => setContextMenu(undefined);
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [contextMenu]);

  useEffect(() => {
    window.requestAnimationFrame(syncCanvasDisplay);
  }, [effectivePanelCollapsed, syncCanvasDisplay]);

  const applyViewportTransform = useCallback((instance: Canvas, viewport: TMat2D) => {
    instance.setViewportTransform(viewport);
    setViewZoom(instance.getZoom());
    instance.requestRenderAll();
    window.requestAnimationFrame(updateFloatingOverlays);
  }, [updateFloatingOverlays]);

  const resetViewport = useCallback((instance = canvas.current) => {
    if (!instance) return;
    applyViewportTransform(instance, [...IDENTITY_VIEWPORT]);
    window.requestAnimationFrame(syncCanvasDisplay);
  }, [applyViewportTransform, syncCanvasDisplay]);

  const changeViewZoom = useCallback((direction: "in" | "out") => {
    const instance = canvas.current;
    if (!instance) return;
    const current = instance.getZoom();
    const candidates = direction === "in" ? EDITOR_ZOOM_STEPS : [...EDITOR_ZOOM_STEPS].reverse();
    const next = candidates.find((value) => direction === "in" ? value > current + 0.001 : value < current - 0.001);
    if (next === undefined) return;
    const center = new Point(instance.getWidth() / 2, instance.getHeight() / 2);
    instance.zoomToPoint(center, next);
    setViewZoom(instance.getZoom());
    instance.requestRenderAll();
    window.requestAnimationFrame(updateFloatingOverlays);
  }, [updateFloatingOverlays]);

  const pushSnapshot = useCallback((immediate = false, reset = false) => {
    invalidatePrepared();
    const save = () => {
      const instance = canvas.current;
      if (!instance || restoringRef.current) return;
      const settings = editorSettings.current;
      const snapshot = JSON.stringify({
        canvas: instance.toJSON(),
        width: instance.getWidth(),
        height: instance.getHeight(),
        ...settings,
        outputMultiplier: outputMultiplierRef.current,
      } satisfies EditorHistorySnapshot);
      if (reset) {
        historyRef.current = [];
        historyIndexRef.current = -1;
      }
      if (historyRef.current[historyIndexRef.current] === snapshot) return;
      historyRef.current = historyRef.current.slice(0, historyIndexRef.current + 1);
      historyRef.current.push(snapshot);
      if (historyRef.current.length > 60) historyRef.current.shift();
      historyIndexRef.current = historyRef.current.length - 1;
      setHistoryState({ index: historyIndexRef.current, length: historyRef.current.length });
      regionEffectUrls.current.forEach((url) => {
        if (historyRef.current.some((entry) => entry.includes(url))) return;
        URL.revokeObjectURL(url);
        regionEffectUrls.current.delete(url);
      });
    };
    window.clearTimeout(snapshotTimerRef.current);
    if (immediate) save();
    else snapshotTimerRef.current = window.setTimeout(save, 80);
  }, [invalidatePrepared]);

  const syncSelectedObject = useCallback((object?: FabricObject) => {
    const role = object && (object as EditorFabricObject).worklazyRole;
    if (!object || object === cropOverlay.current || object === effectOverlay.current || role === "region-effect" || role === "crop-overlay") {
      setSelectionState(EMPTY_EDITOR_SELECTION);
      setMinibarPosition(undefined);
      syncLayerPanel();
      return;
    }
    setSelectionState(getEditorSelectionState(object));
    syncLayerPanel();
    window.requestAnimationFrame(updateMinibarPosition);
  }, [syncLayerPanel, updateMinibarPosition]);

  const sanitizeEditorSelection = useCallback((instance: Canvas, event?: Event) => {
    if (sanitizingSelectionRef.current) return instance.getActiveObject();
    const active = instance.getActiveObject();
    const rubberBandBaseOnly = active === baseImage.current && event?.type === "mouseup" && !mobilePanelLayoutRef.current;
    if (!(active instanceof ActiveSelection) && !rubberBandBaseOnly) return active;
    const selected = active instanceof ActiveSelection ? active.getObjects() : active ? [active] : [];
    const filtered = selected.filter((object) => object !== baseImage.current && isEditorAdditionalLayer(object, baseImage.current) && object.visible);
    if (active instanceof ActiveSelection && filtered.length === selected.length) return active;
    sanitizingSelectionRef.current = true;
    try {
      instance.discardActiveObject(event as TPointerEvent | undefined);
      setEditorActiveObjects(instance, filtered, event as TPointerEvent | undefined);
      instance.requestRenderAll();
      return instance.getActiveObject();
    } finally {
      sanitizingSelectionRef.current = false;
    }
  }, []);

  const syncCropOverlaySelection = useCallback((overlay: Rect, normalize = false, activeRatio: CropRatio = cropRatioRef.current) => {
    const instance = canvas.current;
    if (!instance || cropOverlay.current !== overlay) return;
    const selection = constrainCropOverlay(overlay, instance, normalize, activeRatio);
    cropSelectionRef.current = selection;
    setCropSelection(selection);
    instance.requestRenderAll();
    window.requestAnimationFrame(updateRegionLabelPosition);
  }, [updateRegionLabelPosition]);

  const clearCropSelection = useCallback(() => {
    const instance = canvas.current;
    const overlay = cropOverlay.current;
    cropOrigin.current = undefined;
    cropDragRatioRef.current = undefined;
    cropSelectionRef.current = undefined;
    setCropSelection(undefined);
    if (instance && overlay) {
      instance.remove(overlay);
      instance.requestRenderAll();
    }
    cropOverlay.current = undefined;
    if (interactionModeRef.current === "crop") setRegionLabelPosition(undefined);
  }, []);

  const clearEffectSelection = useCallback(() => {
    const instance = canvas.current;
    const overlay = effectOverlay.current;
    effectOrigin.current = undefined;
    effectSelectionRef.current = undefined;
    setEffectSelection(undefined);
    if (instance && overlay) {
      instance.remove(overlay);
      instance.requestRenderAll();
    }
    effectOverlay.current = undefined;
    if (interactionModeRef.current === "effect") setRegionLabelPosition(undefined);
  }, []);

  const clearRegionSelection = useCallback(() => {
    clearCropSelection();
    clearEffectSelection();
  }, [clearCropSelection, clearEffectSelection]);

  const setKeyboardRegionSelection = useCallback((mode: "crop" | "effect", selection: RegionSelection) => {
    const instance = canvas.current;
    if (!instance) return;
    const effectMode = mode === "effect";
    const overlayRef = effectMode ? effectOverlay : cropOverlay;
    let overlay = overlayRef.current;
    if (!overlay) {
      overlay = new Rect({
        ...selection,
        originX: "left",
        originY: "top",
        fill: effectMode ? "rgba(175,82,222,.14)" : "rgba(10,132,255,.14)",
        stroke: effectMode ? "#af52de" : "#0a84ff",
        strokeWidth: 2,
        strokeDashArray: [9, 6],
        strokeUniform: true,
        selectable: !effectMode,
        evented: !effectMode,
        excludeFromExport: true,
      });
      if (!effectMode) {
        (overlay as EditorFabricObject).worklazyRole = "crop-overlay";
        configureCropOverlay(overlay, () => cropRatioRef.current);
      }
      overlayRef.current = overlay;
      instance.add(overlay);
    }
    overlay.set({ ...selection, scaleX: 1, scaleY: 1 });
    overlay.setCoords();
    if (effectMode) {
      effectSelectionRef.current = selection;
      setEffectSelection(selection);
    } else {
      cropSelectionRef.current = selection;
      setCropSelection(selection);
      instance.setActiveObject(overlay);
    }
    instance.requestRenderAll();
    window.requestAnimationFrame(updateRegionLabelPosition);
  }, [updateRegionLabelPosition]);

  const handleStageKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const instance = canvas.current;
    if (!instance) return;
    const arrows = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
    const mode = interactionModeRef.current;
    if (isRegionMode(mode) && (event.key === "Enter" || arrows.includes(event.key))) {
      event.preventDefault();
      event.stopPropagation();
      const canvasWidth = instance.getWidth();
      const canvasHeight = instance.getHeight();
      const ratio = mode === "crop" ? cropRatioRef.current : undefined;
      const initialWidth = ratio ? Math.min(canvasWidth * 0.5, canvasHeight * 0.5 * ratio) : canvasWidth * 0.5;
      const initialHeight = ratio ? initialWidth / ratio : canvasHeight * 0.5;
      const initial: RegionSelection = {
        left: (canvasWidth - initialWidth) / 2,
        top: (canvasHeight - initialHeight) / 2,
        width: Math.max(10, initialWidth),
        height: Math.max(10, initialHeight),
      };
      const current = (mode === "crop" ? cropSelectionRef.current : effectSelectionRef.current) ?? initial;
      if (event.key === "Enter") {
        setKeyboardRegionSelection(mode, current);
        return;
      }
      const step = event.altKey ? 1 : 10;
      let next = { ...current };
      if (event.shiftKey) {
        const grow = event.key === "ArrowRight" || event.key === "ArrowDown" ? step : -step;
        if (ratio) {
          const proposedWidth = event.key === "ArrowLeft" || event.key === "ArrowRight"
            ? current.width + grow
            : (current.height + grow) * ratio;
          next.width = Math.max(10, Math.min(canvasWidth - current.left, proposedWidth));
          next.height = Math.max(10, Math.min(canvasHeight - current.top, next.width / ratio));
          next.width = next.height * ratio;
        } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          next.width = Math.max(10, Math.min(canvasWidth - current.left, current.width + grow));
        } else {
          next.height = Math.max(10, Math.min(canvasHeight - current.top, current.height + grow));
        }
      } else {
        if (event.key === "ArrowLeft") next.left -= step;
        if (event.key === "ArrowRight") next.left += step;
        if (event.key === "ArrowUp") next.top -= step;
        if (event.key === "ArrowDown") next.top += step;
        next.left = Math.max(0, Math.min(canvasWidth - next.width, next.left));
        next.top = Math.max(0, Math.min(canvasHeight - next.height, next.top));
      }
      setKeyboardRegionSelection(mode, next);
      return;
    }
    if (!arrows.includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 60 : event.altKey ? 1 : 20;
    const viewport = [...instance.viewportTransform] as TMat2D;
    if (event.key === "ArrowLeft") viewport[4] -= step;
    if (event.key === "ArrowRight") viewport[4] += step;
    if (event.key === "ArrowUp") viewport[5] -= step;
    if (event.key === "ArrowDown") viewport[5] += step;
    applyViewportTransform(instance, viewport);
  }, [applyViewportTransform, setKeyboardRegionSelection]);

  useEffect(() => {
    if (!canvasElement.current) return;
    // Keep construction in this React effect: synchronous failures reach RouteErrorBoundary.
    const instance = new Canvas(canvasElement.current, { width: 900, height: 600, backgroundColor: "#ffffff", preserveObjectStacking: true });
    canvas.current = instance;
    const disposeViewportGestures = installEditorViewportGestures({
      instance,
      stage: stageElement.current,
      onGestureStart: () => {
        cropOrigin.current = undefined;
        effectOrigin.current = undefined;
        const cancelledTarget = cancelCurrentFabricInteraction(instance);
        if (cancelledTarget === baseImage.current && baseImage.current) syncRegionEffectTransforms(instance, baseImage.current);
        if (cancelledTarget === cropOverlay.current && cropOverlay.current) syncCropOverlaySelection(cropOverlay.current);
        syncSelectedObject(instance.getActiveObject());
      },
      onViewportChange: (viewport) => applyViewportTransform(instance, viewport),
    });
    const syncSelection = (event?: { e?: Event }) => syncSelectedObject(sanitizeEditorSelection(instance, event?.e));
    const onPath = (event: { path: FabricObject }) => {
      if (interactionModeRef.current === "erase") event.path.set({ globalCompositeOperation: "destination-out", selectable: false, evented: false });
      pushSnapshot();
      syncLayerPanel();
    };
    instance.on("selection:created", syncSelection);
    instance.on("selection:updated", syncSelection);
    instance.on("selection:cleared", syncSelection);
    instance.on("path:created", onPath);
    const syncObjectTransform = (event: { target?: FabricObject }) => {
      if (event.target === baseImage.current && baseImage.current) {
        syncRegionEffectTransforms(instance, baseImage.current);
        instance.requestRenderAll();
      }
      updateMinibarPosition();
    };
    instance.on("object:moving", (event) => {
      if (event.target === cropOverlay.current) {
        syncCropOverlaySelection(event.target as Rect);
        return;
      }
      syncObjectTransform(event);
    });
    instance.on("object:rotating", syncObjectTransform);
    instance.on("object:scaling", (event) => {
      if (event.target === cropOverlay.current) {
        const activeRatio = cropRatioRef.current ?? (event.e.shiftKey ? 1 : undefined);
        syncCropOverlaySelection(event.target as Rect, false, activeRatio);
        return;
      }
      syncObjectTransform(event);
    });
    instance.on("object:skewing", syncObjectTransform);
    instance.on("object:modified", (event) => {
      if (event.target === cropOverlay.current) {
        const activeRatio = cropRatioRef.current ?? (event.e?.shiftKey ? 1 : undefined);
        syncCropOverlaySelection(event.target as Rect, true, activeRatio);
        instance.setActiveObject(event.target);
        syncSelectedObject();
        return;
      }
      syncObjectTransform(event);
      syncSelectedObject(event.target);
      pushSnapshot();
    });
    instance.on("object:added", (event) => {
      if (event.target !== cropOverlay.current && event.target !== effectOverlay.current) pushSnapshot();
      syncLayerPanel();
    });
    instance.on("object:removed", (event) => {
      if (event.target !== cropOverlay.current && event.target !== effectOverlay.current) pushSnapshot();
      syncLayerPanel();
    });
    instance.on("contextmenu", (event) => {
      setContextMenu(undefined);
      if (mobilePanelLayoutRef.current) return;
      const active = instance.getActiveObject();
      const eventTarget = event.target;
      const multiple = active instanceof ActiveSelection && (eventTarget === active || Boolean(eventTarget && active.getObjects().includes(eventTarget)));
      const target = multiple ? active : eventTarget;
      const role = target && (target as EditorFabricObject).worklazyRole;
      if (!target || target === baseImage.current || role === "base" || role === "region-effect" || role === "crop-overlay") return;
      if (!multiple && target !== active) {
        instance.setActiveObject(target, event.e as TPointerEvent);
        syncSelectedObject(target);
        instance.requestRenderAll();
      }
      const stage = stageElement.current;
      const pointer = event.e as Event & { clientX?: number; clientY?: number };
      if (!stage || pointer.clientX === undefined || pointer.clientY === undefined) return;
      const bounds = stage.getBoundingClientRect();
      setContextMenu({
        left: Math.max(8, Math.min(Math.max(8, stage.clientWidth - 200), pointer.clientX - bounds.left)),
        top: Math.max(8, Math.min(Math.max(8, stage.clientHeight - 190), pointer.clientY - bounds.top)),
        target,
        multiple,
        text: target instanceof IText,
      });
    });
    instance.on("mouse:down", () => setContextMenu(undefined));
    instance.on("mouse:down", (event) => {
      const mode = interactionModeRef.current;
      if (!isRegionMode(mode) || regionEffectBusyRef.current) return;
      if (isNonPrimaryMouseEvent(event.e)) return;
      if (mode === "crop" && cropOverlay.current && event.target === cropOverlay.current) return;
      const point = event.scenePoint;
      const x = Math.max(0, Math.min(instance.getWidth(), point.x));
      const y = Math.max(0, Math.min(instance.getHeight(), point.y));
      const effectMode = mode === "effect";
      if (effectMode) clearEffectSelection();
      else clearCropSelection();
      const originRef = effectMode ? effectOrigin : cropOrigin;
      const overlayRef = effectMode ? effectOverlay : cropOverlay;
      originRef.current = { x, y };
      cropDragRatioRef.current = effectMode ? undefined : cropRatioRef.current;
      const overlay = new Rect({ left: x, top: y, width: 1, height: 1, originX: "left", originY: "top", fill: effectMode ? "rgba(175,82,222,.14)" : "rgba(10,132,255,.14)", stroke: effectMode ? "#af52de" : "#0a84ff", strokeWidth: 2, strokeDashArray: [9, 6], strokeUniform: true, selectable: !effectMode, evented: !effectMode, excludeFromExport: true });
      if (!effectMode) {
        (overlay as EditorFabricObject).worklazyRole = "crop-overlay";
        configureCropOverlay(overlay, () => cropRatioRef.current);
      }
      overlayRef.current = overlay;
      instance.add(overlay);
      instance.requestRenderAll();
    });
    instance.on("mouse:move", (event) => {
      const mode = interactionModeRef.current;
      if (!isRegionMode(mode)) return;
      const effectMode = mode === "effect";
      const origin = (effectMode ? effectOrigin : cropOrigin).current;
      const overlay = (effectMode ? effectOverlay : cropOverlay).current;
      if (!origin || !overlay) return;
      const x = Math.max(0, Math.min(instance.getWidth(), event.scenePoint.x));
      const y = Math.max(0, Math.min(instance.getHeight(), event.scenePoint.y));
      const nativeEvent = event.e as TPointerEvent;
      const requestedRatio = effectMode ? undefined : cropRatioRef.current ?? (nativeEvent.shiftKey ? 1 : undefined);
      const activeRatio = requestedRatio && canFitCropRatio(instance.getWidth(), instance.getHeight(), requestedRatio) ? requestedRatio : undefined;
      cropDragRatioRef.current = activeRatio;
      const selection = createRegionDragSelection(origin, { x, y }, instance.getWidth(), instance.getHeight(), activeRatio, !effectMode && nativeEvent.altKey);
      overlay.set({ ...selection, scaleX: 1, scaleY: 1 });
      overlay.setCoords();
      if (effectMode) {
        effectSelectionRef.current = selection;
        setEffectSelection(selection);
      } else {
        cropSelectionRef.current = selection;
        setCropSelection(selection);
      }
      instance.requestRenderAll();
      window.requestAnimationFrame(updateRegionLabelPosition);
    });
    instance.on("mouse:up", (event) => {
      const mode = interactionModeRef.current;
      if (!isRegionMode(mode)) return;
      const effectMode = mode === "effect";
      const originRef = effectMode ? effectOrigin : cropOrigin;
      const overlay = (effectMode ? effectOverlay : cropOverlay).current;
      originRef.current = undefined;
      if (!overlay) return;
      if (!effectMode && event.target === overlay && event.transform) return;
      const activeRatio = effectMode ? undefined : cropDragRatioRef.current;
      const selection = effectMode
        ? getCropOverlaySelection(overlay)
        : constrainCropOverlay(overlay, instance, true, activeRatio);
      cropDragRatioRef.current = undefined;
      if (selection.width < 10 || selection.height < 10) {
        if (effectMode) clearEffectSelection();
        else clearCropSelection();
      } else if (effectMode) {
        effectSelectionRef.current = selection;
        setEffectSelection(selection);
      } else {
        cropSelectionRef.current = selection;
        setCropSelection(selection);
        instance.setActiveObject(overlay);
        syncSelectedObject();
        instance.requestRenderAll();
        window.requestAnimationFrame(updateRegionLabelPosition);
      }
    });
    pushSnapshot(true, true);
    emptyReadyHistoryLength.current ??= historyRef.current.length;
    window.requestAnimationFrame(syncCanvasDisplay);
    return () => {
      window.clearTimeout(snapshotTimerRef.current);
      if (sourceUrl.current) URL.revokeObjectURL(sourceUrl.current);
      regionEffectUrls.current.forEach((url) => URL.revokeObjectURL(url));
      regionEffectUrls.current.clear();
      sourceUrl.current = undefined;
      baseImage.current = undefined;
      disposeViewportGestures();
      instance.dispose();
      canvas.current = undefined;
    };
  }, [applyViewportTransform, clearCropSelection, clearEffectSelection, pushSnapshot, sanitizeEditorSelection, syncCanvasDisplay, syncCropOverlaySelection, syncLayerPanel, syncSelectedObject, updateMinibarPosition, updateRegionLabelPosition]);

  useEffect(() => {
    const instance = canvas.current;
    if (!instance) return;
    interactionModeRef.current = interactionMode;
    instance.isDrawingMode = interactionMode === "pencil" || interactionMode === "brush" || interactionMode === "erase";
    instance.selection = interactionMode === "select" && !mobilePanelLayout;
    instance.selectionKey = mobilePanelLayout ? null : "shiftKey";
    applyEditorInteractivity(instance, baseImage.current, interactionMode, baseLocked);
    if (interactionMode !== "select") {
      const brush = new PencilBrush(instance);
      brush.color = interactionMode === "erase" ? "rgba(0,0,0,1)" : drawColor;
      brush.width = interactionMode === "brush" ? Math.max(10, drawWidth * 2.2) : interactionMode === "erase" ? Math.max(12, drawWidth * 2.5) : drawWidth;
      instance.freeDrawingBrush = brush;
    }
    instance.discardActiveObject();
    syncSelectedObject();
    instance.requestRenderAll();
  }, [baseLocked, drawColor, drawWidth, interactionMode, mobilePanelLayout, syncSelectedObject]);

  useEffect(() => {
    if (interactionMode !== "crop") clearCropSelection();
    if (interactionMode !== "effect") clearEffectSelection();
  }, [clearCropSelection, clearEffectSelection, interactionMode]);

  const acquireImage = async (next?: File, context?: IntakeContext) => {
    if (!next || !canvas.current || context?.signal.aborted) return false;
    invalidatePrepared();
    const generation = ++intakeGeneration.current;
    editController.current?.abort();
    const controller = new AbortController();
    editController.current = controller;
    const abort = () => controller.abort();
    context?.signal.addEventListener("abort", abort, { once: true });
    const current = () => generation === intakeGeneration.current && !controller.signal.aborted && !context?.signal.aborted;
    pendingImageFile.current = next;
    setLoadingImage(true);
    const url = URL.createObjectURL(next);
    try {
      const image = await FabricImage.fromURL(url, { signal: controller.signal });
      if (!current() || !canvas.current) { image.dispose(); URL.revokeObjectURL(url); return false; }
      const instance = canvas.current;
      restoringRef.current = true;
      clearRegionSelection();
      instance.clear();
      // Opening a photo preserves its alpha; a canvas fill remains an explicit edit.
      instance.backgroundColor = "";
      setTransparentBackground(true); setSourceFrame(true);
      instance.setDimensions({ width: 900, height: 600 });
      resetViewport(instance);
      const scale = Math.min(1, 860 / image.width, 560 / image.height);
      updateOutputMultiplier(Math.max(1, 1 / scale));
      (image as EditorFabricObject).worklazyRole = "base";
      image.set({ left: 450, top: 300, originX: "center", originY: "center", scaleX: scale, scaleY: scale, selectable: false, evented: false });
      baseImage.current = image;
      instance.add(image);
      instance.discardActiveObject();
      if (sourceUrl.current) URL.revokeObjectURL(sourceUrl.current);
      sourceUrl.current = url;
      setFile(next);
      setEditorError("");
      setBaseLocked(true);
      setBrightness(0); setContrast(0); setHue(0);
      editorSettings.current = { ...editorSettings.current, brightness: 0, contrast: 0, hue: 0, baseLocked: true };
      setInteractionMode("select");
      interactionModeRef.current = "select";
      setActivePanel("select");
      const approved = acceptedPresetRef.current;
      if (approved) {
        setActivePanel(approved.panel);
        setInteractionMode(approved.interactionMode);
        interactionModeRef.current = approved.interactionMode;
        if (approved.purpose === "mosaic") setRegionEffect(approved.regionEffect);
      }
      syncDimensionControls(900, 600);
      setExportDimensions(normalizeEditorDimensions({ width: image.width, height: image.height }, EDITOR_EXPORT_MAX_DIMENSION));
      editorSettings.current = { ...editorSettings.current, transparentBackground: true, sourceFrame: true };
      applyEditorInteractivity(instance, image, "select", true);
      instance.requestRenderAll();
      syncSelectedObject();
      restoringRef.current = false;
      pushSnapshot(true, true);
      window.requestAnimationFrame(() => { if (current()) syncCanvasDisplay(); });
      if (context) { onDirty(true); protectImageInput(); }
      return true;
    } catch {
      URL.revokeObjectURL(url);
      if (current()) { restoringRef.current = false; setEditorError(t("image.common.failed")); }
      return false;
    } finally {
      context?.signal.removeEventListener("abort", abort);
      if (current() && editController.current === controller) { setLoadingImage(false); pendingImageFile.current = undefined; }
    }
  };

  const loadFile = (file?: File) => { const task = acquireImage(file); loadImageTask.current = task; return task; };
  loadImageHandler.current = loadFile;

  const newBlankCanvas = async (ask = true) => {
    const instance = canvas.current;
    if (!instance) return;
    const generation = intakeGeneration.current;
    if (ask && instance.getObjects().length && !await confirmEdit(t("image.editor.confirm"), sendT("actions.reset"))) return;
    if (instance !== canvas.current || generation !== intakeGeneration.current) return;
    restoringRef.current = true;
    clearRegionSelection();
    instance.clear();
    instance.setDimensions({ width: 900, height: 600 });
    resetViewport(instance);
    instance.backgroundColor = transparentBackground ? "" : background;
    baseImage.current = undefined;
    if (sourceUrl.current) URL.revokeObjectURL(sourceUrl.current);
    sourceUrl.current = undefined;
    setFile(undefined);
    useCanvasExportFrame();
    updateOutputMultiplier(1);
    setEditorError("");
    setBrightness(0); setContrast(0); setHue(0); setBaseLocked(true); setInteractionMode("select"); setActivePanel("select");
    syncDimensionControls(900, 600);
    interactionModeRef.current = "select";
    editorSettings.current = { ...editorSettings.current, brightness: 0, contrast: 0, hue: 0, baseLocked: true };
    instance.requestRenderAll();
    syncSelectedObject();
    restoringRef.current = false;
    pushSnapshot(true, true);
    window.requestAnimationFrame(syncCanvasDisplay);
  };

  handleRef.current = {
    apply: applyDirectPreset,
    cancel: () => { editController.current?.abort(); setLoadingImage(false); setRegionEffectBusy(false); regionEffectBusyRef.current = false; setStickerBusy(false); },
    receive: (file, context, preserveOutputFormat) => { if (preserveOutputFormat && ["image/png", "image/jpeg", "image/webp"].includes(file.type)) setFormat(file.type.slice(6) as ImageOutputFormat); const task = acquireImage(file, context); loadImageTask.current = task; return task; },
    invalidate: () => {
      ++intakeGeneration.current;
      ++resumeImageGeneration.current;
      pendingImageFile.current = undefined;
      editController.current?.abort();
      editController.current = undefined;
      if (!canvas.current) return;
      setLoadingImage(false);
      newBlankCanvas(false);
    },
  };

  useClipboardImages(async (images) => {
    if (!activeRef.current) return;
    const generation = intakeGeneration.current;
    if (canvas.current?.getObjects().length && !await confirmEdit(t("image.editor.confirm"), sendT("actions.reset"))) return;
    if (activeRef.current && generation === intakeGeneration.current) void loadFile(images.at(-1));
  }, active);

  const dropOnPreview = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setStageDragging(false);
    const dropped = filterRasterImages(Array.from(event.dataTransfer.files));
    if (dropped.length) void loadFile(dropped.at(-1));
  };

  const mutateActive = (action: (object: FabricObject) => void) => {
    const instance = canvas.current;
    const object = instance?.getActiveObject();
    if (!instance || !object || object instanceof ActiveSelection) return;
    action(object);
    object.setCoords();
    if (object === baseImage.current) {
      syncRegionEffectTransforms(instance, baseImage.current);
      enforceEditorLayerInvariant(instance, baseImage.current);
    }
    instance.requestRenderAll();
    syncSelectedObject(object);
    pushSnapshot();
  };

  const moveLayerObject = useCallback((object: FabricObject, destination: "front" | "back" | { additionalIndex: number }) => {
    const instance = canvas.current;
    if (!instance || !moveEditorLayer(instance, baseImage.current, object, destination)) return false;
    instance.requestRenderAll();
    syncSelectedObject(instance.getActiveObject());
    syncLayerPanel();
    pushSnapshot(true);
    return true;
  }, [pushSnapshot, syncLayerPanel, syncSelectedObject]);

  const removeLayerObjects = useCallback((requested: readonly FabricObject[]) => {
    const instance = canvas.current;
    if (!instance) return false;
    const removable = requested.filter((object) => isEditorAdditionalLayer(object, baseImage.current) && instance.getObjects().includes(object));
    if (!removable.length) return false;
    const previousSelection = instance.getActiveObjects();
    const selectionChanged = previousSelection.some((object) => removable.includes(object));
    if (selectionChanged) instance.discardActiveObject();
    instance.remove(...removable);
    enforceEditorLayerInvariant(instance, baseImage.current);
    if (selectionChanged) setEditorActiveObjects(instance, previousSelection.filter((object) => !removable.includes(object) && object.visible));
    instance.requestRenderAll();
    syncSelectedObject(instance.getActiveObject());
    syncLayerPanel();
    pushSnapshot(true);
    return true;
  }, [pushSnapshot, syncLayerPanel, syncSelectedObject]);

  const removeSelectedLayers = useCallback(() => {
    const instance = canvas.current;
    return instance ? removeLayerObjects(instance.getActiveObjects()) : false;
  }, [removeLayerObjects]);

  const selectLayer = useCallback((id: string) => {
    const instance = canvas.current;
    const object = layerObjectsRef.current.get(id);
    if (!instance || !object || !object.visible) return;
    instance.setActiveObject(object);
    syncSelectedObject(object);
    instance.requestRenderAll();
  }, [syncSelectedObject]);

  const changeLayerVisibility = useCallback((id: string) => {
    const instance = canvas.current;
    const object = layerObjectsRef.current.get(id);
    if (!instance || !object || isEditorOverlay(object) || isEditorRegionEffect(object)) return;
    const nextVisible = !object.visible;
    const previousSelection = instance.getActiveObjects();
    const affected = object === baseImage.current
      ? [object, ...instance.getObjects().filter(isEditorRegionEffect)]
      : [object];
    affected.forEach((candidate) => candidate.set("visible", nextVisible));
    if (!nextVisible && previousSelection.some((candidate) => affected.includes(candidate))) {
      instance.discardActiveObject();
      setEditorActiveObjects(instance, previousSelection.filter((candidate) => !affected.includes(candidate) && candidate.visible));
    }
    enforceEditorLayerInvariant(instance, baseImage.current);
    instance.requestRenderAll();
    syncSelectedObject(instance.getActiveObject());
    syncLayerPanel();
    pushSnapshot(true);
  }, [pushSnapshot, syncLayerPanel, syncSelectedObject]);

  const deleteLayer = useCallback((id: string) => {
    const object = layerObjectsRef.current.get(id);
    if (object) removeLayerObjects([object]);
  }, [removeLayerObjects]);

  const reorderLayer = useCallback((id: string, topIndex: number) => {
    const instance = canvas.current;
    const object = layerObjectsRef.current.get(id);
    if (!instance || !object) return;
    const additionalCount = instance.getObjects().filter((candidate) => isEditorAdditionalLayer(candidate, baseImage.current)).length;
    moveLayerObject(object, { additionalIndex: Math.max(0, additionalCount - 1 - topIndex) });
  }, [moveLayerObject]);

  const applyCropSelection = useCallback(() => {
    const instance = canvas.current;
    const selection = cropSelectionRef.current;
    const overlay = cropOverlay.current;
    if (!instance || !selection || selection.width < 10 || selection.height < 10) return;
    useCanvasExportFrame();
    restoringRef.current = true;
    if (overlay) instance.remove(overlay);
    cropOverlay.current = undefined;
    cropOrigin.current = undefined;
    cropSelectionRef.current = undefined;
    instance.getObjects().forEach((object) => {
      object.set({ left: (object.left || 0) - selection.left, top: (object.top || 0) - selection.top });
      object.setCoords();
    });
    const nextWidth = Math.max(1, Math.round(selection.width));
    const nextHeight = Math.max(1, Math.round(selection.height));
    instance.setDimensions({ width: nextWidth, height: nextHeight });
    syncDimensionControls(nextWidth, nextHeight);
    resetViewport(instance);
    instance.discardActiveObject();
    setCropSelection(undefined);
    setInteractionMode("select");
    interactionModeRef.current = "select";
    setActivePanel("select");
    applyEditorInteractivity(instance, baseImage.current, "select", baseLocked);
    instance.requestRenderAll();
    syncSelectedObject();
    restoringRef.current = false;
    pushSnapshot(true);
    window.requestAnimationFrame(syncCanvasDisplay);
  }, [baseLocked, pushSnapshot, resetViewport, syncCanvasDisplay, syncDimensionControls, syncSelectedObject, useCanvasExportFrame]);

  const applyRegionEffect = useCallback(async () => {
    const instance = canvas.current;
    const image = baseImage.current;
    const selection = effectSelection;
    const overlay = effectOverlay.current;
    if (!instance || !image || !file || !selection || selection.width < 10 || selection.height < 10 || regionEffectBusyRef.current) return;
    editController.current?.abort();
    const controller = new AbortController();
    editController.current = controller;
    regionEffectBusyRef.current = true;
    setRegionEffectBusy(true);
    setEditorError("");
    if (overlay) instance.remove(overlay);
    setRegionLabelPosition(undefined);
    let effectUrl: string | undefined;
    let effectImage: FabricImage | undefined;
    try {
      instance.discardActiveObject();
      instance.renderAll();
      // Region effects sample the immutable source photo. They do not compound prior effects or rasterize drawing/text layers.
      const sourceImage = await FabricImage.fromURL(image.getSrc(), { signal: controller.signal });
      if (controller.signal.aborted) { sourceImage.dispose(); return; }
      const sourceElement = sourceImage.getElement();
      const sourceWidth = (sourceElement as HTMLImageElement).naturalWidth || sourceElement.width;
      const sourceHeight = (sourceElement as HTMLImageElement).naturalHeight || sourceElement.height;
      if (!sourceWidth || !sourceHeight) throw new Error("Image dimensions are unavailable");
      const pixelRegion = mapSelectionToImagePixels(selection, image, sourceWidth, sourceHeight);
      const imageScale = image.getObjectScaling();
      const effectStrengthInPixels = resolveRegionEffectSourceStrength(regionEffectStrength, imageScale.x, imageScale.y, instance.getZoom());
      let effected: HTMLCanvasElement;
      try {
        effected = createRegionEffectCanvas(sourceElement, sourceWidth, sourceHeight, pixelRegion.bounds, regionEffect, effectStrengthInPixels);
      } finally {
        sourceImage.dispose();
      }
      try {
        const effectedContext = effected.getContext("2d");
        if (!effectedContext) throw new Error("Canvas 2D context unavailable");
        effectedContext.save();
        effectedContext.globalCompositeOperation = "destination-in";
        effectedContext.beginPath();
        pixelRegion.polygon.forEach((point, index) => {
          const x = point.x - pixelRegion.bounds.left;
          const y = point.y - pixelRegion.bounds.top;
          if (index === 0) effectedContext.moveTo(x, y);
          else effectedContext.lineTo(x, y);
        });
        effectedContext.closePath();
        effectedContext.fill();
        effectedContext.restore();
        const blob = await canvasToBlob(effected, "image/png");
        if (controller.signal.aborted) return;
        effectUrl = URL.createObjectURL(blob);
      } finally {
        effected.width = 1;
        effected.height = 1;
      }
      if (!effectUrl) throw new Error("The browser could not create the effect image.");
      regionEffectUrls.current.add(effectUrl);
      effectImage = await FabricImage.fromURL(effectUrl, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const effectObject = effectImage as EditorFabricObject;
      effectObject.worklazyRole = "region-effect";
      effectObject.worklazyAnchorX = pixelRegion.bounds.left + pixelRegion.bounds.width / 2 - image.cropX - image.width / 2;
      effectObject.worklazyAnchorY = pixelRegion.bounds.top + pixelRegion.bounds.height / 2 - image.cropY - image.height / 2;
      effectImage.set({ imageSmoothing: regionEffect === "blur", selectable: false, evented: false, visible: image.visible });
      effectImage.filters = [...image.filters];
      if (effectImage.filters.length) effectImage.applyFilters();
      syncRegionEffectTransform(effectImage, image);
      restoringRef.current = true;
      const baseIndex = instance.getObjects().indexOf(image);
      const lastEffectIndex = instance.getObjects().reduce((lastIndex, object, index) => (object as EditorFabricObject).worklazyRole === "region-effect" ? index : lastIndex, baseIndex);
      instance.insertAt(lastEffectIndex + 1, effectImage);
      enforceEditorLayerInvariant(instance, image);
      clearEffectSelection();
      instance.discardActiveObject();
      setInteractionMode("select");
      interactionModeRef.current = "select";
      applyEditorInteractivity(instance, image, "select", baseLocked);
      instance.requestRenderAll();
      syncSelectedObject();
      restoringRef.current = false;
      pushSnapshot(true);
    } catch {
      if (effectImage && instance.getObjects().includes(effectImage)) instance.remove(effectImage);
      if (effectUrl) {
        regionEffectUrls.current.delete(effectUrl);
        URL.revokeObjectURL(effectUrl);
      }
      if (controller.signal.aborted) return;
      if (overlay && !instance.getObjects().includes(overlay)) instance.add(overlay);
      effectOverlay.current = overlay;
      setEditorError(t("image.editor.effectError"));
      instance.requestRenderAll();
      window.requestAnimationFrame(updateRegionLabelPosition);
    } finally {
      restoringRef.current = false;
      if (editController.current === controller) { regionEffectBusyRef.current = false; setRegionEffectBusy(false); }
    }
  }, [baseLocked, clearEffectSelection, effectSelection, file, pushSnapshot, regionEffect, regionEffectStrength, syncSelectedObject, t, updateRegionLabelPosition]);

  useEffect(() => {
    const handleEditorShortcut = (event: KeyboardEvent) => {
      if (!activeRef.current) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (interactionModeRef.current === "crop" && event.key === "Escape") {
        event.preventDefault();
        clearCropSelection();
        return;
      }
      if (interactionModeRef.current === "effect" && event.key === "Escape") {
        event.preventDefault();
        clearEffectSelection();
        return;
      }
      if (interactionModeRef.current === "crop" && event.key === "Enter" && cropOverlay.current) {
        event.preventDefault();
        applyCropSelection();
        return;
      }
      if (interactionModeRef.current === "effect" && event.key === "Enter" && effectOverlay.current) {
        event.preventDefault();
        void applyRegionEffect();
        return;
      }
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      if (removeSelectedLayers()) event.preventDefault();
    };
    document.addEventListener("keydown", handleEditorShortcut);
    return () => document.removeEventListener("keydown", handleEditorShortcut);
  }, [applyCropSelection, applyRegionEffect, clearCropSelection, clearEffectSelection, removeSelectedLayers]);

  const changeCropRatio = (ratio: CropRatio) => {
    const instance = canvas.current;
    if (!instance) return;
    if (ratio && !canFitCropRatio(instance.getWidth(), instance.getHeight(), ratio)) return;
    cropRatioRef.current = ratio;
    setCropRatio(ratio);
    const overlay = cropOverlay.current;
    if (!overlay) return;
    configureCropOverlay(overlay, () => cropRatioRef.current);
    if (ratio) {
      const current = getCropOverlaySelection(overlay);
      const dimensions = fitCropRatioDimensions(instance.getWidth(), instance.getHeight(), ratio, Math.min(current.width, current.height * ratio));
      if (!dimensions) return;
      const centerX = current.left + current.width / 2;
      const centerY = current.top + current.height / 2;
      overlay.set({
        left: Math.max(0, Math.min(instance.getWidth() - dimensions.width, centerX - dimensions.width / 2)),
        top: Math.max(0, Math.min(instance.getHeight() - dimensions.height, centerY - dimensions.height / 2)),
        width: dimensions.width,
        height: dimensions.height,
        scaleX: 1,
        scaleY: 1,
      });
    }
    syncCropOverlaySelection(overlay, true, ratio);
    instance.setActiveObject(overlay);
    instance.requestRenderAll();
  };

  const addObject = (object: FabricObject) => {
    const instance = canvas.current;
    if (!instance) return;
    setInteractionMode("select");
    interactionModeRef.current = "select";
    instance.isDrawingMode = false;
    instance.add(object);
    enforceEditorLayerInvariant(instance, baseImage.current);
    instance.setActiveObject(object);
    syncSelectedObject(object);
    instance.requestRenderAll();
    pushSnapshot();
  };

  const addText = (value = text) => {
    if (!value.trim()) return;
    addObject(new IText(value, { left: 90, top: 90, fontFamily: "sans-serif", fontSize: 48, fontWeight: "700", fill: drawColor, stroke: "rgba(255,255,255,.55)", strokeWidth: 1 }));
  };

  const addShape = (kind: EditorShapeKind) => {
    addObject(createEditorShape(kind, drawColor, drawWidth));
  };

  const addSticker = async (sticker: ImageStudioSticker) => {
    if (stickerBusy) return;
    editController.current?.abort();
    const controller = new AbortController();
    editController.current = controller;
    setStickerBusy(true);
    setEditorError("");
    try {
      const image = await FabricImage.fromURL(getImageStudioStickerUrl(sticker), { signal: controller.signal });
      if (controller.signal.aborted) { image.dispose(); return; }
      const scale = 150 / Math.max(1, image.width, image.height);
      (image as EditorFabricObject).worklazyRole = "sticker";
      image.set({ left: 120, top: 120, scaleX: scale, scaleY: scale });
      addObject(image);
    } catch {
      if (!controller.signal.aborted) setEditorError(t("image.editor.stickerError"));
    } finally {
      if (editController.current === controller) setStickerBusy(false);
    }
  };

  const setSelectedObjectStyle = (property: "color" | "stroke" | "width", value: string | number) => {
    mutateActive((object) => {
      if (["base", "sticker"].includes((object as EditorFabricObject).worklazyRole || "")) return;
      if (getEditorShapeKind(object)) {
        applyEditorShapeStyle(object, property, value);
        return;
      }
      if (property === "color") object.set(object instanceof Line || object.type === "path" ? "stroke" : "fill", value);
      if (property === "stroke" && (object instanceof Rect || object instanceof Circle)) object.set("stroke", value);
      if (property === "width") object.set("strokeWidth", value);
    });
  };

  const duplicateSelectedLayers = useCallback(async () => {
    const instance = canvas.current;
    if (!instance) return;
    const originals = instance.getActiveObjects()
      .filter((object) => isEditorAdditionalLayer(object, baseImage.current))
      .sort((left, right) => instance.getObjects().indexOf(left) - instance.getObjects().indexOf(right));
    if (!originals.length) return;
    if (instance.getActiveObject() instanceof ActiveSelection) instance.discardActiveObject();
    editController.current?.abort();
    const controller = new AbortController();
    editController.current = controller;
    restoringRef.current = true;
    const clones: FabricObject[] = [];
    try {
      for (const original of originals) {
        const clone = await (original.constructor as typeof FabricObject).fromObject(original.toObject(), { signal: controller.signal }) as FabricObject;
        if (controller.signal.aborted) { clone.dispose(); throw new DOMException("Cancelled", "AbortError"); }
        util.applyTransformToObject(clone, util.multiplyTransformMatrices([1, 0, 0, 1, 24, 24], original.calcTransformMatrix()));
        clone.setCoords();
        instance.add(clone);
        clones.push(clone);
      }
      enforceEditorLayerInvariant(instance, baseImage.current);
    } catch {
      if (clones.length) instance.remove(...clones);
      if (!controller.signal.aborted) setEditorError(t("image.editor.duplicateError"));
      return;
    } finally {
      restoringRef.current = false;
    }
    pushSnapshot(true);
    setEditorActiveObjects(instance, clones);
    instance.requestRenderAll();
    syncSelectedObject(instance.getActiveObject());
    syncLayerPanel();
  }, [pushSnapshot, syncLayerPanel, syncSelectedObject, t]);

  const alignSelectedLayers = useCallback((alignment: EditorAlignment) => {
    const instance = canvas.current;
    if (!instance) return;
    const selected = instance.getActiveObjects().filter((object) => isEditorAdditionalLayer(object, baseImage.current));
    if (selected.length < 2) return;
    instance.discardActiveObject();
    if (!alignEditorObjects(selected, alignment)) return;
    enforceEditorLayerInvariant(instance, baseImage.current);
    pushSnapshot(true);
    setEditorActiveObjects(instance, selected);
    instance.requestRenderAll();
    syncSelectedObject(instance.getActiveObject());
    syncLayerPanel();
  }, [pushSnapshot, syncLayerPanel, syncSelectedObject]);

  const updateFilter = (kind: "brightness" | "contrast" | "hue", value: number) => {
    if (kind === "brightness") setBrightness(value);
    if (kind === "contrast") setContrast(value);
    if (kind === "hue") setHue(value);
    editorSettings.current = { ...editorSettings.current, [kind]: value };
    const image = baseImage.current;
    if (!image) return;
    const settings = editorSettings.current;
    image.filters = [
      new filters.Brightness({ brightness: settings.brightness / 100 }),
      new filters.Contrast({ contrast: settings.contrast / 100 }),
      new filters.HueRotation({ rotation: settings.hue / 360 }),
    ];
    image.applyFilters();
    canvas.current?.getObjects().forEach((object) => {
      if (!(object instanceof FabricImage) || (object as EditorFabricObject).worklazyRole !== "region-effect") return;
      object.filters = [...image.filters];
      object.applyFilters();
    });
    canvas.current?.requestRenderAll();
    pushSnapshot();
  };

  const updateBackground = (nextBackground = background, nextTransparent = transparentBackground) => {
    setBackground(nextBackground);
    setTransparentBackground(nextTransparent);
    editorSettings.current = { ...editorSettings.current, background: nextBackground, transparentBackground: nextTransparent };
    if (canvas.current) {
      canvas.current.backgroundColor = nextTransparent ? "" : nextBackground;
      canvas.current.requestRenderAll();
      pushSnapshot();
    }
  };

  const updateBaseLock = (locked: boolean) => {
    setBaseLocked(locked);
    editorSettings.current = { ...editorSettings.current, baseLocked: locked };
    if (canvas.current) {
      applyEditorInteractivity(canvas.current, baseImage.current, interactionModeRef.current, locked);
      canvas.current.requestRenderAll();
      pushSnapshot();
    }
  };

  const clearAddedLayers = () => {
    const instance = canvas.current;
    if (!instance) return;
    removeLayerObjects(instance.getObjects());
  };

  const changeResampleDimension = (axis: keyof EditorDimensions, value: number) => {
    setResampleDimensions((current) => resampleRatioLocked
      ? resizeLockedDimensions(value, axis, canvasDimensions, EDITOR_WORK_MAX_DIMENSION)
      : { ...current, [axis]: clampEditorDimension(value, EDITOR_WORK_MAX_DIMENSION) });
  };

  const changeResampleRatioLock = (locked: boolean) => {
    setResampleRatioLocked(locked);
    if (locked) setResampleDimensions((current) => resizeLockedDimensions(current.width, "width", canvasDimensions, EDITOR_WORK_MAX_DIMENSION));
  };

  const changeCanvasResizeDimension = (axis: keyof EditorDimensions, value: number) => {
    setCanvasResizeDimensions((current) => ({ ...current, [axis]: clampEditorDimension(value, EDITOR_WORK_MAX_DIMENSION) }));
  };

  const changeExportDimension = (axis: keyof EditorDimensions, value: number) => {
    const bounds = sourceFrame && baseImage.current ? baseImage.current.getBoundingRect() : canvasDimensions;
    setExportDimensions((current) => exportRatioLocked
      ? resizeLockedDimensions(value, axis, bounds, EDITOR_EXPORT_MAX_DIMENSION)
      : { ...current, [axis]: clampEditorDimension(value, EDITOR_EXPORT_MAX_DIMENSION) });
  };

  const changeExportRatioLock = (locked: boolean) => {
    setExportRatioLocked(locked);
    const bounds = sourceFrame && baseImage.current ? baseImage.current.getBoundingRect() : canvasDimensions;
    if (locked) setExportDimensions((current) => resizeLockedDimensions(current.width, "width", bounds, EDITOR_EXPORT_MAX_DIMENSION));
  };

  const applyImageResample = () => {
    const instance = canvas.current;
    if (!instance) return;
    const target = normalizeEditorDimensions(resampleDimensions, EDITOR_WORK_MAX_DIMENSION);
    const previous = { width: instance.getWidth(), height: instance.getHeight() };
    const frameChanged = useCanvasExportFrame();
    if (target.width === previous.width && target.height === previous.height) { if (frameChanged) pushSnapshot(true); return; }
    restoringRef.current = true;
    setEditorError("");
    try {
      clearRegionSelection();
      instance.discardActiveObject();
      const scaleTransform: TMat2D = [target.width / previous.width, 0, 0, target.height / previous.height, 0, 0];
      instance.getObjects().forEach((object) => {
        const role = (object as EditorFabricObject).worklazyRole;
        if (role === "region-effect" || role === "crop-overlay") return;
        util.applyTransformToObject(object, util.multiplyTransformMatrices(scaleTransform, object.calcTransformMatrix()));
        object.setCoords();
      });
      if (baseImage.current) {
        syncRegionEffectTransforms(instance, baseImage.current);
        enforceEditorLayerInvariant(instance, baseImage.current);
      }
      instance.setDimensions(target);
      resetViewport(instance);
      syncDimensionControls(target.width, target.height);
      applyEditorInteractivity(instance, baseImage.current, interactionModeRef.current, baseLocked);
      syncSelectedObject();
      instance.requestRenderAll();
    } catch {
      setEditorError(t("image.editor.resizeError"));
      return;
    } finally {
      restoringRef.current = false;
    }
    pushSnapshot(true);
    window.requestAnimationFrame(syncCanvasDisplay);
  };

  const applyCanvasResize = () => {
    const instance = canvas.current;
    if (!instance) return;
    const target = normalizeEditorDimensions(canvasResizeDimensions, EDITOR_WORK_MAX_DIMENSION);
    const previous = { width: instance.getWidth(), height: instance.getHeight() };
    const frameChanged = useCanvasExportFrame();
    if (target.width === previous.width && target.height === previous.height) { if (frameChanged) pushSnapshot(true); return; }
    restoringRef.current = true;
    setEditorError("");
    try {
      clearRegionSelection();
      instance.discardActiveObject();
      const translateTransform: TMat2D = [1, 0, 0, 1, (target.width - previous.width) / 2, (target.height - previous.height) / 2];
      instance.getObjects().forEach((object) => {
        util.applyTransformToObject(object, util.multiplyTransformMatrices(translateTransform, object.calcTransformMatrix()));
        object.setCoords();
      });
      if (baseImage.current) {
        syncRegionEffectTransforms(instance, baseImage.current);
        enforceEditorLayerInvariant(instance, baseImage.current);
      }
      instance.setDimensions(target);
      resetViewport(instance);
      syncDimensionControls(target.width, target.height);
      applyEditorInteractivity(instance, baseImage.current, interactionModeRef.current, baseLocked);
      syncSelectedObject();
      instance.requestRenderAll();
    } catch {
      setEditorError(t("image.editor.resizeError"));
      return;
    } finally {
      restoringRef.current = false;
    }
    pushSnapshot(true);
    window.requestAnimationFrame(syncCanvasDisplay);
  };

  const restore = async (index: number) => {
    invalidatePrepared();
    const instance = canvas.current;
    const serialized = historyRef.current[index];
    if (!instance || !serialized) return;
    const snapshot = JSON.parse(serialized) as EditorHistorySnapshot;
    window.clearTimeout(snapshotTimerRef.current);
    editController.current?.abort();
    const controller = new AbortController();
    editController.current = controller;
    restoringRef.current = true;
    try {
      const dimensionsChanged = instance.getWidth() !== snapshot.width || instance.getHeight() !== snapshot.height;
      const preservedViewport = [...instance.viewportTransform] as TMat2D;
      await instance.loadFromJSON(snapshot.canvas, undefined, { signal: controller.signal });
      if (controller.signal.aborted) return;
      instance.setDimensions({ width: snapshot.width, height: snapshot.height });
      baseImage.current = instance.getObjects().find((object): object is FabricImage => object instanceof FabricImage && (object as EditorFabricObject).worklazyRole === "base")
        ?? instance.getObjects().find((object): object is FabricImage => object instanceof FabricImage && !(object as EditorFabricObject).worklazyRole);
      setBrightness(snapshot.brightness); setContrast(snapshot.contrast); setHue(snapshot.hue);
      setBackground(snapshot.background); setTransparentBackground(snapshot.transparentBackground); setBaseLocked(snapshot.baseLocked);
      setSourceFrame(snapshot.sourceFrame ?? false);
      updateOutputMultiplier(snapshot.outputMultiplier ?? 1);
      syncDimensionControls(snapshot.width, snapshot.height);
      editorSettings.current = {
        brightness: snapshot.brightness,
        contrast: snapshot.contrast,
        hue: snapshot.hue,
        background: snapshot.background,
        transparentBackground: snapshot.transparentBackground,
        baseLocked: snapshot.baseLocked,
        sourceFrame: snapshot.sourceFrame ?? false,
      };
      instance.backgroundColor = snapshot.transparentBackground ? "" : snapshot.background;
      if (baseImage.current) {
        syncRegionEffectTransforms(instance, baseImage.current);
        enforceEditorLayerInvariant(instance, baseImage.current);
      }
      applyEditorInteractivity(instance, baseImage.current, interactionModeRef.current, snapshot.baseLocked);
      instance.discardActiveObject();
      if (dimensionsChanged) resetViewport(instance);
      else applyViewportTransform(instance, preservedViewport);
      instance.requestRenderAll();
      historyIndexRef.current = index;
      setHistoryState({ index, length: historyRef.current.length });
      syncSelectedObject();
      window.requestAnimationFrame(syncCanvasDisplay);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      window.clearTimeout(snapshotTimerRef.current);
      restoringRef.current = false;
    }
  };

  const changePanel = (panel: EditorPanelName) => {
    setContextMenu(undefined);
    setActivePanel(panel);
    const nextMode: EditorInteractionMode = panel === "draw" ? drawTool : panel === "crop" || panel === "effect" ? panel : "select";
    interactionModeRef.current = nextMode;
    setInteractionMode(nextMode);
  };

  const toggleEditorPanel = () => {
    if (mobilePanelLayout) return;
    setPanelCollapsed((current) => !current);
  };

  const changeDrawTool = (tool: EditorDrawTool) => {
    setDrawTool(tool);
    interactionModeRef.current = tool;
    setInteractionMode(tool);
  };

  const changeRegionEffect = (effect: RegionEffect) => {
    setRegionEffect(effect);
    if (effect === "blur") setRegionEffectStrength((current) => Math.max(10, current));
  };

  const originalExportBounds = sourceFrame && baseImage.current ? baseImage.current.getBoundingRect() : { left: 0, top: 0, ...canvasDimensions };
  const originalDensity = sourceFrame && baseImage.current ? 1 / Math.max(Number.EPSILON, Math.abs(baseImage.current.scaleX)) : outputMultiplier;
  const originalExportPlan = getOriginalQualityExportPlan(originalExportBounds, originalDensity, EDITOR_EXPORT_MAX_DIMENSION);
  const exportResultDimensions = exportMode === "original" ? originalExportPlan.dimensions : normalizeEditorDimensions(exportDimensions, EDITOR_EXPORT_MAX_DIMENSION);

  const exportImage = (destination: "download" | "batch" | "privacy" | "pdf" = "download") => {
    const instance = canvas.current;
    if (!instance) return;
    if (destination === "batch") {
      // Every activation, including an ignored one, extends the same burst.
      clearTimeout(batchAddTimer.current);
      batchAddTimer.current = setTimeout(() => {
        batchAddLock.current = false;
        setAddingToBatch(false);
      }, 600);
      if (batchAddLock.current) return;
      batchAddLock.current = true;
      setAddingToBatch(true);
    }
    const overlays = [cropOverlay.current, effectOverlay.current].filter((overlay): overlay is Rect => Boolean(overlay));
    const activeOverlay = overlays.find((overlay) => instance.getActiveObject() === overlay);
    const viewport = [...instance.viewportTransform] as TMat2D;
    if (baseImage.current) enforceEditorLayerInvariant(instance, baseImage.current);
    overlays.forEach((overlay) => { if (instance.getObjects().includes(overlay)) instance.remove(overlay); });
    setEditorError("");
    try {
      instance.setViewportTransform([...IDENTITY_VIEWPORT]);
      instance.renderAll();
      const source = instance.toCanvasElement(originalExportPlan.multiplier, {
        left: originalExportBounds.left, top: originalExportBounds.top,
        width: (originalExportPlan.dimensions.width + 1e-7) / originalExportPlan.multiplier,
        height: (originalExportPlan.dimensions.height + 1e-7) / originalExportPlan.multiplier,
      });
      const rendered = exportMode === "custom"
        ? renderEditorExportSize(source, exportResultDimensions, exportRatioLocked, format === "jpeg")
        : source;
      const dataUrl = encodeEditorExportCanvas(rendered, format);
      if (rendered !== source) {
        rendered.width = 1;
        rendered.height = 1;
      }
      source.width = 1;
      source.height = 1;
      const actualFormat = dataUrl.startsWith("data:image/png") ? "png" : dataUrl.startsWith("data:image/webp") ? "webp" : "jpeg";
      const fileName = `${file ? stripExtension(file.name) : "worklazy-image"}-${t("image.editor.suffix")}.${actualFormat === "jpeg" ? "jpg" : actualFormat}`;
      if (destination !== "download") {
        const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), char => char.charCodeAt(0));
        const output = new File([bytes], fileName, { type: `image/${actualFormat}` });
        if (destination === "batch") onEditedResult(output);
        else {
          const input: HandoffInput = { receiverId: destination === "pdf" ? "image-to-pdf" : "image-privacy", entryPath: destination === "pdf" ? "/tools/pdf-converter/image-to-pdf" : "/tools/image-privacy", files: [output], origin: "generated", source: "image-studio" };
          prepareAndSend(input);
        }
      } else {
        const anchor = document.createElement("a");
        anchor.href = dataUrl;
        anchor.download = fileName;
        anchor.click();
      }
    } catch (cause) {
      setEditorError(t(cause instanceof Error && cause.message === 'export-format-unsupported' ? 'image.library.unsupportedFormat' : "image.editor.exportError"));
    } finally {
      instance.setViewportTransform(viewport);
      overlays.forEach((overlay) => {
        const remainsCurrent = cropOverlay.current === overlay || effectOverlay.current === overlay;
        if (remainsCurrent && !instance.getObjects().includes(overlay)) instance.add(overlay);
      });
      if (activeOverlay && cropOverlay.current === activeOverlay && interactionModeRef.current === "crop") instance.setActiveObject(activeOverlay);
      instance.requestRenderAll();
      window.requestAnimationFrame(updateFloatingOverlays);
    }
  };

  const floatingRegionSelection = interactionMode === "crop" ? cropSelection : interactionMode === "effect" ? effectSelection : undefined;

  return (
    <UtilitySectionCard title={t("image.editor.title")} description={t("image.editor.description")}>
      {editConfirmation}
      <FileDropZone disabled={loadingImage || regionEffectBusy || stickerBusy} files={file ? [file] : []} onFiles={(files) => void loadFile(filterRasterImages(files).at(-1))} accept={RASTER_IMAGE_ACCEPT} hint={t("image.editor.hint")} accent="sky" />
      {editorError && <div className="mt-3"><h3 tabIndex={-1} data-testid="image-editor-error" className="mb-1 text-sm font-medium">{t("image.library.operationErrorTitle")}</h3><UtilityNotice kind="error" role="alert">{editorError}</UtilityNotice></div>}
      <ClipboardHint mode="replace" />
      <div className="editor-source-actions mt-2 flex items-center justify-between gap-2.5"><Button type="button" className="rounded-xl" variant="secondary" onClick={() => newBlankCanvas()}><ImageIcon size={16} /> {t("image.editor.blank")}</Button>{file && <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-muted-foreground">{t("image.editor.editing", { name: file.name })}</span>}</div>
      <ImageEditorToolbar
        activePanel={activePanel}
        hasFile={Boolean(file)}
        effectBusy={regionEffectBusy}
        canDelete={selectionState.kind !== "none" && !selectionState.isBase}
        historyIndex={historyState.index}
        historyLength={historyState.length}
        panelCollapsed={effectivePanelCollapsed}
        panelToggleDisabled={mobilePanelLayout}
        onPanelChange={changePanel}
        onUndo={() => void restore(historyState.index - 1)}
        onRedo={() => void restore(historyState.index + 1)}
        onDelete={() => { removeSelectedLayers(); }}
        onPanelToggle={toggleEditorPanel}
      />
      <div className={cn("image-editor-layout mt-3.5 grid grid-cols-[minmax(0,1fr)_270px] items-start gap-3.5 max-[820px]:grid-cols-1", effectivePanelCollapsed && "is-panel-collapsed grid-cols-1 min-[821px]:[&_.image-editor-panel]:hidden")} data-testid="image-editor-workspace" data-panel-collapsed={effectivePanelCollapsed}>
        <div className="image-editor-canvas-column">
          <ImageEditorViewportControls
            zoom={viewZoom}
            minZoom={EDITOR_MIN_ZOOM}
            maxZoom={EDITOR_MAX_ZOOM}
            onFit={() => resetViewport()}
            onZoomIn={() => changeViewZoom("in")}
            onZoomOut={() => changeViewZoom("out")}
          />
          <div
            ref={stageElement}
            className={cn("fabric-stage image-preview-drop relative min-w-0 overflow-auto rounded-2xl border border-border bg-[repeating-conic-gradient(#ececf0_0_25%,#f8f8fa_0_50%)] bg-[length:16px_16px] p-3 outline-none focus-visible:border-sky-700 focus-visible:ring-3 focus-visible:ring-sky-700/30 dark:bg-[repeating-conic-gradient(#242426_0_25%,#303033_0_50%)] max-[820px]:overflow-hidden max-[820px]:p-2", stageDragging && "is-file-dragging border-sky-600 shadow-[inset_0_0_0_2px_rgba(21,155,215,.18)]", interactionMode === "crop" ? "is-crop-mode" : interactionMode === "effect" ? "is-effect-mode" : "")}
            role="region"
            aria-label={t("image.editor.canvasArea")}
            aria-describedby="image-editor-canvas-keyboard-help"
            tabIndex={0}
            data-testid="image-editor-canvas-stage"
            onKeyDown={handleStageKeyDown}
            onDragEnter={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setStageDragging(true); } }}
            onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setStageDragging(true); } }}
            onDragLeave={(event) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setStageDragging(false); }}
            onDrop={dropOnPreview}
          >
            <canvas ref={canvasElement} />
            <ImageEditorMinibar
              position={minibarPosition}
              selection={selectionState}
              onColorChange={(color) => setSelectedObjectStyle("color", color)}
              onWidthChange={(width) => setSelectedObjectStyle("width", width)}
              onBringToFront={() => { const object = canvas.current?.getActiveObject(); if (object) moveLayerObject(object, "front"); }}
              onSendToBack={() => { const object = canvas.current?.getActiveObject(); if (object) moveLayerObject(object, "back"); }}
              onDuplicate={() => void duplicateSelectedLayers()}
              onDelete={() => { removeSelectedLayers(); }}
              onAlign={alignSelectedLayers}
            />
            {contextMenu && <ImageEditorContextMenu
              left={contextMenu.left}
              top={contextMenu.top}
              multiple={contextMenu.multiple}
              text={contextMenu.text}
              onDuplicate={() => { setContextMenu(undefined); void duplicateSelectedLayers(); }}
              onDelete={() => { const target = contextMenu.target; const multiple = contextMenu.multiple; setContextMenu(undefined); if (multiple) removeSelectedLayers(); else removeLayerObjects([target]); }}
              onBringToFront={() => { const target = contextMenu.target; setContextMenu(undefined); moveLayerObject(target, "front"); }}
              onSendToBack={() => { const target = contextMenu.target; setContextMenu(undefined); moveLayerObject(target, "back"); }}
              onEditText={() => {
                const target = contextMenu.target;
                setContextMenu(undefined);
                if (!(target instanceof IText) || !canvas.current) return;
                canvas.current.setActiveObject(target);
                target.enterEditing();
                target.selectAll();
                canvas.current.requestRenderAll();
                syncSelectedObject(target);
              }}
              onAlign={(alignment) => { setContextMenu(undefined); alignSelectedLayers(alignment); }}
            />}
            {floatingRegionSelection && regionLabelPosition && <span
              className={`image-region-size-label${interactionMode === "effect" ? " is-effect" : ""}`}
              style={{ left: regionLabelPosition.left, top: regionLabelPosition.top }}
              data-testid="image-editor-region-size-label"
              data-region-mode={interactionMode}
              data-selection-left={floatingRegionSelection.left}
              data-selection-top={floatingRegionSelection.top}
              data-selection-width={floatingRegionSelection.width}
              data-selection-height={floatingRegionSelection.height}
            >{t("image.editor.regionSize", { width: Math.round(floatingRegionSelection.width), height: Math.round(floatingRegionSelection.height) })}</span>}
            {stageDragging && <span className="image-preview-drop-hint absolute inset-2 z-20 grid place-items-center rounded-xl border-2 border-dashed border-sky-600/50 bg-sky-50/95 p-4 text-sm font-extrabold text-sky-700 backdrop-blur-sm dark:bg-sky-950/95 dark:text-sky-300">{t("image.editor.drop")}</span>}
          </div>
          <p id="image-editor-canvas-keyboard-help" className="mt-2 text-xs leading-relaxed text-muted-foreground">{t("image.editor.canvasKeyboardHelp")} <ToolGuideLink /></p>
        </div>
        <ImageEditorPanel
          activePanel={activePanel}
          drawTool={drawTool}
          drawColor={drawColor}
          drawWidth={drawWidth}
          selection={selectionState}
          text={text}
          hasFile={Boolean(file)}
          regionEffect={regionEffect}
          regionEffectStrength={regionEffectStrength}
          regionEffectBusy={regionEffectBusy}
          regionSelection={activePanel === "crop" ? cropSelection : activePanel === "effect" ? effectSelection : undefined}
          brightness={brightness}
          contrast={contrast}
          hue={hue}
          baseLocked={baseLocked}
          background={background}
          transparentBackground={transparentBackground}
          layers={layers}
          onDrawToolChange={changeDrawTool}
          onDrawColorChange={setDrawColor}
          onDrawWidthChange={setDrawWidth}
          onSelectionColorChange={(color) => setSelectedObjectStyle("color", color)}
          onSelectionStrokeColorChange={(color) => setSelectedObjectStyle("stroke", color)}
          onSelectionWidthChange={(width) => setSelectedObjectStyle("width", width)}
          onRotate={() => mutateActive((object) => object.rotate((object.angle || 0) + 90))}
          onFlipHorizontal={() => mutateActive((object) => object.set("flipX", !object.flipX))}
          onFlipVertical={() => mutateActive((object) => object.set("flipY", !object.flipY))}
          cropRatio={cropRatio}
          unavailableCropRatios={CROP_PRESET_RATIOS.filter((ratio) => !canFitCropRatio(canvas.current?.getWidth() || 900, canvas.current?.getHeight() || 600, ratio))}
          canvasDimensions={canvasDimensions}
          resampleDimensions={resampleDimensions}
          canvasResizeDimensions={canvasResizeDimensions}
          resampleRatioLocked={resampleRatioLocked}
          onCropRatio={changeCropRatio}
          onCropCancel={clearCropSelection}
          onCropApply={applyCropSelection}
          onResampleDimensionChange={changeResampleDimension}
          onResampleRatioLockChange={changeResampleRatioLock}
          onResampleApply={applyImageResample}
          onCanvasResizeDimensionChange={changeCanvasResizeDimension}
          onCanvasResizeApply={applyCanvasResize}
          onRegionEffectChange={changeRegionEffect}
          onRegionEffectStrengthChange={setRegionEffectStrength}
          onRegionEffectCancel={clearEffectSelection}
          onRegionEffectApply={() => void applyRegionEffect()}
          onFilterChange={updateFilter}
          onBaseLockChange={updateBaseLock}
          onTextChange={setText}
          onAddText={addText}
          onAddShape={addShape}
          stickerBusy={stickerBusy}
          onAddSticker={(sticker) => void addSticker(sticker)}
          onBackgroundChange={(color) => updateBackground(color, transparentBackground)}
          onTransparentBackgroundChange={(transparent) => updateBackground(background, transparent)}
          onClearLayers={clearAddedLayers}
          onLayerSelect={selectLayer}
          onLayerVisibilityChange={changeLayerVisibility}
          onLayerDelete={deleteLayer}
          onLayerReorder={reorderLayer}
        />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" className={cn("min-h-11 rounded-xl", addingToBatch && "opacity-60")} data-testid="image-editor-add-to-batch" aria-disabled={addingToBatch} disabled={loadingImage || regionEffectBusy || stickerBusy} onClick={() => exportImage("batch")}>{t("image.handoff.add", { count: batchCount })}</Button>
        <span role="status" data-testid="image-batch-notice" className="text-sm text-muted-foreground">{batchNotice ? t(`image.handoff.${batchNotice}`, { max: 50 }) : ""}</span>
      </div>
      <div className="mt-3 flex flex-wrap gap-2" data-testid="image-editor-send-actions" data-prepared-send={!!preparedSend}>
        <Button type="button" className="h-auto min-h-11 whitespace-normal" data-testid="image-send-to-privacy" disabled={loadingImage || regionEffectBusy || stickerBusy} onClick={() => exportImage("privacy")}>{sendT("sendTo.privacy")}</Button>
        <Button type="button" className="h-auto min-h-11 whitespace-normal" data-testid="image-send-to-pdf" disabled={loadingImage || regionEffectBusy || stickerBusy} onClick={() => exportImage("pdf")}>{sendT("sendTo.imagePdf")}</Button>
        {sendReason && preparedSend && <div role="alert" className="w-full"><p>{sendT("sendTo.failed")}</p><Button type="button" variant="outline" onClick={downloadPrepared}>{sendT("sendTo.download")}</Button><Button type="button" variant="outline" onClick={retryPrepared}>{sendT("sendTo.retry")}</Button></div>}
      </div>
      <div className="export-row image-editor-export-row mt-3.5 grid grid-cols-[minmax(260px,1fr)_minmax(230px,310px)] items-end gap-3 max-[620px]:grid-cols-1">
        <div className="image-editor-export-settings grid min-w-0 gap-3">
          <div className="image-format-control"><SegmentedControl value={format} options={[{ value: "png", label: "PNG" }, { value: "jpeg", label: "JPG" }, { value: "webp", label: "WebP" }]} onChange={setFormat} label={t("image.editor.format")} /><small className="mt-2 block text-[13px] leading-relaxed text-muted-foreground">{t("image.editor.formatHelp")}</small></div>
          <Card className="image-export-size-control gap-0 rounded-2xl border border-border bg-muted p-3 py-3 shadow-none ring-0">
            <SegmentedControl
              value={exportMode}
              options={[{ value: "original", label: t("image.editor.exportOriginalQuality") }, { value: "custom", label: t("image.editor.exportCustomSize") }]}
              onChange={setExportMode}
              label={t("image.editor.exportSize")}
            />
            {exportMode === "custom" && <>
              <ExportDimensionFields
                dimensions={exportDimensions}
                max={EDITOR_EXPORT_MAX_DIMENSION}
                testId="image-editor-export-size"
                onChange={changeExportDimension}
                widthLabel={t("image.editor.dimensionWidth")}
                heightLabel={t("image.editor.dimensionHeight")}
              />
              <div className="image-export-ratio-toggle mt-2 overflow-hidden rounded-xl border border-border bg-card [&_[data-ui-component=toggle-row]]:min-h-[46px] [&_[data-ui-component=toggle-row]]:px-2.5 [&_[data-ui-component=toggle-row]]:py-2 [&_small]:text-xs [&_strong]:text-xs"><ToggleRow label={t("image.editor.keepRatio")} description={t("image.editor.exportRatioHelp")} checked={exportRatioLocked} onChange={changeExportRatioLock} /></div>
            </>}
            <p
              className={cn("m-0 mt-2 text-xs font-bold leading-relaxed text-muted-foreground", originalExportPlan.reduced && exportMode === "original" && "is-limited text-orange-700 dark:text-orange-300")}
              data-testid="image-editor-export-result"
              data-width={exportResultDimensions.width}
              data-height={exportResultDimensions.height}
              data-limited={originalExportPlan.reduced && exportMode === "original"}
            >{t("image.editor.exportResult", { width: exportResultDimensions.width, height: exportResultDimensions.height })}{originalExportPlan.reduced && exportMode === "original" ? ` ${t("image.editor.exportLimited", { max: EDITOR_EXPORT_MAX_DIMENSION })}` : ""}</p>
          </Card>
        </div>
        <div className="w-full" data-testid="image-editor-export-action"><PrimaryButton accent="sky" onClick={() => exportImage()}><Download size={18} /> {t("image.editor.download")}</PrimaryButton></div>
      </div>
    </UtilitySectionCard>
  );
}

export function ExportDimensionFields({ dimensions, max, testId, onChange, widthLabel, heightLabel }: { dimensions: EditorDimensions; max: number; testId: string; onChange: (axis: keyof EditorDimensions, value: number) => void; widthLabel: string; heightLabel: string }) {
  return <div className="image-dimension-fields mt-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-1.5" data-testid={testId} data-width={dimensions.width} data-height={dimensions.height}>
    <label className="grid min-w-0 gap-1 text-[11px] font-bold text-muted-foreground"><span>{widthLabel}</span><UtilityInput className="h-9 px-2 text-[13px] tabular-nums" type="number" min={1} max={max} step={1} value={dimensions.width} aria-label={`${widthLabel} (${max})`} data-testid={`${testId}-width`} onChange={(event) => onChange("width", Number(event.target.value))} /></label>
    <span className="pb-2 text-[13px] font-extrabold text-muted-foreground" aria-hidden="true">×</span>
    <label className="grid min-w-0 gap-1 text-[11px] font-bold text-muted-foreground"><span>{heightLabel}</span><UtilityInput className="h-9 px-2 text-[13px] tabular-nums" type="number" min={1} max={max} step={1} value={dimensions.height} aria-label={`${heightLabel} (${max})`} data-testid={`${testId}-height`} onChange={(event) => onChange("height", Number(event.target.value))} /></label>
  </div>;
}

export function readStoredEditorPanelCollapsed() {
  try {
    return sessionStorage.getItem(EDITOR_PANEL_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function useEditorMobilePanelLayout() {
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 820px)");
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return mobile;
}

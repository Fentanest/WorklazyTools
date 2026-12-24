import { ActiveSelection, Canvas, Circle, Control, FabricImage, FabricObject, IText, Line, Rect, controlsUtils, util, type TPointerEvent, type Transform } from "fabric";
import { EMPTY_EDITOR_SELECTION, type EditorInteractionMode, type EditorLayerKind, type EditorSelectionState, type EditorShapeKind, type RegionEffect } from "./imageEditorTypes.ts";
import { getEditorShapeGeometry, getEditorShapeKind, getEditorShapeStyleCapabilities } from "./imageEditorShapes.ts";
import { anchorRegionEffect, mapCanvasSelectionToImagePixels, type ImagePixelRegion } from "./regionEffectTransform.ts";

export type EditorObjectRole = "base" | "region-effect" | "sticker" | "crop-overlay";

export interface RegionSelection {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface RegionLabelPosition {
  left: number;
  top: number;
}

export type CropRatio = number | undefined;

export const CROP_PRESET_RATIOS = [1, 4 / 3, 3 / 4, 16 / 9, 9 / 16] as const;
export const CROP_MIN_SIZE = 10;

export type EditorFabricObject = FabricObject & { worklazyRole?: EditorObjectRole; worklazyAnchorX?: number; worklazyAnchorY?: number; worklazyShapeKind?: EditorShapeKind };

for (const property of ["worklazyRole", "worklazyAnchorX", "worklazyAnchorY", "worklazyShapeKind", "imageSmoothing"]) {
  if (!FabricObject.customProperties.includes(property)) FabricObject.customProperties.push(property);
}

export function applyEditorInteractivity(instance: Canvas, image: FabricImage | undefined, mode: EditorInteractionMode, baseLocked: boolean) {
  instance.forEachObject((object) => {
    const eraserPath = object.globalCompositeOperation === "destination-out";
    const role = (object as EditorFabricObject).worklazyRole;
    const fixedEffect = role === "region-effect";
    const cropBox = role === "crop-overlay";
    const interactive = cropBox ? mode === "crop" : mode === "select" && !eraserPath && !fixedEffect && (object !== image || !baseLocked);
    object.set({ selectable: interactive, evented: interactive });
  });
}

export function isRegionMode(mode: EditorInteractionMode) {
  return mode === "crop" || mode === "effect";
}

export function isNonPrimaryMouseEvent(event: TPointerEvent) {
  const pointerType = "pointerType" in event ? event.pointerType : undefined;
  const mouseLike = pointerType ? pointerType === "mouse" : typeof MouseEvent !== "undefined" && event instanceof MouseEvent;
  return mouseLike && "button" in event && event.button !== 0;
}

export function canFitCropRatio(width: number, height: number, ratio: number) {
  return Boolean(fitCropRatioDimensions(width, height, ratio, CROP_MIN_SIZE));
}

export function fitCropRatioDimensions(maxWidth: number, maxHeight: number, ratio: number, preferredWidth: number) {
  const widthLimit = Math.max(0, Math.floor(maxWidth + 1e-9));
  const heightLimit = Math.max(0, Math.floor(maxHeight + 1e-9));
  if (!Number.isFinite(ratio) || ratio <= 0 || widthLimit < CROP_MIN_SIZE || heightLimit < CROP_MIN_SIZE) return undefined;
  const minimumHeight = Math.max(CROP_MIN_SIZE, Math.ceil(CROP_MIN_SIZE / ratio - 1e-9));
  let maximumHeight = Math.min(heightLimit, Math.floor((widthLimit + 0.499999) / ratio));
  while (maximumHeight >= minimumHeight && Math.round(maximumHeight * ratio) > widthLimit) maximumHeight -= 1;
  if (maximumHeight < minimumHeight) return undefined;
  const preferredHeight = Math.round(preferredWidth / ratio);
  const height = Math.max(minimumHeight, Math.min(maximumHeight, preferredHeight));
  const width = Math.round(height * ratio);
  if (width < CROP_MIN_SIZE || width > widthLimit || Math.abs(width - height * ratio) > 1) return undefined;
  return { width, height };
}

export function createRegionDragSelection(
  origin: { x: number; y: number },
  point: { x: number; y: number },
  canvasWidth: number,
  canvasHeight: number,
  ratio: CropRatio,
  centered: boolean,
): RegionSelection {
  const deltaX = point.x - origin.x;
  const deltaY = point.y - origin.y;
  const centeredWidthLimit = Math.max(0, 2 * Math.min(origin.x, canvasWidth - origin.x));
  const centeredHeightLimit = Math.max(0, 2 * Math.min(origin.y, canvasHeight - origin.y));
  const widthLimit = centered ? centeredWidthLimit : canvasWidth;
  const heightLimit = centered ? centeredHeightLimit : canvasHeight;
  const rawWidth = Math.min(widthLimit, Math.abs(deltaX) * (centered ? 2 : 1));
  const rawHeight = Math.min(heightLimit, Math.abs(deltaY) * (centered ? 2 : 1));
  const dimensions = ratio ? fitCropRatioDimensions(widthLimit, heightLimit, ratio, Math.min(rawWidth, rawHeight * ratio)) : undefined;
  const width = dimensions?.width ?? rawWidth;
  const height = dimensions?.height ?? rawHeight;
  const left = centered ? origin.x - width / 2 : deltaX >= 0 ? origin.x : origin.x - width;
  const top = centered ? origin.y - height / 2 : deltaY >= 0 ? origin.y : origin.y - height;
  return {
    left: Math.max(0, Math.min(canvasWidth - width, left)),
    top: Math.max(0, Math.min(canvasHeight - height, top)),
    width,
    height,
  };
}

export function getCropOverlaySelection(overlay: Rect): RegionSelection {
  const topLeft = overlay.getPointByOrigin("left", "top");
  return {
    left: topLeft.x,
    top: topLeft.y,
    width: Math.abs(overlay.width * overlay.scaleX),
    height: Math.abs(overlay.height * overlay.scaleY),
  };
}

export function constrainCropOverlay(overlay: Rect, instance: Canvas, normalize: boolean, ratio: CropRatio): RegionSelection {
  const current = getCropOverlaySelection(overlay);
  const ratioDimensions = ratio
    ? fitCropRatioDimensions(instance.getWidth(), instance.getHeight(), ratio, Math.min(current.width, current.height * ratio))
    : undefined;
  const width = ratioDimensions?.width
    ?? Math.min(instance.getWidth(), Math.max(CROP_MIN_SIZE, normalize ? Math.round(current.width) : current.width));
  const height = ratioDimensions?.height
    ?? Math.min(instance.getHeight(), Math.max(CROP_MIN_SIZE, normalize ? Math.round(current.height) : current.height));
  const left = Math.max(0, Math.min(instance.getWidth() - width, current.left));
  const top = Math.max(0, Math.min(instance.getHeight() - height, current.top));
  if (normalize) overlay.set({ left, top, width, height, scaleX: 1, scaleY: 1, flipX: false, flipY: false, skewX: 0, skewY: 0, angle: 0 });
  else overlay.set({ left, top, scaleX: width / Math.max(1e-9, overlay.width), scaleY: height / Math.max(1e-9, overlay.height), flipX: false, flipY: false });
  overlay.setCoords();
  return { left, top, width, height };
}

export function configureCropOverlay(overlay: Rect, getRatio: () => CropRatio) {
  const cornerControl = (x: -0.5 | 0.5, y: -0.5 | 0.5, cursorStyle: string) => new Control({
    x,
    y,
    cursorStyle,
    actionName: "scale",
    actionHandler: createCropScaleHandler("both", getRatio),
  });
  const controls = {
    tl: cornerControl(-0.5, -0.5, "nwse-resize"),
    tr: cornerControl(0.5, -0.5, "nesw-resize"),
    bl: cornerControl(-0.5, 0.5, "nesw-resize"),
    br: cornerControl(0.5, 0.5, "nwse-resize"),
    ...(getRatio() === undefined ? {
      ml: new Control({ x: -0.5, y: 0, cursorStyle: "ew-resize", actionName: "scaleX", actionHandler: createCropScaleHandler("x", getRatio) }),
      mr: new Control({ x: 0.5, y: 0, cursorStyle: "ew-resize", actionName: "scaleX", actionHandler: createCropScaleHandler("x", getRatio) }),
      mt: new Control({ x: 0, y: -0.5, cursorStyle: "ns-resize", actionName: "scaleY", actionHandler: createCropScaleHandler("y", getRatio) }),
      mb: new Control({ x: 0, y: 0.5, cursorStyle: "ns-resize", actionName: "scaleY", actionHandler: createCropScaleHandler("y", getRatio) }),
    } : {}),
  };
  overlay.controls = controls;
  overlay.set({
    selectable: true,
    evented: true,
    hasBorders: true,
    hasControls: true,
    lockRotation: true,
    lockSkewingX: true,
    lockSkewingY: true,
    lockScalingFlip: true,
    centeredScaling: false,
    transparentCorners: false,
    cornerColor: "#ffffff",
    cornerStrokeColor: "#0a84ff",
    borderColor: "#0a84ff",
    cornerStyle: "circle",
    cornerSize: 13,
    touchCornerSize: 30,
  });
  overlay.setCoords();
}

export function createCropScaleHandler(axis: "x" | "y" | "both", getRatio: () => CropRatio) {
  return controlsUtils.wrapWithFireEvent("scaling", controlsUtils.wrapWithFixedAnchor((event: TPointerEvent, transform: Transform, x: number, y: number) => {
    const target = transform.target as Rect;
    const instance = target.canvas;
    if (!instance) return false;
    const anchor = target.getPositionByOrigin(transform.originX, transform.originY);
    const horizontalDirection = transform.corner.includes("l") ? -1 : 1;
    const verticalDirection = transform.corner.includes("t") ? -1 : 1;
    const changesWidth = axis !== "y";
    const changesHeight = axis !== "x";
    const centeredX = transform.originX === "center";
    const centeredY = transform.originY === "center";
    const horizontalDistance = horizontalDirection * (x - anchor.x);
    const verticalDistance = verticalDirection * (y - anchor.y);
    if ((changesWidth && horizontalDistance <= 0) || (changesHeight && verticalDistance <= 0)) return false;
    const current = getCropOverlaySelection(target);
    const rawWidth = changesWidth ? horizontalDistance * (centeredX ? 2 : 1) : current.width;
    const rawHeight = changesHeight ? verticalDistance * (centeredY ? 2 : 1) : current.height;
    const requestedRatio = getRatio() ?? (event.shiftKey ? 1 : undefined);
    const ratio = requestedRatio && canFitCropRatio(instance.getWidth(), instance.getHeight(), requestedRatio) ? requestedRatio : undefined;
    const preferredWidth = axis === "x" ? rawWidth : axis === "y" ? rawHeight * (ratio || 1) : Math.min(rawWidth, rawHeight * (ratio || 1));
    const dimensions = ratio ? fitCropRatioDimensions(instance.getWidth(), instance.getHeight(), ratio, preferredWidth) : undefined;
    const width = dimensions?.width ?? Math.max(CROP_MIN_SIZE, Math.min(instance.getWidth(), rawWidth));
    const height = dimensions?.height ?? Math.max(CROP_MIN_SIZE, Math.min(instance.getHeight(), rawHeight));
    const previousScaleX = target.scaleX;
    const previousScaleY = target.scaleY;
    target.set({ scaleX: width / Math.max(1e-9, target.width), scaleY: height / Math.max(1e-9, target.height), flipX: false, flipY: false });
    return previousScaleX !== target.scaleX || previousScaleY !== target.scaleY;
  }));
}

export function mapSelectionToImagePixels(selection: RegionSelection, image: FabricImage, sourceWidth: number, sourceHeight: number): ImagePixelRegion {
  return mapCanvasSelectionToImagePixels({
    selection,
    imageTransform: image.calcTransformMatrix(),
    cropX: image.cropX,
    cropY: image.cropY,
    imageWidth: image.width,
    imageHeight: image.height,
    sourceWidth,
    sourceHeight,
  });
}

export function syncRegionEffectTransform(effect: FabricImage, image: FabricImage) {
  const anchoredEffect = effect as EditorFabricObject;
  const anchorX = anchoredEffect.worklazyAnchorX;
  const anchorY = anchoredEffect.worklazyAnchorY;
  if (!Number.isFinite(anchorX) || !Number.isFinite(anchorY)) return;
  const transform = anchorRegionEffect(image.calcTransformMatrix(), anchorX!, anchorY!);
  util.applyTransformToObject(effect, transform);
  effect.setCoords();
}

export function syncRegionEffectTransforms(instance: Canvas, image: FabricImage) {
  instance.getObjects().forEach((object) => {
    if (object instanceof FabricImage && (object as EditorFabricObject).worklazyRole === "region-effect") syncRegionEffectTransform(object, image);
  });
}

export function createRegionEffectCanvas(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  selection: RegionSelection,
  effect: RegionEffect,
  strength: number,
) {
  const left = Math.max(0, Math.min(sourceWidth - 1, Math.floor(selection.left)));
  const top = Math.max(0, Math.min(sourceHeight - 1, Math.floor(selection.top)));
  const width = Math.max(1, Math.min(sourceWidth, Math.ceil(selection.left + selection.width)) - left);
  const height = Math.max(1, Math.min(sourceHeight, Math.ceil(selection.top + selection.height)) - top);
  const output = document.createElement("canvas");
  output.width = width;
  output.height = height;
  const context = output.getContext("2d");
  if (!context) throw new Error("Canvas 2D context unavailable");

  if (effect === "mosaic") {
    const sample = document.createElement("canvas");
    const blockSize = Math.max(2, strength);
    sample.width = Math.max(1, Math.ceil(width / blockSize));
    sample.height = Math.max(1, Math.ceil(height / blockSize));
    const sampleContext = sample.getContext("2d");
    if (!sampleContext) throw new Error("Canvas 2D context unavailable");
    sampleContext.imageSmoothingEnabled = true;
    sampleContext.drawImage(source, left, top, width, height, 0, 0, sample.width, sample.height);
    context.imageSmoothingEnabled = false;
    context.drawImage(sample, 0, 0, sample.width, sample.height, 0, 0, width, height);
    sample.width = 1;
    sample.height = 1;
    return output;
  }

  const radius = Math.max(2, strength * 0.55);
  const padding = Math.ceil(radius * 3);
  const padded = document.createElement("canvas");
  padded.width = width + padding * 2;
  padded.height = height + padding * 2;
  const paddedContext = padded.getContext("2d");
  if (!paddedContext) throw new Error("Canvas 2D context unavailable");
  drawEdgeClampedRegion(paddedContext, source, sourceWidth, sourceHeight, left - padding, top - padding, padded.width, padded.height);

  const blurred = document.createElement("canvas");
  blurred.width = padded.width;
  blurred.height = padded.height;
  const blurredContext = blurred.getContext("2d");
  if (!blurredContext) throw new Error("Canvas 2D context unavailable");
  if (typeof CanvasRenderingContext2D !== "undefined" && "filter" in CanvasRenderingContext2D.prototype) {
    blurredContext.filter = `blur(${radius}px)`;
    blurredContext.drawImage(padded, 0, 0);
    blurredContext.filter = "none";
  } else {
    drawApproximateBlur(blurredContext, padded, radius);
  }
  context.drawImage(blurred, padding, padding, width, height, 0, 0, width, height);
  padded.width = 1;
  padded.height = 1;
  blurred.width = 1;
  blurred.height = 1;
  return output;
}

export function drawEdgeClampedRegion(context: CanvasRenderingContext2D, source: CanvasImageSource, sourceWidth: number, sourceHeight: number, sourceLeft: number, sourceTop: number, width: number, height: number) {
  const sourceRight = sourceLeft + width;
  const sourceBottom = sourceTop + height;
  const actualLeft = Math.max(0, sourceLeft);
  const actualTop = Math.max(0, sourceTop);
  const actualRight = Math.min(sourceWidth, sourceRight);
  const actualBottom = Math.min(sourceHeight, sourceBottom);
  const actualWidth = Math.max(1, actualRight - actualLeft);
  const actualHeight = Math.max(1, actualBottom - actualTop);
  const destinationLeft = actualLeft - sourceLeft;
  const destinationTop = actualTop - sourceTop;
  context.drawImage(source, actualLeft, actualTop, actualWidth, actualHeight, destinationLeft, destinationTop, actualWidth, actualHeight);

  if (destinationLeft > 0) context.drawImage(source, actualLeft, actualTop, 1, actualHeight, 0, destinationTop, destinationLeft, actualHeight);
  const destinationRight = destinationLeft + actualWidth;
  if (destinationRight < width) context.drawImage(source, actualRight - 1, actualTop, 1, actualHeight, destinationRight, destinationTop, width - destinationRight, actualHeight);
  if (destinationTop > 0) context.drawImage(source, actualLeft, actualTop, actualWidth, 1, destinationLeft, 0, actualWidth, destinationTop);
  const destinationBottom = destinationTop + actualHeight;
  if (destinationBottom < height) context.drawImage(source, actualLeft, actualBottom - 1, actualWidth, 1, destinationLeft, destinationBottom, actualWidth, height - destinationBottom);
  if (destinationLeft > 0 && destinationTop > 0) context.drawImage(source, actualLeft, actualTop, 1, 1, 0, 0, destinationLeft, destinationTop);
  if (destinationRight < width && destinationTop > 0) context.drawImage(source, actualRight - 1, actualTop, 1, 1, destinationRight, 0, width - destinationRight, destinationTop);
  if (destinationLeft > 0 && destinationBottom < height) context.drawImage(source, actualLeft, actualBottom - 1, 1, 1, 0, destinationBottom, destinationLeft, height - destinationBottom);
  if (destinationRight < width && destinationBottom < height) context.drawImage(source, actualRight - 1, actualBottom - 1, 1, 1, destinationRight, destinationBottom, width - destinationRight, height - destinationBottom);
}

export function drawApproximateBlur(context: CanvasRenderingContext2D, source: HTMLCanvasElement, radius: number) {
  const passes = radius >= 14 ? 3 : 2;
  const reduction = Math.max(2, Math.min(12, Math.round(1 + (radius / Math.sqrt(passes)) * 0.45)));
  let passSource: HTMLCanvasElement = source;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  for (let pass = 0; pass < passes; pass += 1) {
    const reduced = document.createElement("canvas");
    reduced.width = Math.max(1, Math.ceil(source.width / reduction));
    reduced.height = Math.max(1, Math.ceil(source.height / reduction));
    const reducedContext = reduced.getContext("2d");
    if (!reducedContext) throw new Error("Canvas 2D context unavailable");
    reducedContext.imageSmoothingEnabled = true;
    reducedContext.imageSmoothingQuality = "high";
    reducedContext.drawImage(passSource, 0, 0, reduced.width, reduced.height);
    context.clearRect(0, 0, source.width, source.height);
    context.drawImage(reduced, 0, 0, reduced.width, reduced.height, 0, 0, source.width, source.height);
    reduced.width = 1;
    reduced.height = 1;
    passSource = context.canvas;
  }
}

export function getEditorSelectionState(object: FabricObject): EditorSelectionState {
  if (object instanceof ActiveSelection) {
    return {
      ...EMPTY_EDITOR_SELECTION,
      kind: "multiple",
      count: object.size(),
    };
  }
  const isBase = (object as EditorFabricObject).worklazyRole === "base";
  const isSticker = (object as EditorFabricObject).worklazyRole === "sticker";
  const shapeKind = getEditorShapeKind(object);
  const shapeCapabilities = shapeKind ? getEditorShapeStyleCapabilities(shapeKind) : undefined;
  const isDrawing = object.type === "path" && !shapeKind;
  const isLine = shapeKind === "line" || object instanceof Line;
  const isShape = Boolean(shapeKind && shapeKind !== "line") || object instanceof Rect || object instanceof Circle;
  const isText = object instanceof IText;
  const colorSource = isLine || isDrawing ? object.stroke : object.fill;
  return {
    kind: isBase ? "base" : isSticker ? "sticker" : isText ? "text" : isLine ? "line" : isShape ? "shape" : isDrawing ? "drawing" : "shape",
    color: fabricColorToHex(colorSource, "#1d1d1f"),
    strokeColor: fabricColorToHex(object.stroke, "#ffffff"),
    width: Math.max(0, Math.round(object.strokeWidth || 0)),
    colorEnabled: !isBase && !isSticker && (isDrawing || isLine || isShape || isText),
    strokeColorEnabled: !isBase && !isSticker && (shapeCapabilities ? shapeCapabilities.stroke : isShape),
    widthEnabled: !isBase && !isSticker && (shapeCapabilities ? shapeCapabilities.strokeWidth : isDrawing || isLine || isShape || isText),
    isBase,
    shapeKind,
    geometry: shapeKind ? getEditorShapeGeometry(object) : undefined,
    opacity: object.opacity,
  };
}

export function getEditorLayerKind(object: FabricObject): EditorLayerKind {
  const kind = getEditorSelectionState(object).kind;
  return kind === "none" || kind === "multiple" ? "shape" : kind;
}

export function setEditorActiveObjects(instance: Canvas, objects: readonly FabricObject[], event?: TPointerEvent) {
  const selectable = objects.filter((object) => object.visible);
  if (selectable.length === 1) instance.setActiveObject(selectable[0], event);
  else if (selectable.length > 1) instance.setActiveObject(new ActiveSelection([...selectable], { canvas: instance }), event);
}

export function fabricColorToHex(value: FabricObject["fill"] | FabricObject["stroke"], fallback: string) {
  if (typeof value !== "string") return fallback;
  if (/^#[\da-f]{6}$/i.test(value)) return value.toLowerCase();
  if (/^#[\da-f]{3}$/i.test(value)) return `#${value.slice(1).split("").map((part) => part + part).join("")}`.toLowerCase();
  const rgb = value.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!rgb) return fallback;
  return `#${rgb.slice(1, 4).map((part) => Math.max(0, Math.min(255, Number(part))).toString(16).padStart(2, "0")).join("")}`;
}

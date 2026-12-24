import { Canvas, FabricObject, Point, util, type TMat2D } from "fabric";
import { useCallback, useEffect } from "react";

export const EDITOR_MIN_ZOOM = 0.25;
export const EDITOR_MAX_ZOOM = 4;
export const EDITOR_ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
export const IDENTITY_VIEWPORT: TMat2D = [1, 0, 0, 1, 0, 0];

interface InternalGestureCanvas {
  _currentTransform: { target: FabricObject; original: Partial<FabricObject> } | null;
  _groupSelector: unknown;
  _isCurrentlyDrawing: boolean;
}

export function cancelCurrentFabricInteraction(instance: Canvas) {
  const internal = instance as unknown as InternalGestureCanvas;
  const transform = internal._currentTransform;
  if (transform) {
    transform.target.set(transform.original);
    transform.target.isMoving = false;
    transform.target.setCoords();
  }
  internal._currentTransform = null;
  internal._groupSelector = null;
  if (internal._isCurrentlyDrawing) {
    internal._isCurrentlyDrawing = false;
    instance.clearContext(instance.contextTop);
  }
  instance.requestRenderAll();
  return transform?.target;
}

export function installEditorViewportGestures({
  instance,
  stage,
  onGestureStart,
  onViewportChange,
}: {
  instance: Canvas;
  stage: HTMLDivElement | null;
  onGestureStart: () => void;
  onViewportChange: (viewport: TMat2D) => void;
}) {
  const upperCanvas = instance.upperCanvasEl;
  let pointerOverCanvas = false;
  let spacePressed = false;
  let mousePan: { clientX: number; clientY: number; viewport: TMat2D } | undefined;
  let touchGesture: { ids: [number, number]; distance: number; sceneCenter: Point; viewport: TMat2D } | undefined;

  const toViewportPoint = (clientX: number, clientY: number) => {
    const bounds = upperCanvas.getBoundingClientRect();
    return new Point(
      (clientX - bounds.left) * instance.getWidth() / Math.max(1, bounds.width),
      (clientY - bounds.top) * instance.getHeight() / Math.max(1, bounds.height),
    );
  };

  const notifyViewport = (viewport: TMat2D) => onViewportChange(viewport);

  const handleWheel = (event: WheelEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    const point = toViewportPoint(event.clientX, event.clientY);
    const currentViewport = [...instance.viewportTransform] as TMat2D;
    const nextZoom = Math.max(EDITOR_MIN_ZOOM, Math.min(EDITOR_MAX_ZOOM, instance.getZoom() * Math.exp(-event.deltaY * 0.0015)));
    const scenePoint = point.transform(util.invertTransform(currentViewport));
    notifyViewport([
      nextZoom,
      0,
      0,
      nextZoom,
      point.x - scenePoint.x * nextZoom,
      point.y - scenePoint.y * nextZoom,
    ]);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    if (!upperCanvas.getClientRects().length || event.code !== "Space" || target?.closest("input, textarea, select, [contenteditable='true']") || !pointerOverCanvas) return;
    event.preventDefault();
    spacePressed = true;
    stage?.classList.add("is-pan-ready");
  };

  const clearSpaceState = () => {
    spacePressed = false;
    if (!mousePan) stage?.classList.remove("is-pan-ready");
  };

  const handleKeyUp = (event: KeyboardEvent) => {
    if (event.code === "Space") clearSpaceState();
  };

  const handleMouseDown = (event: MouseEvent) => {
    if (!spacePressed || event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    mousePan = { clientX: event.clientX, clientY: event.clientY, viewport: [...instance.viewportTransform] as TMat2D };
    stage?.classList.add("is-panning");
  };

  const handleMouseMove = (event: MouseEvent) => {
    if (!mousePan) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const bounds = upperCanvas.getBoundingClientRect();
    const scaleX = instance.getWidth() / Math.max(1, bounds.width);
    const scaleY = instance.getHeight() / Math.max(1, bounds.height);
    const viewport = [...mousePan.viewport] as TMat2D;
    viewport[4] += (event.clientX - mousePan.clientX) * scaleX;
    viewport[5] += (event.clientY - mousePan.clientY) * scaleY;
    notifyViewport(viewport);
  };

  const handleMouseUp = (event: MouseEvent) => {
    if (!mousePan) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    mousePan = undefined;
    stage?.classList.remove("is-panning");
    if (!spacePressed) stage?.classList.remove("is-pan-ready");
  };

  const touchPoints = (touches: TouchList, ids?: [number, number]) => {
    const all = Array.from(touches);
    const selected = ids
      ? ids.map((id) => all.find((touch) => touch.identifier === id)).filter((touch): touch is Touch => Boolean(touch))
      : all.slice(0, 2);
    return selected.length === 2 ? selected : undefined;
  };

  const beginTouchGesture = (event: TouchEvent) => {
    const points = touchPoints(event.touches);
    if (!points) return;
    onGestureStart();
    const first = toViewportPoint(points[0].clientX, points[0].clientY);
    const second = toViewportPoint(points[1].clientX, points[1].clientY);
    const center = first.midPointFrom(second);
    const viewport = [...instance.viewportTransform] as TMat2D;
    touchGesture = {
      ids: [points[0].identifier, points[1].identifier],
      distance: Math.max(1, first.distanceFrom(second)),
      sceneCenter: center.transform(util.invertTransform(viewport)),
      viewport,
    };
    stage?.classList.add("is-viewport-gesture");
  };

  const handleTouchStart = (event: TouchEvent) => {
    if (event.touches.length < 2 && !touchGesture) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!touchGesture) beginTouchGesture(event);
  };

  const handleTouchMove = (event: TouchEvent) => {
    if (!touchGesture) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const points = touchPoints(event.touches, touchGesture.ids);
    if (!points) return;
    const first = toViewportPoint(points[0].clientX, points[0].clientY);
    const second = toViewportPoint(points[1].clientX, points[1].clientY);
    const center = first.midPointFrom(second);
    const startZoom = Math.hypot(touchGesture.viewport[0], touchGesture.viewport[1]);
    const zoom = Math.max(EDITOR_MIN_ZOOM, Math.min(EDITOR_MAX_ZOOM, startZoom * first.distanceFrom(second) / touchGesture.distance));
    notifyViewport([
      zoom,
      0,
      0,
      zoom,
      center.x - touchGesture.sceneCenter.x * zoom,
      center.y - touchGesture.sceneCenter.y * zoom,
    ]);
  };

  const handleTouchEnd = (event: TouchEvent) => {
    if (!touchGesture) return;
    if (event.touches.length > 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    touchGesture = undefined;
    stage?.classList.remove("is-viewport-gesture");
  };

  const handleMouseEnter = () => { pointerOverCanvas = true; };
  const handleMouseLeave = () => { pointerOverCanvas = false; clearSpaceState(); };
  upperCanvas.addEventListener("mouseenter", handleMouseEnter);
  upperCanvas.addEventListener("mouseleave", handleMouseLeave);
  upperCanvas.addEventListener("wheel", handleWheel, { capture: true, passive: false });
  upperCanvas.addEventListener("mousedown", handleMouseDown, true);
  upperCanvas.addEventListener("touchstart", handleTouchStart, { capture: true, passive: false });
  document.addEventListener("keydown", handleKeyDown);
  document.addEventListener("keyup", handleKeyUp);
  window.addEventListener("blur", clearSpaceState);
  document.addEventListener("mousemove", handleMouseMove, true);
  document.addEventListener("mouseup", handleMouseUp, true);
  document.addEventListener("touchmove", handleTouchMove, { capture: true, passive: false });
  document.addEventListener("touchend", handleTouchEnd, { capture: true, passive: false });

  return () => {
    upperCanvas.removeEventListener("mouseenter", handleMouseEnter);
    upperCanvas.removeEventListener("mouseleave", handleMouseLeave);
    upperCanvas.removeEventListener("wheel", handleWheel, true);
    upperCanvas.removeEventListener("mousedown", handleMouseDown, true);
    upperCanvas.removeEventListener("touchstart", handleTouchStart, true);
    document.removeEventListener("keydown", handleKeyDown);
    document.removeEventListener("keyup", handleKeyUp);
    window.removeEventListener("blur", clearSpaceState);
    document.removeEventListener("mousemove", handleMouseMove, true);
    document.removeEventListener("mouseup", handleMouseUp, true);
    document.removeEventListener("touchmove", handleTouchMove, true);
    document.removeEventListener("touchend", handleTouchEnd, true);
  };
}

export function useResponsiveFabricCanvas(canvasRef: React.MutableRefObject<Canvas | undefined>, stageRef: React.RefObject<HTMLDivElement | null>, onResize: () => void) {
  const sync = useCallback(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const style = getComputedStyle(stage);
    const availableWidth = Math.max(1, stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const scale = Math.min(1, availableWidth / canvas.getWidth());
    canvas.setDimensions({ width: `${Math.round(canvas.getWidth() * scale)}px`, height: `${Math.round(canvas.getHeight() * scale)}px` }, { cssOnly: true });
    canvas.calcOffset();
    onResize();
  }, [canvasRef, onResize, stageRef]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(sync);
    observer.observe(stage);
    window.addEventListener("orientationchange", sync);
    window.requestAnimationFrame(sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("orientationchange", sync);
    };
  }, [stageRef, sync]);
  return sync;
}

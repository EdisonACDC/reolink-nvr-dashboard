import { useCallback, useEffect, useRef, useState } from "react";

// Zoom digitale "come un NVR": rotella del mouse e trascinamento sul PC,
// pizzico a due dita e trascinamento sul telefono, doppio clic/doppio tocco
// per ingrandire o tornare a 1×. L'immagine non può uscire dal riquadro.

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;

interface ZoomState {
  scale: number;
  x: number;
  y: number;
}

const IDENTITY: ZoomState = { scale: 1, x: 0, y: 0 };

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function useZoomPan(enabled: boolean) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState<ZoomState>(IDENTITY);
  const stateRef = useRef(state);
  stateRef.current = state;

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    startDistance: number;
    startScale: number;
    lastMid: { x: number; y: number };
  } | null>(null);
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);

  const constrain = useCallback((next: ZoomState): ZoomState => {
    const el = containerRef.current;
    const scale = clamp(next.scale, MIN_ZOOM, MAX_ZOOM);
    if (!el || scale === 1) return { scale: 1, x: 0, y: 0 };
    const { width, height } = el.getBoundingClientRect();
    return {
      scale,
      x: clamp(next.x, width - width * scale, 0),
      y: clamp(next.y, height - height * scale, 0),
    };
  }, []);

  // Ingrandisce mantenendo fermo il punto (px, py) espresso in coordinate del riquadro.
  const zoomAt = useCallback((factor: number, px: number, py: number) => {
    const current = stateRef.current;
    const scale = clamp(current.scale * factor, MIN_ZOOM, MAX_ZOOM);
    const ratio = scale / current.scale;
    setState(constrain({
      scale,
      x: px - (px - current.x) * ratio,
      y: py - (py - current.y) * ratio,
    }));
  }, [constrain]);

  const localPoint = (clientX: number, clientY: number) => {
    const rect = containerRef.current!.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const center = () => {
    const rect = containerRef.current?.getBoundingClientRect();
    return { x: (rect?.width ?? 0) / 2, y: (rect?.height ?? 0) / 2 };
  };

  const reset = useCallback(() => setState(IDENTITY), []);
  const zoomIn = useCallback(() => { const c = center(); zoomAt(1.5, c.x, c.y); }, [zoomAt]);
  const zoomOut = useCallback(() => { const c = center(); zoomAt(1 / 1.5, c.x, c.y); }, [zoomAt]);

  const toggleAt = useCallback((px: number, py: number) => {
    if (stateRef.current.scale > 1.01) reset();
    else zoomAt(2.5, px, py);
  }, [reset, zoomAt]);

  // La rotella va registrata come listener non passivo per poter bloccare lo
  // scorrimento della pagina mentre si ingrandisce.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !enabled) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const p = localPoint(event.clientX, event.clientY);
      zoomAt(Math.exp(-event.deltaY * 0.0015), p.x, p.y);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [enabled, zoomAt]);

  // Se il riquadro cambia dimensione (rotazione del telefono, schermo intero)
  // l'ingrandimento resta dentro i bordi.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !enabled || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setState((current) => constrain(current)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled, constrain]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!enabled) return;
    if ((event.target as HTMLElement).closest("button, a, input, select, details")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = {
        startDistance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        startScale: stateRef.current.scale,
        lastMid: localPoint((a.x + b.x) / 2, (a.y + b.y) / 2),
      };
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!enabled || !pointers.current.has(event.pointerId)) return;
    const previous = pointers.current.get(event.pointerId)!;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.current.size >= 2 && gesture.current) {
      const [a, b] = [...pointers.current.values()];
      const mid = localPoint((a.x + b.x) / 2, (a.y + b.y) / 2);
      const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const current = stateRef.current;
      const scale = clamp(gesture.current.startScale * (distance / gesture.current.startDistance), MIN_ZOOM, MAX_ZOOM);
      const ratio = scale / current.scale;
      // Pizzico attorno al punto medio delle dita, più trascinamento del punto medio.
      const x = mid.x - (gesture.current.lastMid.x - current.x) * ratio;
      const y = mid.y - (gesture.current.lastMid.y - current.y) * ratio;
      gesture.current.lastMid = mid;
      setState(constrain({ scale, x, y }));
      return;
    }

    if (pointers.current.size === 1 && stateRef.current.scale > 1) {
      const current = stateRef.current;
      setState(constrain({
        scale: current.scale,
        x: current.x + (event.clientX - previous.x),
        y: current.y + (event.clientY - previous.y),
      }));
    }
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!enabled) return;
    const wasSingle = pointers.current.size === 1;
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) gesture.current = null;

    // Doppio tocco sul telefono (il doppio clic del mouse è gestito da onDoubleClick).
    if (wasSingle && event.pointerType === "touch") {
      const now = Date.now();
      const tap = lastTap.current;
      if (tap && now - tap.time < 300 && Math.hypot(tap.x - event.clientX, tap.y - event.clientY) < 30) {
        const p = localPoint(event.clientX, event.clientY);
        toggleAt(p.x, p.y);
        lastTap.current = null;
      } else {
        lastTap.current = { time: now, x: event.clientX, y: event.clientY };
      }
    }
  };

  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!enabled) return;
    if ((event.target as HTMLElement).closest("button, a, input, select, details")) return;
    const p = localPoint(event.clientX, event.clientY);
    toggleAt(p.x, p.y);
  };

  const transformStyle: React.CSSProperties = enabled
    ? {
        transform: `translate(${state.x}px, ${state.y}px) scale(${state.scale})`,
        transformOrigin: "0 0",
        willChange: "transform",
      }
    : {};

  return {
    containerRef,
    scale: state.scale,
    transformStyle,
    zoomIn,
    zoomOut,
    reset,
    handlers: enabled
      ? {
          onPointerDown,
          onPointerMove,
          onPointerUp,
          onPointerCancel: onPointerUp,
          onDoubleClick,
        }
      : {},
    surfaceStyle: enabled
      ? ({ touchAction: "none", cursor: state.scale > 1 ? "grab" : "zoom-in" } as React.CSSProperties)
      : {},
  };
}

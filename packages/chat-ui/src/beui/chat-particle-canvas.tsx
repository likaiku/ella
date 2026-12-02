import type { RefObject } from "react";
import { useEffect } from "react";
import type { ParticlePoint } from "../chat-background/particles.js";
import { chatParticleColors, chatParticleSegment } from "../chat-background/particles.js";

export function BeuiChatParticleCanvas({
  canvasRef,
  cursor,
  onUnavailable,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  cursor: RefObject<ParticlePoint | null>;
  onUnavailable: () => void;
}) {
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) {
      onUnavailable();
      return;
    }
    const drawingContext: CanvasRenderingContext2D = context;
    let bounds = { width: 0, height: 0 };
    function resize() {
      if (!canvas) return;
      const measured = canvas.getBoundingClientRect();
      bounds = { width: measured.width, height: measured.height };
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(bounds.width * ratio));
      canvas.height = Math.max(1, Math.round(bounds.height * ratio));
      drawingContext.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    const motionQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    resize();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            resize();
            if (motionQuery?.matches) paintStill();
          });
    observer?.observe(canvas);
    const pointer = { x: 0, y: 0, strength: 0 };
    let start = performance.now();
    let previous = start;
    let frame: number | null = null;
    let listening = false;

    function paintStill() {
      paintParticles(drawingContext, bounds, 0, pointer);
    }

    function draw(now: number) {
      const easing = 1 - Math.exp(-(now - previous) / 80);
      previous = now;
      const next = cursor.current;
      if (next) {
        pointer.x = pointer.strength < 0.01 ? next.x : pointer.x + (next.x - pointer.x) * easing;
        pointer.y = pointer.strength < 0.01 ? next.y : pointer.y + (next.y - pointer.y) * easing;
      }
      pointer.strength += ((next ? 1 : 0) - pointer.strength) * easing;
      paintParticles(drawingContext, bounds, (now - start) / 1000, pointer);
      frame = requestAnimationFrame(draw);
    }

    function startMotion() {
      if (frame !== null || motionQuery?.matches) return;
      start = performance.now();
      previous = start;
      frame = requestAnimationFrame(draw);
    }

    function syncMotion() {
      if (motionQuery?.matches) {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        paintStill();
      } else {
        startMotion();
      }
      if (motionQuery && !listening && typeof motionQuery.addEventListener === "function") {
        motionQuery.addEventListener("change", syncMotion);
        listening = true;
      }
    }

    syncMotion();
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      if (listening) motionQuery?.removeEventListener("change", syncMotion);
      observer?.disconnect();
    };
  }, [canvasRef, cursor, onUnavailable]);
  return (
    <canvas
      ref={canvasRef}
      className="block size-full opacity-65 in-data-[theme=light]:opacity-80"
      data-background-kind="default-particles"
      data-beui="particle-canvas"
    />
  );
}

function paintParticles(
  context: CanvasRenderingContext2D,
  bounds: { width: number; height: number },
  seconds: number,
  pointer: ParticlePoint & { strength: number },
) {
  if (!bounds.width || !bounds.height) return;
  const count = Math.max(100, Math.min(288, Math.round((bounds.width * bounds.height) / 3500)));
  context.clearRect(0, 0, bounds.width, bounds.height);
  context.lineWidth = 1.35;
  context.lineCap = "round";
  chatParticleColors.forEach((color, band) => {
    context.beginPath();
    context.strokeStyle = color;
    for (let index = band; index < count; index += chatParticleColors.length) {
      const { x, y, endX, endY } = chatParticleSegment(index, bounds, seconds, pointer);
      context.moveTo(x, y);
      context.lineTo(endX, endY);
    }
    context.stroke();
  });
}

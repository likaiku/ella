import type { ParticlePoint } from "@ella/chat-ui/chat-particles";
import { chatParticleColors, chatParticleSegment } from "@ella/chat-ui/chat-particles";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { useEventListener } from "../../../lib/use-event-listener";

export function ChatParticleCanvas({ fallback }: { fallback: ReactNode }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursor = useRef<ParticlePoint | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  function trackPointer(event: PointerEvent) {
    const bounds = canvasRef.current?.getBoundingClientRect();
    cursor.current =
      bounds &&
      event.clientX >= bounds.left &&
      event.clientX < bounds.right &&
      event.clientY >= bounds.top &&
      event.clientY < bounds.bottom
        ? { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
        : null;
  }
  const target = unavailable ? null : window;
  useEventListener(target, "pointermove", trackPointer, { passive: true, capture: true });
  useEventListener(target, "pointerout", (event) => {
    if (event.relatedTarget === null) cursor.current = null;
  });
  useEventListener(target, "blur", () => {
    cursor.current = null;
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) {
      setUnavailable(true);
      return;
    }

    const drawing = context;
    let bounds = { width: 0, height: 0 };
    function resize() {
      if (!canvas) return;
      const measured = canvas.getBoundingClientRect();
      bounds = { width: measured.width, height: measured.height };
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(bounds.width * ratio));
      canvas.height = Math.max(1, Math.round(bounds.height * ratio));
      drawing.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    resize();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
    observer?.observe(canvas);

    const pointer = { x: 0, y: 0, strength: 0 };
    const start = performance.now();
    let previous = start;
    let frame = 0;
    function draw(now: number) {
      const easing = 1 - Math.exp(-(now - previous) / 80);
      previous = now;
      const next = cursor.current;
      if (next) {
        pointer.x = pointer.strength < 0.01 ? next.x : pointer.x + (next.x - pointer.x) * easing;
        pointer.y = pointer.strength < 0.01 ? next.y : pointer.y + (next.y - pointer.y) * easing;
      }
      pointer.strength += ((next ? 1 : 0) - pointer.strength) * easing;
      paintParticles(drawing, bounds, (now - start) / 1000, pointer);
      frame = requestAnimationFrame(draw);
    }
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, []);

  if (unavailable) return fallback;
  return (
    <canvas
      ref={canvasRef}
      className="block size-full opacity-65 in-data-[theme=light]:opacity-80"
      data-background-kind="default-particles"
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

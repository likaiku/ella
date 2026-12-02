import { BeuiChatParticleCanvas } from "@ella/chat-ui/chat-particle-canvas";
import type { ParticlePoint } from "@ella/chat-ui/chat-particles";
import type { ReactNode } from "react";
import { useCallback, useRef, useState } from "react";
import { useEventListener } from "../../../lib/use-event-listener";

export function ChatParticleCanvas({ fallback }: { fallback: ReactNode }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursor = useRef<ParticlePoint | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const onUnavailable = useCallback(() => setUnavailable(true), []);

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

  if (unavailable) return fallback;
  return (
    <BeuiChatParticleCanvas canvasRef={canvasRef} cursor={cursor} onUnavailable={onUnavailable} />
  );
}

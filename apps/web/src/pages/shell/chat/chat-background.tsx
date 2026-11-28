import defaultBackground from "@ella/chat-ui/default-chat-background.png";
import { useEffect, useMemo, useState } from "react";
import { chatBackground } from "../../../lib/preferences/chat-background";
import { useEventListener } from "../../../lib/use-event-listener";
import { ChatParticleCanvas } from "./chat-particle-canvas";

export function ChatBackground({ userId, visible }: { userId: string; visible: boolean }) {
  const { background, loading } = chatBackground.useBackground(userId);
  const [source, setSource] = useState<{ file: Blob; url: string } | null>(null);
  useEffect(() => {
    if (!background) return;
    const url = URL.createObjectURL(background);
    setSource({ file: background, url });
    return () => URL.revokeObjectURL(url);
  }, [background]);

  const custom = source?.file === background ? source : null;
  const canAnimate = useBackgroundMotion() && visible;
  let layer = <DefaultBackground />;
  if (!loading) {
    if (!background && canAnimate) {
      layer = <ChatParticleCanvas fallback={<DefaultBackground />} />;
    } else if (custom) {
      if (!custom.file.type.startsWith("video/")) {
        layer = <BackgroundImage key={custom.url} url={custom.url} />;
      } else if (canAnimate) {
        layer = <BackgroundVideo key={custom.url} url={custom.url} />;
      }
    }
  }
  return (
    <div
      aria-hidden="true"
      data-testid="chat-background"
      className="pointer-events-none absolute inset-0 -z-10"
    >
      {layer}
    </div>
  );
}

const defaultBackgroundClass = "size-full object-fill opacity-15 in-data-[theme=light]:opacity-80";

function DefaultBackground() {
  return (
    <img
      src={defaultBackground}
      alt=""
      draggable={false}
      data-background-kind="default"
      className={defaultBackgroundClass}
    />
  );
}

function BackgroundImage({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <DefaultBackground />;
  return (
    <img
      src={url}
      alt=""
      draggable={false}
      data-background-kind="image"
      className="size-full object-cover opacity-25"
      onError={() => setFailed(true)}
    />
  );
}

function useBackgroundMotion() {
  const motion = useMemo(() => window.matchMedia?.("(prefers-reduced-motion: reduce)"), []);
  const [reduceMotion, setReduceMotion] = useState(motion?.matches ?? false);
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === "visible");
  useEventListener(motion, "change", (event) => setReduceMotion(event.matches));
  useEventListener(document, "visibilitychange", () => {
    setPageVisible(document.visibilityState === "visible");
  });
  return pageVisible && !reduceMotion;
}

function BackgroundVideo({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <DefaultBackground />;
  return (
    <video
      src={url}
      autoPlay
      muted
      loop
      playsInline
      data-background-kind="video"
      className="size-full object-cover opacity-25"
      onError={() => setFailed(true)}
    />
  );
}

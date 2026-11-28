export const chatParticleColors = [
  "rgba(74, 112, 239, 0.72)",
  "rgba(119, 78, 208, 0.62)",
  "rgba(221, 87, 112, 0.58)",
  "rgba(230, 158, 40, 0.60)",
] as const;

export type ParticlePoint = { x: number; y: number };
export type ParticlePointer = ParticlePoint & { strength: number };
type Bounds = { width: number; height: number };

export function chatParticleSegment(
  index: number,
  { width, height }: Bounds,
  seconds: number,
  pointer?: ParticlePointer,
) {
  "worklet";
  // The golden angle distributes the particles across an elliptical field without a grid.
  const phase = index * 2.399963229728653;
  const lane = ((index * 89) % 233) / 233;
  const inner = index % 7 === 0;
  const orbit = inner ? 0.08 + lane * 0.31 : 0.32 + lane * 0.48;
  const angle = phase + seconds * (0.09 + lane * 0.075);
  const radius = orbit + 0.042 * Math.sin(3 * angle + seconds * 0.47 + lane * 5);
  const centerX = 0.54 + 0.095 * Math.sin(seconds * 0.17);
  const centerY = 0.49 + 0.08 * Math.cos(seconds * 0.15);
  let x = width * (centerX + 0.76 * radius * Math.cos(angle));
  let y = height * (centerY + 0.88 * radius * Math.sin(angle + 0.19));

  if (pointer && pointer.strength > 0) {
    const dx = x - pointer.x;
    const dy = y - pointer.y;
    const distance = Math.hypot(dx, dy);
    const reach = Math.min(165, Math.max(105, Math.min(width, height) * 0.21));
    if (distance > 0 && distance < reach) {
      const influence = 1 - distance / reach;
      const push = 58 * influence * influence * pointer.strength;
      x += (dx / distance) * push;
      y += (dy / distance) * push;
    }
  }

  const dash = 0.7 + lane * lane * 2.7;
  return {
    x,
    y,
    endX: x + dash * Math.cos(angle + 0.9),
    endY: y + dash * Math.sin(angle + 0.9),
  };
}

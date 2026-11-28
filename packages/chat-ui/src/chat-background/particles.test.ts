import { describe, expect, it } from "vitest";
import { chatParticleSegment } from "./particles";

const viewport = { width: 1100, height: 760 };

describe("default chat particle field", () => {
  it("changes particle positions over time without input", () => {
    const start = chatParticleSegment(28, viewport, 0);
    expect(chatParticleSegment(28, viewport, 2)).not.toEqual(start);
    expect(chatParticleSegment(28, viewport, 0)).toEqual(start);
  });

  it("pushes nearby particles away from the pointer", () => {
    const start = chatParticleSegment(28, viewport, 2);
    const pointer = { x: start.x - 20, y: start.y, strength: 1 };
    const moved = chatParticleSegment(28, viewport, 2, pointer);
    expect(moved.x).toBeGreaterThan(start.x + 10);
    expect(moved.y).toBeCloseTo(start.y);
  });

  it("keeps the motion outside the pointer's radius on its original trajectory", () => {
    const start = chatParticleSegment(28, viewport, 2);
    const remote = { x: start.x + 400, y: start.y, strength: 1 };
    expect(chatParticleSegment(28, viewport, 2, remote)).toEqual(start);
    const faded = { x: start.x - 20, y: start.y, strength: 0 };
    expect(chatParticleSegment(28, viewport, 2, faded)).toEqual(start);
  });
});

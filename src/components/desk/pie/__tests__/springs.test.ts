import { describe, expect, it } from "vitest";
import { Scene, Spring, SPRING, morphPath, type Geom } from "../springs";

const g = (o: Partial<Geom> = {}): Geom => ({ a0: 0, a1: 90, r0: 80, r1: 120, pop: 0, alpha: 1, bx: 10, by: 10, bw: 200, bh: 20, ...o });
const run = (scene: Scene<unknown>, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 60) scene.step(1 / 60, false);
};

describe("Spring", () => {
  it("overshoots then settles on its target", () => {
    const s = new Spring(0, SPRING.angle);
    s.target = 100;
    let peak = 0;
    for (let i = 0; i < 240; i++) {
      s.step(1 / 60);
      peak = Math.max(peak, s.x);
    }
    expect(peak).toBeGreaterThan(100);
    expect(s.settled).toBe(true);
  });
});

describe("Scene", () => {
  it("enters from the origin and lets leaving nodes fade before removal", () => {
    const scene = new Scene<string>();
    scene.set([{ id: "growth", data: "g", geom: g() }]);
    run(scene, 2);
    scene.set([{ id: "zeta", data: "z", geom: g({ a0: 0, a1: 200 }), origin: scene.current("growth")! }]);
    expect(scene.current("zeta")!.a1).toBe(90); // starts from its parent's span
    expect(scene.order).toEqual(["growth", "zeta"]); // leaving node drawn underneath
    run(scene, 3);
    expect(scene.current("zeta")!.a1).toBeCloseTo(200, 1);
    expect(scene.nodes.has("growth")).toBe(false);
  });

  it("snaps straight to targets with reduced motion", () => {
    const scene = new Scene<string>();
    scene.set([{ id: "a", data: "a", geom: g(), origin: { a1: 10 } }]);
    scene.step(1 / 60, true);
    expect(scene.current("a")!.a1).toBe(90);
  });
});

describe("morphPath", () => {
  it("is a wedge at 0 and the bar's rectangle at 1", () => {
    const bar = morphPath(g(), 200, 200, 0, 10, 1, 0);
    expect(bar.startsWith("M10.00,10.00")).toBe(true);
    expect(bar).toContain("210.00,10.00"); // top-right corner
    expect(bar).toContain("210.00,30.00"); // bottom-right corner
    const pie = morphPath(g(), 200, 200, 0, 10, 0, 0);
    expect(pie.startsWith("M200.00,80.00")).toBe(true); // 12 o'clock on the outer radius
  });
});

import type { Actor } from "@roboco/actorport";

type Summary = { pixels: number; aboveThreshold: number };
const raster: Actor<Summary, { threshold: number }> = {
  version: "raster-1",
  initial: { pixels: 0, aboveThreshold: 0 },
  reduce(_, { threshold }) {
    if (!Number.isInteger(threshold) || threshold < 0 || threshold > 255)
      throw Error("Expected an 8-bit threshold");
    // A reproducible grayscale test image with a repeating horizontal ramp.
    const frame = new Uint8Array(16384 * 16384);
    for (let i = 0; i < frame.length; i++) frame[i] = i & 255;
    let aboveThreshold = 0;
    for (let i = 0; i < frame.length; i++)
      if (frame[i] > threshold) aboveThreshold++;
    return { pixels: frame.length, aboveThreshold };
  },
};
export default raster;

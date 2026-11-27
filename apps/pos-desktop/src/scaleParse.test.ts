import { describe, expect, it } from "vitest";
import { parseScaleFrame, splitFrames } from "./scaleParse.ts";

describe("trames de balance", () => {
  it("CAS / A&D : poids et stabilité", () => {
    expect(parseScaleFrame("ST,GS,+  1.250kg")).toEqual({ grams: 1250, stable: true });
    expect(parseScaleFrame("US,GS,+  0.985kg")).toEqual({ grams: 985, stable: false });
    expect(parseScaleFrame("OL,GS,+  9.999kg")?.stable).toBe(false);
  });
  it("Mettler-Toledo SICS : S S stable, S D en mouvement", () => {
    expect(parseScaleFrame("S S      1.250 kg")).toEqual({ grams: 1250, stable: true });
    expect(parseScaleFrame("S D      1.180 kg")).toEqual({ grams: 1180, stable: false });
  });
  it("formats génériques : kg, g, virgule, signe, sans unité", () => {
    expect(parseScaleFrame("+0001.250kg")?.grams).toBe(1250);
    expect(parseScaleFrame("   1250 g")?.grams).toBe(1250);
    expect(parseScaleFrame("W 0,750 kg")?.grams).toBe(750);
    expect(parseScaleFrame("01250")?.grams).toBe(1250); // entier sans unité = grammes (Dibal)
    expect(parseScaleFrame("2.5")?.grams).toBe(2500); // décimal sans unité = kg
    expect(parseScaleFrame("-0.020kg")?.grams).toBe(-20);
  });
  it("trames illisibles ignorées", () => {
    expect(parseScaleFrame("")).toBeNull();
    expect(parseScaleFrame("ERR")).toBeNull();
    expect(parseScaleFrame("1.000 lb")).toBeNull();
  });
  it("découpage du flux en trames", () => {
    expect(splitFrames("ST,GS,+  1.250kg\r\nST,GS,+  1.2")).toEqual({ frames: ["ST,GS,+  1.250kg"], rest: "ST,GS,+  1.2" });
    expect(splitFrames("\x0201250\x03\x0201251\x03").frames).toEqual(["\x0201250", "\x0201251"]);
  });
});

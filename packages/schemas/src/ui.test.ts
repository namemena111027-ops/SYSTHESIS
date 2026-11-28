import { describe, expect, it } from "vitest";
import { parseUiBlock, UserSettings } from "./index.js";

describe("generative UI protocol", () => {
  it("accepts a valid chart", () => {
    const r = parseUiBlock(JSON.stringify({ type: "chart", chartType: "line", series: [{ name: "a", points: [{ x: 1, y: 2 }] }] }));
    expect(r.ok).toBe(true);
  });
  it("rejects unknown component types (no arbitrary HTML/JS)", () => {
    const r = parseUiBlock(JSON.stringify({ type: "html", html: "<script>alert(1)</script>" }));
    expect(r.ok).toBe(false);
  });
  it("rejects non-finite numbers, oversized payloads and bad JSON", () => {
    expect(parseUiBlock('{"type":"chart","chartType":"bar","series":[{"name":"a","points":[{"x":1,"y":null}]}]}').ok).toBe(false);
    expect(parseUiBlock(JSON.stringify({ type: "chart", chartType: "bar", series: Array.from({ length: 9 }, (_, i) => ({ name: `s${i}`, points: [{ x: 1, y: 1 }] })) })).ok).toBe(false);
    expect(parseUiBlock("{not json").ok).toBe(false);
  });
});

describe("settings defaults", () => {
  it("fills safe defaults", () => {
    const s = UserSettings.parse({});
    expect(s.privacyMode).toBe("standard");
    expect(s.memoryAutoSave).toBe("explicit");
    expect(s.budget.perRequestUsd).toBe(0.5);
  });
});

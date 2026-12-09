import { describe, expect, it } from "vitest";
import { composeLocationPrompt, fillPlaceholders, findPlaceholders, matchLinkedLoras, parseShotTable } from "@/lib/location-prompt";

const base = "[DEBedr3f] The bedroom has muted blue-gray walls and a large ivory bed.";

describe("location prompt", () => {
  it("leads with the framing line, then the base description, then the viewpoint's extra detail", () => {
    expect(composeLocationPrompt(base)).toBe(base);
    expect(composeLocationPrompt(base, { framing: "Wide three-quarter shot from the left foot corner, with the entire bed in frame.", detail: "The beige tufted bench sits at the foot of the bed." }))
      .toBe(`Wide three-quarter shot from the left foot corner, with the entire bed in frame. ${base} The beige tufted bench sits at the foot of the bed.`);
    expect(composeLocationPrompt(base, { framing: "  ", detail: "Only detail." })).toBe(`${base} Only detail.`);
  });

  it("fills {blanks} that have a value and leaves the rest, without touching a bracketed trigger", () => {
    const text = "Tight close-up above {focal point}, beside { lamp }. [DEBedr3f]";
    expect(findPlaceholders(`${text} {focal point}`)).toEqual(["focal point", "lamp"]);
    expect(fillPlaceholders(text, { "focal point": "a folded letter", lamp: "  " })).toBe("Tight close-up above a folded letter, beside { lamp }. [DEBedr3f]");
  });

  it("imports a pasted spreadsheet shot table, skipping the header and turning [focal point] into a blank", () => {
    const pasted = [
      "Shot\tFraming line\tAdditional room detail",
      "Wide left\tWide three-quarter shot from the left foot corner, with the entire bed in frame.\tThe beige tufted bench sits at the foot of the bed.",
      "",
      "Close center\tTight overhead close-up centered directly above [focal point].\tA narrow border of the bedding immediately beneath the focal point.",
    ].join("\r\n");
    expect(parseShotTable(pasted)).toEqual([
      { label: "Wide left", framing: "Wide three-quarter shot from the left foot corner, with the entire bed in frame.", detail: "The beige tufted bench sits at the foot of the bed." },
      { label: "Close center", framing: "Tight overhead close-up centered directly above {focal point}.", detail: "A narrow border of the bedding immediately beneath the focal point." },
    ]);
  });

  it("imports a Markdown table with bold shot names and leaves trigger words alone", () => {
    const markdown = "| Shot | Framing line | Additional room detail |\n|---|---|---|\n| **Medium right** | Medium shot of [DEBedr3f] from the right. | The right navy lamp. |";
    expect(parseShotTable(markdown)).toEqual([{ label: "Medium right", framing: "Medium shot of [DEBedr3f] from the right.", detail: "The right navy lamp." }]);
  });

  it("matches a linked LoRA by exact identifier, else by file name across folders", () => {
    const catalog = ["qwen/DEBedr3f.safetensors", "other/Style.safetensors"];
    expect(matchLinkedLoras([{ name: "DEBedr3f.safetensors", strength: 0.8 }, { name: "missing", strength: 1 }], catalog)).toEqual([{ name: "qwen/DEBedr3f.safetensors", strength: 0.8 }]);
    expect(matchLinkedLoras([{ name: "OTHER/style.safetensors", strength: 1 }, { name: "style", strength: 0.5 }], catalog)).toEqual([{ name: "other/Style.safetensors", strength: 1 }]);
  });
});

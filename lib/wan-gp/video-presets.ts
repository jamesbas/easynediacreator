import type { GenerationChoice } from "./generation-controls";

export const LTX2_1080P_CHOICES: GenerationChoice[] = [
  { label: "1920x1088 (16:9)", value: "1920x1088" },
  { label: "1088x1920 (9:16)", value: "1088x1920" },
  { label: "1408x1408 (1:1)", value: "1408x1408" },
  { label: "1536x1024 (3:2)", value: "1536x1024" },
  { label: "1024x1536 (2:3)", value: "1024x1536" },
  { label: "1920x832 (21:9)", value: "1920x832" },
  { label: "832x1920 (9:21)", value: "832x1920" },
  { label: "2048x768 (8:3)", value: "2048x768" },
  { label: "1024x1792 (4:7)", value: "1024x1792" },
  { label: "1088x1088 (1:1)", value: "1088x1088" },
];

export const MINIMAX_H3_CHOICES: GenerationChoice[] = [
  { label: "1920x1088 (16:9)", value: "1920x1088" },
  { label: "1088x1920 (9:16)", value: "1088x1920" },
  { label: "1440x1440 (1:1)", value: "1440x1440" },
  { label: "1536x1024 (3:2)", value: "1536x1024" },
  { label: "1024x1536 (2:3)", value: "1024x1536" },
  { label: "1920x832 (21:9)", value: "1920x832" },
  { label: "832x1920 (9:21)", value: "832x1920" },
  { label: "2048x768 (8:3)", value: "2048x768" },
  { label: "1024x1792 (4:7)", value: "1024x1792" },
  { label: "1088x1088 (1:1)", value: "1088x1088" },
  { label: "1024x1024 (1:1)", value: "1024x1024" },
  { label: "1280x704 (16:9)", value: "1280x704" },
  { label: "704x1280 (9:16)", value: "704x1280" },
  { label: "1600x384 (4:1)", value: "1600x384" },
  { label: "1280x544 (21:9)", value: "1280x544" },
  { label: "544x1280 (9:21)", value: "544x1280" },
  { label: "1088x832 (4:3)", value: "1088x832" },
  { label: "832x1088 (3:4)", value: "832x1088" },
  { label: "960x960 (1:1)", value: "960x960" },
  { label: "960x544 (16:9)", value: "960x544" },
  { label: "544x960 (9:16)", value: "544x960" },
  { label: "832x608 (4:3)", value: "832x608" },
  { label: "608x832 (3:4)", value: "608x832" },
  { label: "704x704 (1:1)", value: "704x704" },
  { label: "832x480 (16:9)", value: "832x480" },
  { label: "480x832 (9:16)", value: "480x832" },
  { label: "672x384 (16:9)", value: "672x384" },
  { label: "384x672 (9:16)", value: "384x672" },
  { label: "512x512 (1:1)", value: "512x512" },
  { label: "576x320 (16:9)", value: "576x320" },
  { label: "320x576 (9:16)", value: "320x576" },
  { label: "448x448 (1:1)", value: "448x448" },
  { label: "448x256 (7:4)", value: "448x256" },
  { label: "256x448 (4:7)", value: "256x448" },
  { label: "320x320 (1:1)", value: "320x320" },
];

export function getVideoFallbackResolutions(modelKey: string, defaultResolution: string): GenerationChoice[] {
  if (modelKey.toLowerCase().startsWith("minimax_h3")) {
    const choices = MINIMAX_H3_CHOICES.map((choice) => ({ ...choice }));
    if (choices.some((choice) => choice.value === defaultResolution)) return choices;
    return [{ label: `${defaultResolution} (current default)`, value: defaultResolution }, ...choices];
  }
  if (modelKey !== "ltx-2" && !modelKey.toLowerCase().startsWith("ltx2")) return [];
  const choices = LTX2_1080P_CHOICES.map((choice) => ({ ...choice }));
  if (choices.some((choice) => choice.value === defaultResolution)) return choices;
  return [{ label: `${defaultResolution} (current default)`, value: defaultResolution }, ...choices];
}
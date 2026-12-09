/**
 * Reusable locations and objects: a base description, optional named viewpoints
 * whose camera framing and extra detail wrap that description, reference images,
 * and LoRAs to switch on alongside them. Shared by the server and the browser,
 * so nothing here touches the disk.
 */
export const MAX_LOCATIONS = 24;
export const MAX_LOCATION_NAME_LENGTH = 60;
export const MAX_LOCATION_DESCRIPTION_LENGTH = 4000;
export const MAX_LOCATION_VIEWPOINTS = 12;
export const MAX_VIEWPOINT_LABEL_LENGTH = 40;
export const MAX_VIEWPOINT_TEXT_LENGTH = 1000;
/** Images that show the place from any angle. */
export const MAX_LOCATION_REFERENCES = 4;
/** Images sent only when their viewpoint is chosen. */
export const MAX_VIEWPOINT_REFERENCES = 2;
export const MAX_LINKED_LORAS = 4;

export const LOCATION_KINDS = ["location", "object"] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];

export type LocationReferenceSummary = { id: string; width: number; height: number };
export type LocationViewpointSummary = { id: string; label: string; framing: string; detail: string; references: LocationReferenceSummary[] };
export type LinkedLora = { name: string; strength: number };
export type LocationSummary = { id: string; kind: LocationKind; name: string; description: string; viewpoints: LocationViewpointSummary[]; references: LocationReferenceSummary[]; loras: LinkedLora[] };

export const ROOM_GRID_LABELS = ["Wide left", "Wide center", "Wide right", "Medium left", "Medium center", "Medium right", "Close left", "Close center", "Close right"] as const;

const PLACEHOLDER = /\{([^{}\n]{1,40})\}/g;

/** Distinct `{name}` blanks in the order they first appear. */
export function findPlaceholders(text: string) {
  const names: string[] = [];
  for (const match of text.matchAll(PLACEHOLDER)) {
    const name = match[1].trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** Fills every `{name}` that has a non-blank value; unfilled blanks stay as written. */
export function fillPlaceholders(text: string, fills: Record<string, string> = {}) {
  return text.replace(PLACEHOLDER, (whole, name: string) => fills[name.trim()]?.trim() || whole);
}

/** Framing line, then the base description, then the viewpoint's extra detail. */
export function composeLocationPrompt(description: string, viewpoint?: Pick<LocationViewpointSummary, "framing" | "detail">, fills?: Record<string, string>) {
  const text = [viewpoint?.framing, description, viewpoint?.detail].map((part) => part?.trim().replace(/\s+/g, " ")).filter(Boolean).join(" ");
  return fillPlaceholders(text, fills);
}

/** Shared images first, then the chosen viewpoint's own. */
export function locationReferenceIds(location: Pick<LocationSummary, "references" | "viewpoints">, viewpointId?: string) {
  const viewpoint = viewpointId ? location.viewpoints.find((candidate) => candidate.id === viewpointId) : undefined;
  return [...location.references, ...(viewpoint?.references ?? [])].map((reference) => reference.id);
}

/**
 * Rows of a shot table pasted from a spreadsheet (tab-separated) or written as a
 * Markdown table: label, framing line, extra detail. A header row and Markdown
 * bold markers are dropped, and bracketed phrases with a space, such as
 * `[focal point]`, become fill-in blanks; a trigger word like `[DEBedr3f]` is left alone.
 */
export function parseShotTable(text: string) {
  const rows: { label: string; framing: string; detail: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = (line.includes("\t") ? line.split("\t") : line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|"))
      .map((cell) => cell.replace(/\*\*/g, "").trim().replace(/\[([^[\]\n]*\s[^[\]\n]*)\]/g, "{$1}"));
    const [label = "", framing = "", detail = ""] = cells;
    if (!label || /^:?-{3,}:?$/.test(label) || /^(shot|view|viewpoint)$/i.test(label)) continue;
    rows.push({ label: label.slice(0, MAX_VIEWPOINT_LABEL_LENGTH), framing: framing.slice(0, MAX_VIEWPOINT_TEXT_LENGTH), detail: detail.slice(0, MAX_VIEWPOINT_TEXT_LENGTH) });
  }
  return rows;
}

function loraStem(name: string) {
  return (name.split(/[\\/]/).at(-1) ?? name).replace(/\.safetensors$/i, "").toLocaleLowerCase();
}

/**
 * The linked LoRAs this model can load, named as its catalog names them. A
 * LoRA is matched by its exact identifier or, failing that, by file name alone,
 * so one link can cover builds of the same LoRA kept in different folders.
 */
export function matchLinkedLoras(linked: LinkedLora[], catalog: string[]) {
  const matches: LinkedLora[] = [];
  for (const lora of linked) {
    const exact = catalog.find((name) => name.toLocaleLowerCase() === lora.name.toLocaleLowerCase());
    const name = exact ?? catalog.find((candidate) => loraStem(candidate) === loraStem(lora.name));
    if (name && !matches.some((match) => match.name === name)) matches.push({ name, strength: lora.strength });
  }
  return matches;
}

export function FiboPromptHelp({ editing }: { editing: boolean }) {
  return <div className="mt-3 space-y-2 text-xs leading-5 text-[var(--muted)]">
    <p>{editing ? "Use a concise, local edit such as \"The jacket is dark green.\" Avoid long lists of unchanged details. Source is <image_1>; additional references follow in order. Simple edits can use plain instructions." : "Prefer a structured Fibo VGL JSON scene. Enhance prompt uses your configured local language model to draft it; raw text is also accepted."}</p>
    <p>Review enhanced JSON for invented objects, missing details, composition and exact lettering before generating. Describe placement, materials, background, light direction, camera angle and style rather than quality adjectives.</p>
    <p>Start near 1024x1024: Dev uses 30-50 steps (WanGP default 50, CFG 5); Edit Turbo uses 4 steps with CFG fixed at 1 and no negative prompt. Compose first, upscale separately. Check faces, text and background after edits; preservation is not pixel-perfect.</p>
    <p>Set a fixed seed under Advanced while changing one attribute. Keep the JSON, seed, exact checkpoint/quantization, steps, CFG, dimensions and WanGP version together. Reuse settings retains the request only for this app session; save it separately for long-term comparisons.</p>
  </div>;
}

import type { ModelOption } from "@/lib/types";

export function requiresVideoStartFrame(model: Pick<ModelOption, "modelType" | "capabilities">) {
  // Ref2VA can condition on reference images without a keyframe, even when
  // WanGP does not advertise the separate text-to-video capability.
  const referenceVideo = /^minimax_h3_ref2va(?:_|$)/i.test(model.modelType ?? "");
  return !model.capabilities.includes("text-to-video") && !referenceVideo;
}

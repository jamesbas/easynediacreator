import sharp from "sharp";
import { z } from "zod";
import { getOutput } from "@/lib/runtime/output-registry";
import { getUpload, storeImageUpload } from "@/lib/uploads/storage";
import { validateImageBuffer } from "@/lib/uploads/validate-image";

export const maskSourceSchema = z.object({
  sourceUploadId: z.string().uuid().optional(),
  sourceAssetId: z.string().uuid().optional(),
}).refine((value) => Boolean(value.sourceUploadId) !== Boolean(value.sourceAssetId), "Choose exactly one source image.");
export type MaskSource = z.infer<typeof maskSourceSchema>;

export function resolveMaskSource(selection: MaskSource) {
  const parsed = maskSourceSchema.parse(selection);
  const upload = parsed.sourceUploadId ? getUpload(parsed.sourceUploadId) : undefined;
  const asset = parsed.sourceAssetId ? getOutput(parsed.sourceAssetId) : undefined;
  const source = upload ?? asset;
  if (!source || upload?.maskSourceId || (asset && asset.type !== "image")) throw new Error("The source image could not be found. Choose a source image again.");
  return { id: source.id, path: source.path };
}

export async function orientedImageDimensions(sourcePath: string) {
  const metadata = await sharp(sourcePath, { failOn: "error" }).metadata();
  if (!metadata.width || !metadata.height) throw new Error("Source image dimensions could not be read.");
  const rotated = metadata.orientation !== undefined && metadata.orientation >= 5;
  return { width: rotated ? metadata.height : metadata.width, height: rotated ? metadata.width : metadata.height };
}

export async function storeSourceMask(buffer: Buffer, selection: MaskSource) {
  const source = resolveMaskSource(selection);
  const metadata = await validateImageBuffer(buffer);
  const dimensions = await orientedImageDimensions(source.path);
  if (metadata.width !== dimensions.width || metadata.height !== dimensions.height) throw new Error("Mask dimensions must match the source image.");
  const { data, info } = await sharp(buffer).flatten({ background: "#000000" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  if (!data.some((value) => value > 0)) throw new Error("The mask is empty. Paint or select an area to replace.");
  const png = await sharp(data, { raw: { width: info.width, height: info.height, channels: 1 } }).png().toBuffer();
  return storeImageUpload(png, { mime: "image/png", extension: "png", ...dimensions }, source.id);
}

export async function resolveSourceMask(maskId: string, selection: MaskSource) {
  const source = resolveMaskSource(selection);
  const mask = getUpload(maskId);
  if (!mask || mask.maskSourceId !== source.id) throw new Error("The mask was not saved for this source image. Edit and save its mask again.");
  const dimensions = await orientedImageDimensions(source.path);
  if (mask.width !== dimensions.width || mask.height !== dimensions.height) throw new Error("Mask dimensions must match the source image.");
  return mask.path;
}

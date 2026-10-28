import { z } from "zod";

export const fiboCaptionShape = z.object({
  short_description: z.string().trim().min(1),
  objects: z.array(z.object({
    description: z.string().trim().min(1),
    location: z.string().optional(),
    relative_size: z.string().optional(),
  })).optional(),
  background_setting: z.string().optional(),
  lighting: z.object({ conditions: z.string().optional(), direction: z.string().optional(), shadows: z.string().optional() }).optional(),
  aesthetics: z.object({ composition: z.string().optional(), color_scheme: z.string().optional(), mood_atmosphere: z.string().optional() }).optional(),
  photographic_characteristics: z.object({ depth_of_field: z.string().optional(), focus: z.string().optional(), camera_angle: z.string().optional() }).optional(),
  style_medium: z.string().optional(),
  context: z.string().optional(),
  artistic_style: z.string().optional(),
  text_render: z.array(z.object({ text: z.string().min(1), location: z.string().optional(), typography: z.string().optional() })).optional(),
});

export const fiboEditShape = z.object({
  structured_caption: fiboCaptionShape,
  edit_instruction: z.string().trim().min(1),
});

export const FIBO_CAPTION_DIRECTIVE = 'Return the scene JSON itself, not a "prompt" wrapper or a JSON-encoded string. Use short_description and the relevant objects, background_setting, lighting, aesthetics, photographic_characteristics, style_medium, context, artistic_style and text_render fields. Omit unused sections. Keep the complete serialized JSON under 4000 characters; shorten descriptions rather than truncating JSON.';

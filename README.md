# Easy Media Generator

Easy Media Generator is a private, mobile-friendly Next.js interface for a locally hosted WanGP installation. It creates images, edits images, and generates videos without sending prompts or media to a hosted generation service.

Powered by WanGP by DeepBeepMeep.

## Features

- Create images with every compatible locally available Qwen Image, Flux.2 Klein, or Krea 2 checkpoint discovered from WanGP.
- Use model-discovered resolutions, step and guidance ranges, solvers, schedulers, FPS, and duration constraints across generation workflows.
- Control image-generation Guidance (CFG); Qwen Lightning/distilled recipes enforce CFG 1.
- Edit a source image with compatible Qwen Image Edit, Flux.2 Klein, or Krea 2 Identity Edit checkpoints.
- Add separate reference images to Qwen edits.
- Apply the Qwen 2511 face-swap preset with its prompt, Lightning accelerator, face LoRA, strengths, and inference settings configured automatically.
- Swap faces with Krea 2 Turbo Identity Edit v2 using one identity reference and no additional selected LoRAs.
- Use the Edit Image **Batch face swap** tab for up to 10 source images with shared identity settings.
- Paint independent target-face masks with brush, erase, zoom, undo, and clear controls, including masks on single-image swaps and reused image outputs.
- Generate optional SAM3 Magic Mask suggestions from a description, then review, correct, and save each suggestion before use.
- Apply the exclusive Qwen Sharpen and Unblur preset using `Qwen-Image-Edit-Unblur-Upscale_20.safetensors` at strength 1.
- Batch Face Swap or Sharpen and Unblur across up to 10 uploaded source images, creating one job per source with shared preset settings.
- Generate videos with any locally available WanGP video model, using text and optional start/end images according to each model's capabilities.
- Generate MiniMax H3 REF2VA videos using only reference images: start and end frames are optional and can be removed before submission.
- Choose video duration within the selected model's discovered constraints; the app converts seconds to WanGP's required aligned frame count.
- Adjust start-image/source strength when the selected model exposes it and use the model's discovered inference-step default.
- Select multiple model-aligned LoRAs with individual strengths.
- Select classifier-backed acceleration presets separately from character, style, motion, and other LoRAs.
- Combine acceleration presets with additional validated content LoRAs; preset LoRAs are applied first.
- Save named characters (prompt, reference photos and optional linked LoRAs) and insert them into prompts or an Image sequence concept at the cursor; their linked LoRAs are switched on when the selected model has them.
- Save reusable **locations and objects** (for example a room LoRA): a base description with its trigger word, optional camera viewpoints that add a framing line and extra detail, linked LoRAs, and shared or per-viewpoint reference images. Insert them into Create Image and Edit Image prompts, or let an Image sequence pick a viewpoint per frame.
- Enhance any generation prompt through a language model running in LM Studio, written for the checkpoint that will render it.
- Plan an **Image sequence** on Create Image: LM Studio drafts 2–10 ordered prompts from one concept, you review and edit them, and one approval queues one image per prompt with identical settings, rendered in order.
- Follow, cancel, retry, clear, and reuse the settings of in-memory generation jobs.
- Browse, download, reuse, and remove current-session outputs.

## Requirements

- Node.js 20 or newer and npm
- WanGP with its MCP server for real generation
- Tailscale on the WanGP computer and approved browser devices
- `ffmpeg` only for fake development video fixtures

No database or Python application backend is required.

### Face-swap batches and masks

In **Edit Image**, enable **Face swap** for a single image or choose **Batch face swap** for multiple uploaded sources. Only Qwen Image Edit 2511 and Krea 2 Turbo Identity Edit v2 checkpoints are eligible. Other models, including Fibo, remain available for ordinary editing.

Choose exactly one identity reference, from an upload, an existing output, or a saved character. Qwen keeps the existing four-step recipe. Krea uses its built-in Identity Edit v2 component; do not remove that component when using the "no additional LoRAs" workflow.

Under **Target face masks**, choose **Paint mask** for each source. Paint the original face/head, not the reference face. The red overlay marks the replacement area. Save the mask to use it, or remove it to return to an unmasked swap. Masks belong to their exact source image and are retained in session-only job settings for reuse and retry.

For automatic selection, describe the face under **Face to auto-mask**, then choose **Suggest mask** on a source. Inspect the result, correct it with the brush/eraser if needed, and choose **Save mask**. Closing the editor discards an unconfirmed suggestion. Descriptions may select multiple faces or the wrong subject. Fake mode provides an explicitly labeled illustrative mask, not real detection.

Masking requires an advertised WanGP image inpainting contract. Automatic suggestions also require the MCP `wangp_toolbox` actions `create_mask` and `add_to_gallery` with authorized access to the source files. WanGP may download SAM3 weights on first use. Suggestions require an idle generation GPU; wait for active jobs before requesting one. If masks live in a separate WanGP agent workspace, authorized HTTP Gallery downloads are used rather than arbitrary local file reads.

Batching creates separate jobs and does not speed up GPU inference. Native inpainting does not guarantee pixel-identical output outside the selected area. Existing Qwen Lightning/head-swap settings with masks still need a live likeness/quality smoke test on your GPU. Restart Easy Media Generator after updating the code or WanGP tool contracts.

See [the implementation design](docs/face-swap-design.md) for model mapping, validation, and limitations.

## Local Development

```powershell
Copy-Item .env.example .env.local
npm install
npm run dev
```

Open `http://127.0.0.1:3000`. The default `WANGP_CLIENT_MODE=fake` discovers fixture models and creates local outputs without a GPU.

```powershell
npm test
npm run lint
npm run typecheck
npm run build
npm run test:e2e
```

## Connect WanGP

Start WanGP MCP on loopback from its installation directory:

```powershell
python wgp.py --mcp `
	--mcp-transport streamable-http `
	--mcp-host 127.0.0.1 `
	--mcp-port 7866
```

Set the real output directory in `.env.local`:

```env
WANGP_CLIENT_MODE=live
WANGP_MCP_URL=http://127.0.0.1:7866/mcp
WANGP_OUTPUT_ROOT=C:\path\to\WanGP\outputs
WANGP_LORA_ROOT=C:\path\to\WanGP\loras
WANGP_PROFILES_ROOT=C:\path\to\WanGP\profiles
WANGP_LORA_METADATA_ROOT=C:\path\to\WanGP\loras_metadata
WANGP_LORA_CLASSIFIER_OVERRIDES=C:\path\to\EasyMediaGen\data\lora-classifier-overrides.json
```

When `WANGP_PROFILES_ROOT` and `WANGP_LORA_METADATA_ROOT` are omitted, the app derives them as siblings of `WANGP_LORA_ROOT`. The private classifier override path defaults to `data/lora-classifier-overrides.json` in this project.

Restart the app, open Settings, and select **Refresh models**. Unmatched or unavailable allow-listed image models remain disabled. Every video model that WanGP reports as locally available is exposed as a separate Create Video option. WanGP field names are isolated under `lib/wan-gp/adapters`; verify those mappings against the installed WanGP schema.

The client supports MCP API v1, v2, and the current v2.1 contract. For v2/v2.1, installed checkpoints are checked under `WANGP_CKPTS_ROOT`, which defaults to the `ckpts` sibling of `WANGP_LORA_ROOT`. Set this explicitly if your checkpoints live elsewhere. Compact model definitions are supplemented with their advertised `URLs` and `metadata` properties so installed-model detection and generation controls keep working.

To share the browser UI's models and queue, start WanGP with `--mcp-webui`, or enable **Configuration > Agents > Enable MCP with Web UI** and restart. MCP is off by default after upgrading. A standalone `--mcp` process has its own queue and gallery. The client uses asynchronous generation when advertised (`--mcp-async`). Otherwise it submits with a short `timeout_s`, so WanGP hands back the still-running job after two seconds; either way the Jobs page polls it and shows WanGP's phase (loading model, encoding prompt, denoising, decoding), step and, for long videos, sliding window. `WANGP_GENERATION_TIMEOUT_MS` (one hour by default) still bounds a submission call.

Current completed jobs can return Gallery records instead of `generated_files`. The client resolves their authorized paths, including `@outputs`, against `WANGP_OUTPUT_ROOT`. That directory must correspond to the connected agent's output workspace and be accessible to Easy Media Generator; an HTTP MCP connection alone does not mount remote output files. No paths outside the approved output root can be registered.

Each compatible WanGP checkpoint is exposed independently, so versions such as Qwen Image 2.1 and Qwen Image 2511 Edit can remain available at the same time. In **Settings > Dropdown models**, select exactly which checkpoints appear in **Create Image**, **Edit Image**, and **Create Video**. All newly discovered available checkpoints are shown by default until a workflow-specific selection is saved.

### Schema-driven generation controls

Create Image, Edit Image, and Create Video derive supported resolutions, step and guidance bounds, solver choices, scheduler choices, FPS, and duration constraints from the model's schema and defaults. MCP v2/v2.1 uses `wangp_model` actions `capabilities`, `definition`, and `defaults`, including explicitly requested hidden metadata. MCP v1 uses `wangp_get_model_schema`, `wangp_get_default_settings`, and the optional `wangp_get_model` definition.

- Resolution, steps, guidance, and duration are displayed in the main generation settings rail.
- FPS, solver, scheduler, and seed are displayed under **Advanced**.
- Solver and scheduler selectors appear only when WanGP publishes concrete choices for the selected model.
- Labeled WanGP choices retain their display label while submitting the corresponding setting value.
- The server validates every submitted value against the same normalized model contract before calling `wangp_generate`.
- Prompt textareas accept paragraphs; CRLF/LF breaks are joined with spaces before submission so Wan2GP receives one generation prompt even when `multi_prompts_gen_type` is `PG`.

Older or partially serializable WanGP schemas fall back to the app's existing conservative ranges and selected-model defaults. A missing solver or scheduler catalog hides that selector rather than guessing unsupported values. Use **Refresh models** after changing models or WanGP configuration.

### LoRA discovery

Easy Media Generator supports multiple model-aligned LoRAs with individual strengths. MCP v2/v2.1 uses `wangp_model` action `loras` and reads every cursor page. On MCP v1, if WanGP exposes `wangp_list_lora_presets(model_type)`, `wangp_list_loras(model_type)`, or `wangp_get_loras(model_type)`, the app uses the available native tool. Otherwise it reads model-aligned filenames from `WANGP_LORA_ROOT` without changing WanGP source code. The fallback supports this app's Qwen Image, Flux.2 Klein, and LTX-2 families using WanGP's default LoRA subdirectories.

Native WanGP catalogs may expose safe subfolder-relative LoRA identifiers. The local fallback exposes only immediate `.safetensors` and `.sft` filenames. Generation passes validated selections using WanGP's documented `activated_loras` and space-separated `loras_multipliers` settings. See [docs/wan-gp-lora-mcp.md](docs/wan-gp-lora-mcp.md) for behavior and custom-directory limitations.

LoRA, profile, metadata, and private override changes invalidate the discovery cache automatically. **Refresh models** also forces immediate rediscovery.

### Acceleration presets

The LoRA classifier separates high-confidence inference recipes from **Other LoRAs**. It prefers these evidence sources in order:

1. Typed presets returned by a future/native WanGP MCP tool.
2. Exact installed-file matches in trusted WanGP acceleration profiles.
3. Private user overrides.
4. Conservative local metadata and filename evidence.

Only authoritative and high-confidence recipes are promoted to **Acceleration presets**. Uncertain files remain under **Other LoRAs** and may be marked as possible accelerators.

Selecting a preset applies its complete server-owned recipe, including required LoRA order, multipliers, CFG, step count, solver, guidance phases, thresholds, and other allow-listed inference settings. Preset-controlled fields are locked in the UI and enforced again on the server.

Additional character, style, motion, or content LoRAs remain selectable with a preset. The app sends required accelerator LoRAs first, followed by additional LoRAs and their strengths. It rejects manually selecting an accelerator file already owned by a preset.

See [lora-classifier.md](lora-classifier.md) for the investigation, confidence model, implementation details, and test plan.

### Image workflow defaults

- Standard Qwen Image uses its discovered Guidance default and submits CFG explicitly.
- Qwen Lightning/distilled recipes force CFG 1.
- Flux.2 Klein image creation defaults to `1024x1024` and 4 steps. The app applies the verified low-memory profile 4.5 only when the installed WanGP schema or defaults expose `override_profile`; otherwise WanGP retains its configured memory profile. Portrait and landscape options are also available.
- Negative prompts are enabled only when the selected image checkpoint supports them. Klein KV disables the field and omits `negative_prompt` from Create and Edit submissions; standard Klein and other compatible checkpoints retain their negative prompts.
- WanGP control/reference state inherited from its UI is cleared for text-to-image creation.
- Image Edit offers a **Sharpen and Unblur** toggle for Qwen. It defaults the editable prompt to `unblur and upscale`, preserves the prior prompt for restoration when disabled, keeps the current step count, applies only `Qwen-Image-Edit-Unblur-Upscale_20.safetensors` at strength 1, and disallows Face Swap, acceleration presets, and all other LoRAs for that job.
- Face Swap and Sharpen and Unblur accept up to 10 uploaded, dropped, or pasted source images. Each source is submitted as a separate job using the same selected preset, prompt, references, and inference settings. Standard image edits continue to accept one source image.

### Fibo 2.0 generation and editing

Refresh models in Settings after updating WanGP. **Fibo 2.0 Dev** appears in Create Image and Edit Image; **Fibo 2.0 Edit Turbo** appears only in Edit Image and requires a source. Each installed checkpoint remains independently selectable in Settings. Existing custom environment allow-lists must include `fibo2` in `ENABLED_IMAGE_CREATE_MODELS` and `fibo2-edit` in `ENABLED_IMAGE_EDIT_MODELS`.

- WanGP defaults are retained: Dev uses 50 steps and CFG 5 (30-50 steps is a useful starting range); Edit Turbo uses 4 steps, fixed CFG 1, and ignores negative prompts. Start around `1024x1024` or a similar pixel count, on a 16-pixel grid. Establish composition before upscaling; hosted API 4MP guidance is not a local inference preset.
- Both workflows accept up to four ordered input images; an edit source consumes the first slot, leaving three additional references. Refer to them as `<image_1>`, `<image_2>`, etc. The adapter uses WanGP's `I` mode to honor the selected output dimensions, disables background removal and inherited masks/control images, and disables WanGP's second enhancer. This UI exposes reference edits, not masked editing or outpainting.
- **Enhance prompt** drafts model-specific VGL scene JSON through the configured LM Studio-compatible server. For reference edits it returns `structured_caption` plus a concise `edit_instruction`. It uses concrete visible details, semantic placement, materials, lighting, camera and style rather than quality-adjective stacks. Requested lettering goes verbatim in `text_render`, with placement and typography. This is a local drafting route, not a call to BRIA's Gemini-backed `bria-vgl` converter.
- Fibo forms start with an empty negative prompt rather than the generic preset that excludes text, so requested lettering is not contradicted by default. Edit Turbo's negative prompt field is disabled.
- Inspect and edit the resulting JSON for invented objects, changed composition and missing essential details before submitting. Valid scene JSON and plain text are both accepted; simple edits can stay short, e.g. `The jacket is dark green.` Avoid exhaustive preservation lists. Malformed JSON and oversized enhancer responses fail explicitly rather than being silently truncated.
- Set a fixed seed under Advanced and change one attribute at a time; vary seeds once the scene is right. Reuse settings keeps the submitted prompt and explicit seed in the in-memory job request. Save the JSON and seed separately with the exact checkpoint, quantization, steps, CFG, dimensions and WanGP version for durable comparisons: job/request history does not survive an app restart, and a random seed is resolved by WanGP rather than recorded by this app. The same seed alone is not reproducibility across implementations.
- Proofread lettering and check identity, fine details and backgrounds after edits. Preservation is not a pixel-perfect guarantee.

References: [WanGP Fibo contract and defaults](https://github.com/deepbeepmeep/WanGP/tree/main/models/fibo2), [BRIA best practices](https://docs.bria.ai/image-generation-best-practices), [Fibo Dev model card](https://huggingface.co/briaai/Fibo-2.0-dev), [Diffusers Fibo 2.0](https://huggingface.co/docs/diffusers/main/en/api/pipelines/bria_fibo2), and [ComfyUI reference workflow](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_fibo2_edit_dev_pe.json).

### Job setting reuse

Completed, failed, and cancelled jobs provide **Reuse settings** on the Jobs page. It reopens the matching Create Image, Edit Image, or Create Video form with the saved prompt, model, generation controls, LoRAs, preset, and available source/reference uploads restored. If the saved model is no longer available, the form keeps the reusable values but requires another model before submission.

Job request snapshots and upload handles are stored in memory, so setting reuse is available only until the app restarts or the finished job is cleared. Retry remains available for failed and cancelled jobs and immediately resubmits the saved request.

### Image sequences

Create Image has two modes. **Single image** is unchanged and is always where the form opens, including when reusing a job. **Image sequence** turns one concept into an ordered set of stills:

1. Enter a **Concept**, choose **Images in sequence** (2–10, default 4, never more than `MAX_QUEUED_JOBS`), and click **Draft prompts**. LM Studio writes every frame in one completion for the selected checkpoint, repeating the subject, setting, camera and light in each standalone prompt while the action advances in order. Fibo frames come back as editable scene JSON (reference-conditioned caption JSON when references are attached).
2. Review the numbered prompts: edit any of them, or move them up and down. Changing the concept, image count, model or references marks the draft stale until you draft again; changing LoRAs, strengths or sampling settings does not. **Draft again** asks before discarding your edits and keeps the previous draft if it fails.
3. **Generate N images** is the approval. The server revalidates the whole set (blank, over-length, duplicate or malformed Fibo frames reject it, naming the frame), prepares every frame against one model and reference snapshot, then queues them together or not at all. Each frame is an ordinary single-image job with `count: 1`, and its output count is pinned to one even when the model's saved default is higher.
4. Jobs opens on the sequence (`/jobs?batch=<id>`), showing completed frames out of the total and each frame with its prompt, status, output link, and the usual cancel, retry and reuse controls.

Frames render strictly in order, at most one per sequence at a time, while unrelated jobs can still use any spare `MAX_ACTIVE_GENERATION_JOBS` slot. A failed or cancelled frame does not stop the others and can be retried on its own. If WanGP stops answering mid-frame, so that the frame's state is unknown, the remaining frames are cancelled and their queue places released; check the WanGP queue before retrying the affected frames. A sequence is cleared from Jobs only once all its frames have finished, and a resent approval with the same submission ID returns the original sequence rather than queueing it twice.

An explicit seed is copied to every frame; a blank seed keeps WanGP's default. Shared descriptions, references on supported checkpoints, and a character or product LoRA all help continuity, but exact identity across independently rendered frames depends on the checkpoint.

Use **Insert character** beside the Concept to drop one or more saved characters into it; each one's linked LoRAs are added to the LoRA list when the selected model has them. Choose a saved **Location** beside the image count to have the planner pick one of its viewpoints for each frame (shown as a tag on the frame). For prose checkpoints the chosen viewpoint's framing line, the base description and its extra detail lead each frame's prompt word for word, and the planner fills any `{blank}` per frame; for Fibo the planner folds that text into the scene JSON. Choosing a location also adds its linked LoRAs and, when they fit, switches on its shared reference images. A sequence sends one reference set to every frame, so viewpoint-only images are not used there.

### Locations and objects

**Settings → Locations & objects** keeps up to 24 reusable places and things, such as a bedroom trained as a LoRA. Each has a name, a type (location or object), and a **base description** that should include the LoRA trigger word, for example `[DEBedr3f] The bedroom has muted blue-gray walls...`.

- **Viewpoints** are optional named camera positions (up to 12), each with a **framing line** and **extra detail**. Inserting a viewpoint produces *framing line → base description → extra detail*. **Add 3×3 room grid** creates Wide/Medium/Close × Left/Center/Right, and **Paste shot table** imports rows of `shot, framing line, extra detail` from a spreadsheet (tab-separated) or a Markdown table.
- Write `{focal point}` (any name in braces) for a blank you fill in when inserting; a pasted `[focal point]` with a space becomes one, while a trigger such as `[DEBedr3f]` is kept as written.
- **Linked LoRAs** are offered when you insert the location, matched against the selected model's catalog by exact identifier or by file name.
- **Reference images**: up to 4 shared images, plus up to 2 per saved viewpoint that are sent only with that viewpoint. They go to WanGP after any character images and before uploads.

On Create Image and Edit Image, **Insert location** picks the location and viewpoint, fills any blanks, previews the text, and can add the linked LoRAs and attach the reference images in one step. The Reference images panel also has a switch per location, with a choice of which viewpoint's images join the shared ones. Locations are not offered for Face swap.

### Video workflow controls

- **Model discovery** lists every locally available MCP video model by its exact `model_type`; it is not restricted by an application video allow-list. `DEFAULT_VIDEO_MODEL` may name an exact model type and defaults to `minimax_h3_fl2va_pruned_pdd`. The legacy `ltx-2` value preserves the saved preferred LTX checkpoint when available.
- **Text or image input** follows model capabilities. Text-to-video models can submit without an image. Start and end pickers are enabled only when the selected model advertises those frame inputs, and a start image is required only when text-to-video is unavailable.
- **Duration** uses the selected model's discovered minimum, maximum, increment, and default, falling back to 1–20 seconds with a 15-second default. Frame-based models receive an aligned frame count; seconds-based models receive `duration_seconds`.
- **Frames per second** uses the discovered model range under **Advanced** and maps to WanGP's available `force_fps`, `fps`, or `frame_rate` setting.
- **Start image / source strength** appears only when the selected model publishes a compatible strength setting, such as `input_video_strength`, `source_strength`, or `denoising_strength`.
- **Steps** and **Guidance (CFG)** use discovered model bounds when published. Steps map to `num_inference_steps`; guidance maps to `guidance_scale` or `cfg_scale`.

### Prompt enhancement

Every prompt box on Create Image, Edit Image, and Create Video carries an **Enhance prompt** button. It sends the current prompt to a local language model — LM Studio (or any OpenAI-compatible server), or WanGP's own engine (below) — replaces the prompt with the rewrite, and offers **Undo** to put the original back. With LM Studio, the button is hidden entirely until a server is named:

```env
LM_STUDIO_BASE_URL=http://127.0.0.1:1234/v1
# Optional fallback; Settings overrides it. Empty asks LM Studio which model is loaded.
LM_STUDIO_MODEL=
LM_STUDIO_MAX_TOKENS=8000
LM_STUDIO_TIMEOUT_MS=240000
```

Pick the model under **Settings → Prompt enhancer model**. The dropdown lists every chat model LM Studio has downloaded (embedding models are left out), marked vision or text only and whether it is loaded right now; **Refresh list** re-reads it after you download another. The choice is saved in `data/app-preferences.json` and takes effect on the next enhancement, with no restart. **Automatic** uses whichever model LM Studio currently has loaded. `LM_STUDIO_MODEL` applies only until a choice is saved in Settings.

Nothing leaves the machine: the rewrite is another local model call, and the prompt is never logged.

The rewrite is written for the checkpoint that will render it, because the families disagree about what a good prompt is. FLUX and Krea have no dependable negative prompt, so exclusions are rewritten as the thing to render instead; Qwen is literal about structure and quoted lettering; Wan wants motion plus camera and little else; LTX wants one flowing present-tense paragraph and writes its own soundtrack from it. MiniMax H3 takes a labelled envelope rather than prose, so an H3 rewrite comes back as its published `integrated_multimodal_description` / `overall_soundscape` / `non_diegetic_music` structure with the alignment line that says where each supplied keyframe lands in time. Speech is tagged the way H3's guide requires, since an untagged quotation inside that format is description rather than a line to perform. An unrecognised checkpoint gets no family guidance at all — a prompt written for one model and rendered by another is worse than a neutral one.

A reasoning model spends `LM_STUDIO_MAX_TOKENS` on thinking before it emits any content, so a budget that looks generous for the answer can still truncate it. Response format is negotiated once per process down `json_schema` → `json_object` → plain text; LM Studio accepts the first and last and refuses the middle one.

#### WanGP's own engine

Instead of LM Studio, prompts can be rewritten by WanGP's own language models — the ones behind Deepy and its prompt enhancer (Qwen4 35B-A3B, Qwen3.8 27B/9B, Inkling 2 Mini and others). They reuse the weights WanGP already downloaded and run on WanGP's single-GPU harness (expert placement by usage, speculative decoding, CUDA graphs), which is typically several times faster than LM Studio on the same card. Choose **WanGP's engine** under **Settings → Prompt enhancer**, then pick the model; the choice is saved in `data/app-preferences.json` and overrides `PROMPT_ENHANCER_ENGINE` and `WANGP_LLM_ENGINE`.

```env
PROMPT_ENHANCER_ENGINE=wangp
WANGP_LLM_APP_DIR=C:\pinokio\api\wan.git\app
WANGP_LLM_ENGINE=qwen4_35b_a3b
```

Prerequisites: WanGP installed on this machine, and the model downloaded once in WanGP (**Configuration → Deepy / Prompt Enhancer**); otherwise the first load downloads it. Qwen4 loads its `gguf_iq4_xs` build unless `WANGP_LLM_QUANTIZATION` names another, because WanGP's own setting may name a Qwen3.8 file Qwen4 does not ship.

How it runs: [`wangp-llm-server/`](wangp-llm-server/) is a small Python server that imports WanGP's own modules and serves an OpenAI-compatible API on `127.0.0.1:7868`. EasyMediaGen starts it with WanGP's venv Python on the first rewrite (a cold load reads 10-20 GB and takes from tens of seconds to a few minutes; the first answer after that spends a few more seconds warming up), or ahead of time with **Load** in Settings. It is spawned detached, so restarting EasyMediaGen keeps a loaded model, and it exits by itself after `WANGP_LLM_IDLE_EXIT_SECONDS` unused. Ending the process is its unload: it is stopped before every render and mask suggestion, and LM Studio is emptied before it loads, since two planning-sized models do not fit on one card. While a rewrite runs on it, renders wait, and a rewrite requested during a render is refused as busy. The Enhance and Draft buttons show what it is doing (loading, reading the prompt, tokens per second) for anything slower than a second.

The engine has no grammar-constrained output, so replies are requested as `json_object`, unwrapped from fences and `<think>` blocks, repaired where a key lost its quotes or a comma trails, and asked for once more when still malformed (never after a timeout or a reply cut short by `WANGP_LLM_MAX_TOKENS`). Pictures go through WanGP's vision path, which answers greedily without thinking; if it fails, the rewrite falls back to text alone. `WANGP_LLM_THINKING_BUDGET` gives text rewrites a thinking budget, off by default.

The server reaches into WanGP's internals rather than a published API, so a WanGP update can break it. A failed load shows its Python error in Settings and in the log (`%TEMP%\easy-media-wangp-llm.log` by default); switch back to LM Studio while it is fixed. Run `wangp-llm-server\Start-WanGP-LLM-Server.cmd` to watch it load by hand, and `python -m unittest discover -s wangp-llm-server/tests` to check its HTTP contract without WanGP or a GPU. [`wangp-slm-use.md`](wangp-slm-use.md) covers the design and what to compare after a WanGP update.

#### Freeing the GPU before a render

Enhancement and generation want the same card, and LM Studio keeps its model resident long after a rewrite finishes — its default idle TTL is an hour — so the next WanGP render can find no VRAM and fail with an out-of-memory hint. Every job therefore evicts the language model immediately before it is submitted, using LM Studio's `lms` CLI, which is the only interface that exposes unloading.

It runs at submission rather than at queue time, because a queued job may wait minutes and the VRAM has to be free at the moment WanGP loads its checkpoint. It is skipped entirely when nothing is resident, so no process is spawned when LM Studio is closed. It can never fail a job: an unreachable server, a missing CLI or a failing one are logged and the render is attempted anyway.

```env
LM_STUDIO_UNLOAD_BEFORE_GENERATION=true
# LM Studio puts `lms` on PATH; override for unusual installs.
LM_STUDIO_CLI_PATH=lms
LM_STUDIO_CLI_TIMEOUT_MS=60000
```

Set `LM_STUDIO_UNLOAD_BEFORE_GENERATION=false` on a machine with headroom for both, or one where the language model runs on different hardware. LM Studio reloads the model on the next enhancement by itself. The same setting governs WanGP's own engine, which is ended before every render whichever engine is selected, since switching engines can leave it loaded.

The same setting marks the GPU as shared for **Image sequence** drafting (always, when WanGP's engine is selected). A draft holds the GPU for its language-model completion: renders wait until it finishes, enhancements started meanwhile are deferred, and a draft requested while a render, mask suggestion or enhancement is already running is refused as busy. Enhancement and drafting share one rate-limit budget.

### Local application settings

The Settings page stores an editable default character prompt, and the saved locations and objects, in `data/app-preferences.json`; their reference images live in `data/character-references/` and `data/location-references/`. The Create Image page can insert it at the current cursor without replacing unrelated prompt text. These files and `data/lora-classifier-overrides.json` are private runtime data and are excluded from Git.

## Private Production Deployment

```powershell
npm ci
npm run build
npm start
```

On Windows, double-click `run-easy-media-generator.bat` to install missing dependencies, build the current source, and start the production server. Keep its console window open while using the app; press `Ctrl+C` to stop it.

The `start` script binds to `127.0.0.1`. Do not add router port forwarding or bind the web app or MCP endpoint to `0.0.0.0`.

The Tailscale CLI installed on this host supports:

```powershell
tailscale serve --bg 3000
tailscale serve status
```

Serve publishes private HTTPS to the tailnet. Do not run `tailscale funnel`. Restrict the server with Tailscale grants/ACLs to the intended identity or devices; a useful server tag is `tag:wan-media-server`. Test from one approved and one unapproved identity after policy changes.

For unattended Windows operation, run `npm start` from Task Scheduler at sign-in or through the service manager already used on the host. Set this repository as the working directory. WanGP starts separately with its loopback MCP arguments.

## Security Model

- Browsers call only Next.js routes and never receive the MCP URL.
- Uploads are size limited, signature checked, decoded, and assigned opaque IDs.
- Output URLs resolve opaque in-memory IDs and cannot select filesystem paths.
- Original media is streamed with HTTP range and attachment download support.
- Jobs and handles are intentionally lost on restart; WanGP output files remain.
- Model-aligned LoRA filenames and preset IDs are validated server-side; browsers cannot submit arbitrary WanGP settings.
- Classifier profile and metadata reads are constrained to configured local roots, and absolute paths are not exposed to browsers.
- Tailscale Serve is the primary access boundary. Keep inbound access to ports 3000 and 7866 blocked because both processes use loopback.

## Current Limitations

- Restarting clears jobs, reusable job settings, upload handles, and current-session output handles. The saved character prompt and model preferences persist locally.
- Outputs shows current-session media; filesystem rediscovery is not enabled because older files lack trusted prompt/model metadata.
- Acceleration classification is profile-first and intentionally conservative. Ambiguous LoRAs remain unclassified unless a private override is supplied.
- The current WanGP MCP server may not expose LoRA discovery or typed acceleration recipes, so local filesystem/profile access is required for full catalog classification.
- Preset compatibility is enforced per selected model and workflow; incompatible acceleration recipes are not shown.
- Local passcode settings are reserved for a later authentication increment and should remain disabled until middleware is configured.

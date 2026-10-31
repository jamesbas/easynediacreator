# Face-swap batches and masks

## Scope and implementation order

1. Extend the existing edit workflow with a **Batch face swap** tab (maximum 10 uploaded sources). Each source creates its own queued job using one shared identity reference.
2. Add an optional, independent manual mask for every source, including single-image swaps and existing image outputs.
3. Add text-driven automatic mask suggestions. Suggestions must be previewed and saved before they are used; the brush editor can correct them.

Face swapping is available only for Qwen Image Edit 2511 and Krea 2 Turbo Identity Edit v2. Fibo and other checkpoints remain available for ordinary editing. Qwen keeps the existing Lightning/head-swap recipe; Krea uses its checkpoint's built-in identity component without additional selected LoRAs or acceleration presets.

## Model contract

- Determine eligibility from the actual checkpoint identifier/architecture and name, not its workflow-family key.
- Validate eligibility, source presence, exactly one identity reference, and absence of extra LoRAs on the server.
- An unmasked swap retains the current ordered source/reference behavior.
- A masked swap uses image inpainting (`image_mode: 2`), the source as `image_guide`, the mask as `image_mask`, and the identity image as a separate reference. Use the model's declared `inpaint_video_prompt_type`, including reference mode, rather than inventing control flags.
- Require an advertised inpainting contract. Unsupported installations reject masked requests explicitly; they never silently generate an unmasked swap.
- Keep Qwen's four-step recipe and Krea's discovered defaults. Do not apply Qwen's Lightning solver, prompt trigger, or selected LoRAs to Krea.
- Snapshot form values before enabling the submitting/disabled fieldset. Otherwise browser FormData drops negative prompt, resolution, seed, and selected LoRAs while uploads are in progress.

## Manual mask

- A client-side canvas editor provides paint, erase, adjustable brush size, zoom, undo, clear, and save/remove.
- Store a black-and-white PNG at the source's orientation-corrected dimensions. White selects the replacement area.
- Limit the canvas preview's working resolution; export at the source dimensions.
- Bind every uploaded mask to its exact source upload/output ID. Validate decoded dimensions, supported input format, size, and a nonempty selected area before storing or submitting.
- Batch masks are keyed by source, not by array position. Removing a source cannot shift its mask onto another image.
- Mask IDs remain in each job's request snapshot for settings reuse and retries. Registries, including uploads, remain session-scoped as in the existing app.
- Native inpainting is not a promise of pixel-identical output outside the mask. No additional post-generation compositing is introduced.

## Automatic suggestions

- Discover the connected MCP `wangp_toolbox` actions and the `create_mask`/`add_to_gallery` schemas before enabling suggestions.
- Resolve source paths only from local upload/output registries. Register the authorized source in WanGP's gallery, then invoke `create_mask` with text keywords.
- Read returned mask files only inside the configured output root. If the toolbox saves into a separate agent workspace, use an authorized Gallery HTTP download from the configured MCP origin instead. Validate size and decoded content before copying into the app's mask storage; never read an arbitrary returned local path.
- Serialize suggestions with local generation GPU work, and reuse the existing LM Studio eviction hook. Bound MCP calls with the configured generation timeout.
- Return explicit unsupported-tool, missing-source, empty-mask, generation, and filesystem errors to the UI.
- Fake mode produces a deterministic illustrative mask, labeled as a fixture rather than a real face detection.
- SAM3 weights may be downloaded by WanGP. Text descriptions can select the wrong face or multiple faces, so preview/correction is required.

## Validation and acceptance

- Test exact checkpoint eligibility and rejection of Fibo, older Krea, and non-2511 Qwen swaps.
- Test batch per-source requests and partial-submission behavior, shared references, and Krea's absence of extra LoRAs.
- Test native source/mask/reference mapping, source-bound mask validation, empty masks, dimension mismatches, and orientation.
- Test MCP action discovery, successful suggestions, unsupported versions, and error propagation.
- Test canvas painting, erasing, undo, zoom, suggestion review, and distinct masks in a batch.
- Run typecheck, focused Vitest tests, lint, production build, and focused browser workflows.
- Live GPU quality and the installed Qwen head-swap/inpainting combination require a real WanGP smoke test; fake tests verify contracts and UI behavior, not likeness.

## Limits

Batching does not add GPU parallelism or durable job recovery after an app restart. Masks are optional. Automated selection is a suggestion, not an unattended guarantee. Deployment and infrastructure are outside this change.

## Verification

- Production build, TypeScript checks, and lint pass.
- Full regression suite: 249 passing tests, with the existing 17 live/manual tests skipped. Additional focused tests cover the ten-source cap and masks on existing image outputs.
- Browser checks pass for the existing Qwen batch flow, independent manual/automatic Krea batch masks, and single-image Qwen touch masking at a 390px viewport without horizontal overflow.
- A regression check submits six independently masked Qwen sources through the real job endpoint in fake mode and verifies negative prompt, resolution, seed, and per-source mask IDs in each accepted job.
- The configured live WanGP server advertises the expected `create_mask`, `add_to_gallery`, and authorized download schemas, plus `VAG` inpainting for both eligible checkpoints.
- No real face images were generated or inspected. GPU likeness/quality, especially the Qwen Lightning/head-swap recipe with inpainting, remains a live smoke-test requirement.

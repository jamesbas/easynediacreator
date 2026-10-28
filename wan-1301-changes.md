# Wan2GP 13.01 MCP Server Changes

This document records the WanGP MCP contract observed and verified on September 14, 2026 against reported server version `1.30.0` (Wan2GP 13.01). It explains why Easy Media Generator reported **Connected** with **0 workflow mappings**, and separates confirmed protocol behavior from installation-specific observations.

## Investigation method

The endpoint was inspected read-only with `@modelcontextprotocol/sdk`:

1. Connected with `StreamableHTTPClientTransport` and read the negotiated server version.
2. Listed tools and inspected every advertised input schema.
3. Used the new progressive discovery pattern (omit `action` for an action list, pass `arguments: null` for a contract).
4. Executed only read-only actions: model search, capabilities, definition, defaults, LoRA listing, and IO root discovery.
5. Cross-checked observations against the official [WanGP API documentation](https://github.com/deepbeepmeep/Wan2GP/blob/main/docs/API.md).

No generation, cancellation, upload, post-processing, or other mutating operation was executed.

## Root cause

WanGP now serves **MCP API v2 by default**. V2 replaces the previous granular tools with nine consolidated toolboxes that use deferred action contracts. Every discovery tool Easy Media Generator called was removed, so `ping` still succeeded while model discovery returned nothing.

Removed tools that the app depended on:

- `wangp_list_models`
- `wangp_get_model_metadata`
- `wangp_get_model_schema`
- `wangp_get_default_settings`
- `wangp_get_model_availability`
- `wangp_list_loras`
- `wangp_get_job`
- `wangp_cancel_job`

## Current tool surface

The server now advertises exactly nine tools:

| Tool | Purpose |
| --- | --- |
| `wangp_models` | Model search and speciality discovery |
| `wangp_model` | One model's capabilities, definition, defaults, saved settings, LoRAs |
| `wangp_deepy_templates` | Deepy recipes and merged template settings |
| `wangp_list_gallery` | Gallery inventory and live selections |
| `wangp_io` | Authorized filesystem navigation, search, and text editing |
| `wangp_toolbox` | Media inspection and transformation utilities |
| `wangp_generate` | Generation |
| `wangp_postprocess` | Post-processing treatments |
| `wangp_session` | Job tracking, cancellation, notifications, Gallery transfers |

### Progressive discovery

Every toolbox follows the same three-step contract:

- omit `action` and `arguments` to list available actions;
- pass `action` with `arguments: null` to read that action's parameter contract;
- pass an `arguments` object to execute. `{}` executes with defaults.

Supplying `arguments` without an `action` is rejected. `wangp_model` additionally requires `model_type`, and `wangp_postprocess` requires `media`. V2 also rejects unknown top-level tool parameters instead of ignoring them.

## Capability mapping

| Historical tool | Current call |
| --- | --- |
| `wangp_list_models`, `wangp_search_models` | `wangp_models` action `search` |
| `wangp_get_model_schema` | `wangp_model` action `capabilities` |
| `wangp_get_model` (definition) | `wangp_model` action `definition` |
| `wangp_get_default_settings` | `wangp_model` action `defaults` |
| `wangp_model_settings` | `wangp_model` action `saved_settings` |
| `wangp_list_loras` | `wangp_model` action `loras` |
| `wangp_generate` | `wangp_generate(settings=...)` (originally action `generate`; see October 2026 update) |
| `wangp_get_job` | `wangp_session` action `get_job` |
| `wangp_cancel_job` | `wangp_session` action `cancel_job` |
| `wangp_get_model_availability` | **No replacement** |

## Breaking changes in detail

### 1. Model records changed shape

`wangp_models` action `search` returns records whose `capabilities` is now a **flat array of strings** rather than an object of booleans, and whose `media_inputs` uses **arrays of role names** rather than nested booleans:

```json
{
  "model_type": "krea2_raw_edit",
  "capabilities": ["text_to_image", "image_to_image", "reference_images", "lora"],
  "media_inputs": { "image": ["reference", "multiple_references", "background", "mask"] }
}
```

The previous nested form was:

```json
{
  "capabilities": { "text_to_image": true, "reference_images": true },
  "media_inputs": { "image": { "reference": true, "mask": true } }
}
```

Clients that read `media_inputs.image.start === true` silently lose every media role.

Search records also add `accelerated` (`native`, `profiles`, or `none`) and optional `specialities`.

### 2. Cursor pagination replaced offset pagination

V2 collections use `limit` (default 20, maximum 100) with an opaque `cursor`. Results report `count`, `has_more`, and `next_cursor`, plus a ready-to-send `next_call` recipe. The previous `offset` parameter is gone. Cursors expire after ten minutes and are evicted after newer searches.

This applies to model search and to the LoRA listing, so a single call returns only a partial catalog.

### 3. Availability is no longer exposed

There is no availability action, and search is **not** filtered by local availability. On the inspected installation, `main_output: "video"` returned **133 models**, including models that are not downloaded.

Because Easy Media Generator disabled anything not reported `available`, this alone kept every workflow mapping empty.

### 4. Asynchronous generation is disabled by default

The `generate` contract now declares:

```json
{ "wait": { "type": "boolean", "default": true, "const": true } }
```

with the description "Asynchronous execution is disabled; wait=false is rejected before submission."

V2 defaults to `wait=true` and rejects `wait=false` unless WanGP is launched with `--mcp-async`. The app's submit-then-poll flow therefore fails at submission. `timeout_s` bounds the wait without cancelling the job, and `event_limit` controls returned events.

### 5. Model capabilities and definition were split

`wangp_model` action `capabilities` returns a compact `{ metadata, input_guidance, prompt_guidance }` record **without** `setting_values`. The full declarations the app uses for generation controls — `setting_values`, `sample_solvers`, `guidance_max_phases`, `resolutions_categories`, frame limits — are only in action `definition`.

## Availability without an MCP tool

Because MCP no longer reports availability, availability must be derived locally from the WanGP installation.

A model definition lists its checkpoints in `URLs`. Two forms occur:

- a real download URL, whose basename is the checkpoint filename;
- a **model-type reference** to another model whose `URLs` must be resolved instead.

For example `krea2_turbo_edit` declares `URLs: ["krea2_turbo"]`, and `krea2_turbo` declares the actual `Krea2Turbo_*.safetensors` files.

A model counts as installed when at least one resolved checkpoint basename exists under the WanGP `ckpts` folder. Any quantization variant satisfies this, matching WanGP's own behavior. Verified against the inspected installation:

| Model | Result |
| --- | --- |
| `qwen_image_edit_plus2_20B` | installed |
| `flux2_klein_9b` | installed |
| `krea2_turbo_edit` | installed through its `krea2_turbo` reference |
| `ltx2_22B_distilled_1_1` | installed |
| `minimax_h3_fl2va_pruned` | installed |
| `alpha`, `bernini` | not installed |

`wangp_io` cannot substitute for this: its authorized roots exposed only the `outputs` folder.

## Unchanged behavior

- Streamable HTTP transport and the `/mcp` endpoint are unchanged.
- Generation still consumes ordinary WanGP settings objects containing `model_type`.
- `activated_loras` with space-separated `loras_multipliers` is unchanged.
- LoRA identifiers remain subfolder-relative and usable directly.
- Job state, cancellation, and results still exist, now under `wangp_session`.

## Compatibility options

WanGP still supports the previous contract with `--mcp-api-version 1`:

```bash
python wgp.py --mcp --mcp-api-version 1
```

Asynchronous generation, which restores live progress and cancellation, is enabled with:

```bash
python wgp.py --mcp --mcp-async
```

Easy Media Generator does not require either flag. It detects the served contract and adapts, using async submission when the server allows it and synchronous generation when it does not.

## October 2026 update: compact search and flat generation settings

Verified on October 6, 2026 against the same reported server version `1.30.0`. A later WanGP build changed two v2 contracts without changing the version string, which broke model discovery ("Model discovery failed" with `family` and `output` reported as undefined).

### Search rows are compact

`wangp_models` action `search` now returns only identity fields:

```json
{ "model_type": "flux2_klein_9b", "name": "Flux 2 Klein 9B", "accelerated": "native" }
```

`family`, `main_output`, `inputs`, `finetune`, `capabilities`, and `media_inputs` are only in `wangp_model` action `capabilities` (under `metadata`). `main_output` filtering still works. A bare `wangp_models(query=...)` shortcut was also added for name search.

Easy Media Generator now completes each compact row from that model's `capabilities` (cached per model and reused by later metadata reads), and skips a single model whose declaration cannot be parsed instead of failing all discovery.

### Generation takes a flat `settings` object

`wangp_generate` no longer uses progressive discovery. Its input schema is:

```json
{ "settings": { "model_type": "...", "prompt": "...", "...": "..." }, "wait": true, "timeout_s": null, "event_limit": 0 }
```

`settings` may also be a list for a batch. Unknown top-level parameters are rejected, so the former `{ "action": "generate", "arguments": { "source": ... } }` call fails with "settings is required", and `arguments: null` no longer returns a contract. Whether `wait=false` is allowed is now read from the tool's own `inputSchema` (`wait.const === true` without `--mcp-async`).

Easy Media Generator detects the `settings` property on the advertised tool and uses the flat form, falling back to the earlier `action`/`arguments.source` form for older v2 servers. At that inspection, `wangp_session` `get_job`/`cancel_job` and `wangp_model` `definition`/`defaults`/`loras` were unchanged.

## October 22, 2026 update: MCP v2.1 compact declarations and jobs

The updated [API documentation](https://github.com/deepbeepmeep/WanGP/blob/main/docs/API.md) makes v2.1 the default. The running server still identifies itself as `1.30.0`, so compatibility is determined from schemas and response fields, not that version string. Read-only inspection found twelve tools, including `mcp_resource`, `wangp_validate`, `wangp_templates`, and `wangp_workspace`.

### Installed models disappeared because declarations are now hidden

An unqualified `wangp_model` action `definition` now returns an agent-oriented projection. Checkpoint `URLs` and full `metadata` are omitted and named in `other_declarations`. This broke the app's local checkpoint matching: every installed model looked missing, and video models were filtered out before workflow discovery.

Request each advertised hidden declaration explicitly:

```json
{ "model_type": "flux2_klein_9b", "action": "definition", "arguments": { "property": "URLs" } }
```

The response is `{ "URLs": [...] }`; an inherited model can instead return `{ "URLs": "krea2_turbo" }`. The corresponding `property: "metadata"` response includes full media flags and `setting_values`. `detail: "full"` changes help text only; it does **not** restore these hidden declarations.

The app now supplements and shares each model definition with these properties only when advertised, preserving older full definitions. A failed declaration read is reported as indeterminate (`partial`) instead of falsely claiming the checkpoint is missing, without hiding other models. Retrying discovery retries these failed definitions.

### Progress no longer requires events

Current `get_job` defaults to `event_limit=0` and reports the latest top-level `progress`. The app reads that object, derives phase progress from `current_step`/`total_steps` when known, and still accepts legacy progress events. A receipt marked `unknown_after_restart` becomes an explicit failed/uncertain outcome rather than polling forever or automatically resubmitting.

### Completed jobs may omit generated filenames

Completed snapshots carry `status: "done"`, `"error"`, or `"interrupted"` and can omit `generated_files` when `result.gallery_items` identifies every output. The app now accepts Gallery paths directly, resolves media-ID-only entries through `wangp_session` action `create_file_download`, and maps authorized `@outputs` paths to the configured local `WANGP_OUTPUT_ROOT`. Resolution failures propagate instead of producing a successful empty gallery. Existing generated-file results remain supported, and explicit failed results are not treated as successful merely because partial files exist.

The output root must still match the connected workspace and be accessible locally. The app does not silently download or remount remote media.

### Web UI server behavior

MCP is disabled by default in the web UI after upgrading. Enable **Configuration > Agents > Enable MCP with Web UI** and restart, or launch with `--mcp-webui`. This shares the UI's loaded models and queue, and always permits async jobs. Standalone `--mcp` keeps a separate queue/gallery and can still require synchronous calls. The app honors the advertised `wait` schema in either case.

Validation uses mocked regressions for property retrieval, inherited checkpoints, compact outputs, progress, cancellation/interruption, and uncertain receipts, plus an opt-in live discovery/capability check. Live inspection never submits generation or modifies the queue.

---

> Applies to: Easy Media Generator's WanGP MCP client. Observations were taken from one installation; model inventories and installed checkpoints vary per machine.

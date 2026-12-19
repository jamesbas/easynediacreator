# Using WanGP's language-model engine from another project

How StoryForgeAI runs its planning calls on WanGP's built-in language model engine instead of LM Studio, and what you need to do the same in another project.

The working code is in the StoryForgeAI repository. You can copy it as is:

| What | Where (in `C:\Code\StoryForgeAI`) | Reusable as is? |
|---|---|---|
| The server (Python) | `wangp-llm-server\` (`protocol.py`, `engine.py`, `wangp_llm_server.py`) | Yes. It has no StoryForge dependencies. |
| Its unit tests | `wangp-llm-server\tests\test_wangp_llm_server.py` | Yes. They need no GPU. |
| Manual launcher | `wangp-llm-server\Start-WanGP-LLM-Server.cmd` | Yes |
| Process manager (TypeScript) | `lib\services\wangp-llm-service.ts` | Adapt it: it reads StoryForge's `config`. |
| GPU hand-off between engines | `lib\services\llm-runtime-service.ts` | A pattern to follow |
| Calling it and recovering JSON | `lib\agents\llm\provider.ts` (`extractJsonObject`, `repairJson`) | The JSON helpers are pure functions you can copy. |
| Live tokens/s meter | `components\shared\llm-throughput-meter.tsx`, `app\api\llm\throughput\route.ts` | A pattern to follow |
| Full design notes | `docs\architecture.md`, section 3.5a | Reference |

---

## 1. What it is, and why bother

WanGP (Wan2GP, `C:\pinokio\api\wan.git\app`) ships its own local language models, the ones behind **Deepy** and its **prompt enhancer**: Qwen4 35B-A3B, Qwen3.8 27B/9B, Inkling 2 Mini and others. It runs them on a custom harness built for a single consumer GPU.

**Measured on an RTX 5070 Ti (16 GB), Qwen4 35B-A3B, IQ4_XS experts:**

| | Writing speed | Reading a 7K-token prompt |
|---|---|---|
| LM Studio, as configured | ~35 tok/s | ~710 tok/s |
| LM Studio, offload settings tuned | ~71 tok/s | ~800 tok/s |
| **WanGP engine** | **130–170 tok/s**, and 200–350 on predictable JSON | **3,500–4,700 tok/s** |

**Why it's faster, with the same weights:**

1. **It places experts by how often they're used, not layer by layer.** llama.cpp (which LM Studio uses) can only put whole layers' experts on the GPU or the CPU, and the CPU ones run at RAM speed for every token. WanGP keeps the most-used experts from *every* layer on the GPU (about 5,800 of 10,240, 9.7 GB) and streams the rest from pinned RAM.
2. **Speculative decoding (DFlash2).** A 0.5 GB draft model proposes 3–7 tokens, and the large model verifies them in one pass.
3. **CUDA graphs.** Each token's hundreds of GPU kernels are replayed as one graph.
4. **Kernels written for the model and the card.** These include an sm120 attention path for RTX 50-series cards and FP8 dense layers.
5. **Quantized KV cache.** It is Q4, with an INT8 sink and the last 1,024 tokens kept exact.
6. **WanGP's own VRAM and RAM allocator.** It's mandatory: without it the same model ran at 28 tok/s.

**Other benefits:** you don't need a separate LM Studio install, and you avoid a second copy of a 20–30 GB model, because the weights WanGP already downloaded are reused.

**What you give up:**

| Limitation | Consequence |
|---|---|
| WanGP has **no published API** for its LLM | The server imports WanGP internals, so a WanGP update can break it (see §9). |
| **No grammar-constrained output** (no `json_schema`) | You must validate, repair and retry JSON yourself (see §6). |
| **Images go through a separate path** | One question per call, greedy, no thinking, about 11–13 s per image (§6.5). |
| **One model per process**, one request at a time | Serialize your calls. |
| Shares the GPU with WanGP rendering | The process must end before renders (see §5). |

---

## 2. Architecture

```
your app ──HTTP (OpenAI chat completions)──▶ wangp_llm_server.py  (WanGP's venv Python, 127.0.0.1:7868)
   │                                             │  engine.py imports WanGP's own modules:
   │  spawn (detached) / POST /shutdown          │  shared.cuda_memory, shared.prompt_enhancer, mmgp.offload
   └─ GET /health (state, live tokens/s) ◀───────┘  weights from WanGP's checkpoints (e.g. D:\ckpts)
```

- A **separate Python process**, started with **WanGP's own virtual environment** (`<wangp>\venv\Scripts\python.exe`). Pinokio has also named that folder `env` or `.venv`, so check all three.
- It serves an **OpenAI-compatible** `POST /v1/chat/completions`, so any OpenAI SDK can call it by setting `base_url`.
- **Ending the process is the unload.** MMGP's allocators hold VRAM and pinned RAM that only process exit fully returns: 14.6 GB in use dropped to the 1.5 GB idle baseline in about one second.

---

## 3. Prerequisites

1. WanGP installed and working (the default Pinokio path is `C:\pinokio\api\wan.git\app`).
2. The model downloaded. In WanGP, open **Configuration → Deepy / Prompt Enhancer**, select the engine once, and let it download. For Qwen4 the files end up in `<checkpoints>\Qwen4_35B_A3B\`. The server can also download on first load, but that is a large download.
3. GGUF CUDA kernels installed in WanGP's venv. WanGP prints `[GGUF][llama.cpp CUDA] kernels available.` when they are.
4. Your app runs on the **same machine** as WanGP. It's a child process using WanGP's Python, not something you can put in a container.

**Engine names** come from `shared.remote_llm.config.LOCAL_ENGINE_TO_ENHANCER_ID`: `qwen4_35b_a3b` (recommended, fast, fits 8 GB+), `qwen38_27b`, `qwen38_9b`, `qwen38_flash_next`, `inkling2_mini`. `--engine wangp` follows whatever WanGP's own settings select.

**Quantization** for Qwen4: `gguf_iq4_xs` (recommended on 16 GB), `gguf_nvfp4`, `gguf_iq2_xs`. Leave it empty to use WanGP's `prompt_enhancer_quantization`.

---

## 4. The server

### 4.1 Run it

```bat
C:\pinokio\api\wan.git\app\venv\Scripts\python.exe -u C:\Code\StoryForgeAI\wangp-llm-server\wangp_llm_server.py ^
  --app C:\pinokio\api\wan.git\app --engine qwen4_35b_a3b --quantization gguf_iq4_xs
```

| Flag | Default | Meaning |
|---|---|---|
| `--app` | `%WAN2GP_PATH%` or the Pinokio path | WanGP's folder containing `wgp.py` |
| `--host` / `--port` | `127.0.0.1` / `7868` | Keep it on loopback. |
| `--engine` | `qwen4_35b_a3b` | Engine name, or `wangp` |
| `--quantization` | *(WanGP's setting)* | e.g. `gguf_iq4_xs` |
| `--speculative` | `auto` | `auto`, `off`, or `wangp` (as WanGP is set) |
| `--thinking` | `off` | Default when a request doesn't set `reasoning_effort` |
| `--thinking-budget` | `4096` | Thinking tokens when a request thinks without its own `thinking_budget`; `0` leaves WanGP's own sizing |
| `--repetition-penalty` | `off` | **Leave it off for JSON** (§6.2). `wangp` applies WanGP's setting. |
| `--max-tokens` | `16384` | Upper limit on any request; sizes the KV cache |
| `--default-max-tokens` | `4096` | Used when a request gives none |
| `--idle-exit-seconds` | `1200` | Exit after this long unused, so a forgotten model can't hold the GPU. `0` = never. |

Load time: about 10–30 s from a warm disk. **The first completion after loading takes about 9 s more** while CUDA graphs are captured and experts move into VRAM. After that, responses are fast.

### 4.2 How it loads the engine (`engine.py`)

This file reproduces `wgp.py`'s `ensure_prompt_enhancer_loaded`. The order matters:

```python
# 1. Before ANYTHING initialises CUDA: WanGP's VRAM allocator + CUDA stack reserve.
os.chdir(app_dir); sys.path.insert(0, app_dir)
from shared.cuda_memory import apply_startup_settings
apply_startup_settings(sys.argv[:1], "wgp_config.json")   # pass only argv[0]

# 2. Checkpoint paths from wgp_config.json
from shared.utils import files_locator as fl
fl.set_checkpoints_paths(wgp_config.get("checkpoints_paths") or fl.default_checkpoints_paths)

# 3. Load the runtime (enhancer id from LOCAL_ENGINE_TO_ENHANCER_ID, e.g. qwen4_35b_a3b -> 9)
from shared.prompt_enhancer import load_prompt_enhancer_runtime
runtime = load_prompt_enhancer_runtime(
    lambda **d: process_files_def_if_needed(d), enhancer_id,
    qwen_backend="gguf_iq4_xs",
    speculative_decoding=normalize_prompt_enhancer_speculative_decoding({"method": "auto", "tokens": None}),
    deepy_kv_cache_quantization=wgp_config.get("deepy_kv_cache_quantization", "auto"))

# 4. MMGP offload profile 0, with the kwargs wgp.init_pipe gives an LLM on MMGP's engine
llm = runtime.pipe_models["llm_model"]
kwargs = {"budgets": {**runtime.budgets, "transformer": 100, "text_encoder": 100, "text_encoder_2": 100, "*": 3000},
          "coTenantsMap": dict(runtime.co_tenants), "preloadExperts": False, "perc_reserved_mem_max": 0,
          "extraModelsToQuantize": None, "minimumBudget": 0, "pinnedMemory": False}
if getattr(llm, "_lm_engine_mmgp", False):
    kwargs.update(cudaGraphs=["llm_model"] if llm._lm_engine_mmgp_graphs else False, autoPreload=True,
                  smartPinning=0, cpuCompute=["llm_model"], cpuComputeForce=False)
offload.profile(dict(runtime.pipe_models), profile_no=0, residencyClass=1, **kwargs)

# 5. No repetition penalty for structured output (see §6.2); read per request
llm._prompt_enhancer_repetition_penalty = 1.0

# 6. Generate (one conversation per call)
outputs = llm.generate_messages([messages], max_tokens, do_sample=True, temperature=0.7, top_p=None,
                                seed=None, thinking_enabled=False, stream_callback=on_stream)
```

`stream_callback` fires about three times a second with `token_count`, `tokens_per_second`, `prefill_seconds`, and on the final event `is_final=True` and `stop_reason`. The stop reasons are `stop_token`, `max_tokens`, `thought_budget_exhausted`, `context_limit` and `interrupted`. The server maps every one except `stop_token` to OpenAI's `finish_reason: "length"`.

**Threading:** one dedicated worker thread both loads the model and runs every generation, so the CUDA context stays on one thread and requests are processed one at a time. The HTTP port is bound *before* loading, so a second copy fails immediately instead of after reading 20 GB.

### 4.3 HTTP API

All endpoints accept loopback `Host` headers only. POST bodies must be `Content-Type: application/json`.

| Endpoint | Returns |
|---|---|
| `GET /health` | `{state: "loading"\|"ready"\|"failed", model, error, pid, loadSeconds, busy, idleSeconds, activity, last}` |
| `GET /v1/models` | One model, `wangp/<engine>`, with `state: "loaded"\|"not-loaded"` (LM Studio's listing shape) |
| `POST /v1/chat/completions` | An OpenAI `chat.completion` with `usage` and `finish_reason` |
| `POST /shutdown` | `{state:"stopping"}`, then the process exits |

**Chat completion request support:**

| Field | Behaviour |
|---|---|
| `messages` | `system`/`developer` messages are merged into **one leading system message** (Qwen's template requires that); then `user`/`assistant` in order. Text content parts only. |
| `response_format` | `json_object` appends "Respond with one JSON object and nothing else." to the system message, and `text` is plain. **`json_schema` → 400**, worded so OpenAI clients that work down a list of formats treat it as a format refusal and try the next. |
| `max_tokens` / `max_completion_tokens` | Capped at `--max-tokens` |
| `temperature`, `top_p`, `seed` | Passed through; `temperature: 0` means greedy. |
| `reasoning_effort` | `none`/`minimal` turns thinking off; any other value turns it on. |
| `thinking_budget` *(extension)* | Integer 0–32768: thinking tokens before the engine is told to answer, like LM Studio's Reasoning Budget. `0` = no thinking. |
| Images | `image_url` parts with **inline `data:` URLs only** (PNG/JPEG/WebP/GIF/BMP, base64), at most 8, in a single user message after any system message. Remote URLs → 400. |
| `stream`, `n>1`, `tools` | 400 |
| While loading / after a failed load | 503 with code `model_loading` / `model_failed` |

**`/health` live fields** (for a tokens/s display):

```json
"activity": {"phase": "writing", "promptTokens": 11903, "completionTokens": 1830, "maxTokens": 16384,
             "tokensPerSecond": 212.4, "readSeconds": 2.1, "seconds": 9.1, "warmingUp": false},
"last": {"promptTokens": 9000, "completionTokens": 3446, "tokensPerSecond": 187.6,
         "readTokensPerSecond": 4100, "seconds": 21.0, "finishedAt": 1797651234.5}
```

`phase` is `reading` until the first token arrives, because the engine reads the whole prompt in one step. `warmingUp` is true for the first call after loading.

---

## 5. Lifecycle in your app

StoryForge's `lib/services/wangp-llm-service.ts` does the following. Copy the pattern:

**Start (`startWangpLlm`)**
1. `GET /health`. If `ready`, you're done. If `failed` and reachable, shut it down and try once more with a fresh process.
2. Otherwise spawn it: find WanGP's Python under `<app>\{venv,env,.venv}\Scripts\python.exe`, then `spawn(python, ["-u", script, "--app", appDir, "--engine", …], { detached: true, stdio: ["ignore", logFd, logFd], windowsHide: true, env: {...process.env, TQDM_DISABLE: "1", PYTHONUNBUFFERED: "1"} })`, then `unref()`.
   - **Detached**, so restarting your app neither kills nor orphans a loaded model; the next health check finds it on its port.
   - `TQDM_DISABLE=1` keeps WanGP's progress bars out of the log.
   - Pass arguments as an **array** with no shell, and **validate** the engine and quantization names (`^[A-Za-z0-9_]+$`) so neither can be read as a flag.
3. Poll `/health` every second until `ready`. Throw on `failed` (include its `error`), on process exit, or after a timeout (StoryForge uses 600 s for a cold first load).
4. Let concurrent callers share one in-progress start (keep the promise).

**Stop (`stopWangpLlm`)**
1. `POST /shutdown` with `Content-Type: application/json` and body `{}`.
2. **Wait on the PID** from `/health`, not the port, because a process that has stopped answering can still hold the GPU. Use `process.kill(pid, 0)`; ESRCH means it's gone and EPERM means it's still alive. Throw rather than report the GPU free if it doesn't exit within about 30 s.

**Sharing one GPU with WanGP renders** (`llm-runtime-service.ts`)
- Before **every** image or video render: stop the WanGP LLM server *and* empty LM Studio (`lms unload --all`), whichever engine is selected, because switching engines can leave the other one resident.
- Before loading one planning runtime, empty the other: two planning models don't fit side by side on a 16 GB card.
- **Serialize** calls with a single promise chain across the whole process. The engine serves one request at a time.

---

## 6. Calling it, and getting reliable JSON

### 6.1 Client

**Python**
```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:7868/v1", api_key="local")   # key is ignored
r = client.chat.completions.create(
    model="wangp/qwen4_35b_a3b",
    messages=[{"role": "system", "content": "Return { title: string, beats: string[] } as JSON."},
              {"role": "user", "content": "A lighthouse keeper rides out a storm."}],
    response_format={"type": "json_object"}, temperature=0.7, max_tokens=2000)
print(r.choices[0].message.content, r.choices[0].finish_reason, r.usage)
```

**TypeScript**
```ts
import OpenAI from "openai";
const client = new OpenAI({ baseURL: "http://127.0.0.1:7868/v1", apiKey: "local", timeout: 900_000, maxRetries: 1 });
const r = await client.chat.completions.create({
  model: "wangp/qwen4_35b_a3b", messages, response_format: { type: "json_object" }, max_tokens: 4000,
});
```

Ask for `json_object` from the start. If you send `json_schema` you get a 400 and then a retry. In StoryForge that happens once per model, because the provider steps down `json_schema → json_object → text` and remembers which formats each model refused.

### 6.2 What to do, all learned live on a 16-scene storyboard

Before these fixes, a 16-scene storyboard came back with only 10–14 scenes written by the model.

1. **Turn off WanGP's repetition penalty for JSON.** WanGP applies 1.05 when Deepy's repetition penalty is on. JSON repeats the same quote, key and brace tokens hundreds of times, so under the penalty the model starts writing **keys without quotes** partway through an object. With it off, malformed replies went from 1 in 12 to 0 in 24 on the same batches. The server does this by default (`--repetition-penalty off`), and WanGP's own setting is left alone.
2. **Never require fields you'll overwrite anyway.** Without grammar-constrained output, the model sometimes leaves out bookkeeping fields such as ids, numbering, timing and status. If your schema requires them, one missing field rejects the whole reply. Ask only for what the model actually writes, and fill in the rest yourself.
3. **Repair before rejecting.** Strip `<think>…</think>` blocks, take the contents of any ```` ```json ```` fence (Qwen4 often adds one), take the text from the first `{` to the last `}`, then try a **string-aware** repair:
   - quote a bare identifier only where a key belongs (after `{` or `,`, and followed by `:`);
   - drop a trailing comma before `}` or `]`;
   - never change anything inside a string.

   `repairJson` / `extractJsonObject` in `provider.ts` implement this. If a reply ended normally (`finish_reason: "stop"`) and is only one or two closing brackets short, close them. **Don't** do that for `length`: a reply cut off by the token limit is missing content, not punctuation.
4. **Retry once on a malformed or mismatched reply, but never after a timeout.** The slip usually doesn't happen again on a second try; a timeout retried just doubles the wait.
5. **Keep batches small** for long structured outputs. StoryForge writes 3–4 scene cards per call. Each batch is about 12K prompt tokens in and 3–5K out, which takes 20–30 s.
6. **Validate against your schema** (Zod or Pydantic) after parsing. Name the expected keys in the system prompt, because without a grammar the model only knows the keys you mention.
7. **Allow generous field lengths.** The model writes long values: camera notes of 600–1,800 characters were normal. Put strict length limits in a write-time check, not in the schema used to parse replies.
8. **Thinking is optional** (§6.4). It costs time on every call. StoryForge's prompts were first tuned without it, but a modest budget (1,024–4,096 tokens) can improve creative writing, as it did with LM Studio.

### 6.3 Defaults that worked

`temperature 0.7`, thinking off or a 1,024–4,096 token budget, `max_tokens` up to 16,384 (raise the server's `--max-tokens` if you need more), client timeout 900 s, one request at a time.

---

### 6.4 Thinking

**Text** calls support thinking, temperature, top_p and seed. **Image** calls (§6.5) don't: they always run greedily with thinking off.

WanGP sizes the thinking budget itself (`qwen35_text._prompt_thinking_budget`): **at least the whole answer's `max_tokens`**, so a 16K-token answer could think for 16K tokens. When the budget runs out, it inserts a message saying planning is complete and the model should write the answer now. That works like LM Studio's Reasoning Budget Message.

The server makes the budget settable. `engine.py` wraps that module function, which WanGP looks up by name on every call, so a request's `thinking_budget` takes effect:

```python
from shared.prompt_enhancer import qwen35_text
original = qwen35_text._prompt_thinking_budget
def thinking_budget(model, prompt_len, max_new_tokens):
    budget = engine._thinking_budget            # set per request on the engine thread, cleared afterwards
    if not budget:
        return original(model, prompt_len, max_new_tokens)
    margin = model._prompt_enhancer_thinking_extra_tokens - model._prompt_enhancer_thinking_max_tokens
    return budget, max_new_tokens + budget + margin   # (thinking cap, total generation cap)
qwen35_text._prompt_thinking_budget = thinking_budget
```

Send `"thinking_budget": 2048` with a request; `0` turns thinking off. The thinking itself isn't part of the returned `content`, but it does count in `usage.completion_tokens` and in tokens/s. StoryForge sends the budget chosen in Settings with every call, so changing it doesn't need an engine restart. If you use thinking, set `--max-tokens` high enough to fit the answer plus the budget.

### 6.5 Image input

WanGP's local engines are **vision-language models**. Qwen4 35B-A3B "VL" includes a vision encoder (`Qwen4-35B-A3B-vision-F16.gguf`, about 0.84 GB), which `load_prompt_enhancer_runtime` already loads as `runtime.image_caption_model`. It's the path WanGP uses for the prompt enhancer's image captions and for Deepy's visual inspector.

**How to send images:** use standard OpenAI content parts with inline data URLs:

```json
{"messages": [
  {"role": "system", "content": "You are a continuity reviewer. Answer as JSON."},
  {"role": "user", "content": [
    {"type": "text", "text": "Start frame:"},
    {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,..."}},
    {"type": "text", "text": "Name the setting, the time of day and how many people are visible."}]}],
 "response_format": {"type": "json_object"}, "max_tokens": 800}
```

**What the server does with it:** it calls `generate_image_captions(images, image_contexts=[ImageContext(images, labels)], offload_manager=..., vision=vision)`:
- the system message becomes `vision["instructions"]`;
- the text **before** each image becomes that image's label;
- the text **after** the last image becomes `vision["request"]`, substituted into the instructions through `{{request}}`;
- `vision["max_tokens"]` comes from the request, and `vision["max_pixels"] = 1024*1024`, so larger images are downscaled and never enlarged.

**WanGP bug you have to work around:** the DFlash2 speculative draft model can't take an image prompt. Its context cache is bfloat16 while the image prompt arrives as float32, so `index_copy_` fails on the first pass with `self and source expected to have the same dtype`. The server therefore:
1. sets `llm._prompt_enhancer_speculative_decoding = False` for the image call (the flag is read on every pass) and restores it afterwards;
2. drops the engine before the **next text** request (`qwen35_text._unload_prompt_enhancer_text_runtime(llm)`), because the image call leaves it without a draft cache. WanGP rebuilds it, which takes about 3 s.

Consecutive image requests share one engine without rebuilding.

**Measured on an RTX 5070 Ti:** 11–13 s per one-image question, giving consistent and correct answers. The first text call afterwards took about 4 s, and later ones about 1 s.

**Limits:**
- always greedy, with thinking off;
- one turn only, so images must be in a single user message, with no conversation history;
- at most 8 images, inline only, because the server never fetches URLs.
## 7. Live tokens-per-second display

LM Studio shows speed in its own window; the WanGP engine runs out of sight. Poll `GET /health` (relayed through your own API if your UI runs in a browser) **once a second, and only while a call is running**. Schedule the next poll after each response returns, not on a fixed interval, so slow replies can't pile up requests. Display:

- `warmingUp` → "Warming up the engine…"
- `phase: "reading"` → "Reading N-token prompt…"
- `phase: "writing"` → "`tokensPerSecond` tok/s · `completionTokens` tokens"
- `activity == null` → "Last call `last.tokensPerSecond` tok/s · `last.completionTokens` tokens"

---

## 8. Security

- Bind to **127.0.0.1** only.
- Reject any request whose `Host` header isn't a loopback name or the configured bind host. This blocks DNS rebinding from a web page.
- Require `Content-Type: application/json` on POSTs. That forces a CORS preflight, which the server never grants, so a web page can't reach `/shutdown` or use the GPU.
- Spawn with an argument array and no shell, and validate the engine and quantization names.

---

## 9. Maintenance: when WanGP updates

`engine.py` follows WanGP's internals, so it's the one file that can break. When a load fails, `/health` reports `failed` with the Python error. Your app should show that error and let the user switch back to LM Studio.

After each WanGP update, compare `engine.py` with:
- `wgp.py` → `ensure_prompt_enhancer_loaded`, `setup_prompt_enhancer`, `init_pipe`
- `shared/prompt_enhancer/loader.py` → `load_prompt_enhancer_runtime` (its signature)
- `shared/prompt_enhancer/qwen35_text.py` → `_generate_messages` (keyword arguments, `stream_callback` fields, `_prompt_enhancer_repetition_penalty`)
- `shared/remote_llm/config.py` → engine names and enhancer ids

Then load it once by hand with `Start-WanGP-LLM-Server.cmd` and send one request. The server's own unit tests (`python -m unittest discover -s wangp-llm-server/tests`) cover the HTTP contract without WanGP or a GPU.

---

## 10. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| ~28 tok/s instead of 130+ | `apply_startup_settings` didn't run before CUDA initialised. It must be the first thing on the engine thread. |
| First answer slow, later ones fast | Normal: about 9 s of CUDA-graph capture and expert preloading on the first call. |
| `json_schema is not supported` 400 | Expected; ask for `json_object`. |
| Unquoted keys in the reply | Repetition penalty is on; run with `--repetition-penalty off` (the default). |
| Reply missing a field the schema requires | Stop requiring fields you can fill in yourself; retry once. |
| `finish_reason: "length"` | Raise the request's `max_tokens` (and the server's `--max-tokens`), or ask for fewer items per call. |
| 503 `model_loading` | Poll `/health` until `ready` before calling. |
| Render runs out of memory | The LLM server was still running: stop it (and LM Studio) before every render, and confirm the PID has exited. |
| Port 7868 busy | Another copy is running; use `/health` to reuse it, or `/shutdown` it. |
| Logs | StoryForge writes to `%TEMP%\storyforge-wangp-llm.log`. Lines starting `[wangp-llm]` give load time and per-call tokens and tok/s. |

---

## 11. Checklist for a new project

- [ ] Copy `wangp-llm-server\` (three `.py` files, the `.cmd` and the tests).
- [ ] Confirm WanGP's venv Python path and that the model is downloaded.
- [ ] Add config settings: enabled flag, URL (`http://127.0.0.1:7868`), WanGP app folder, engine, quantization, max tokens, idle exit, start timeout, log path.
- [ ] Implement start (spawn detached, poll `/health`, share one in-progress start) and stop (`/shutdown`, wait on the PID).
- [ ] Point an OpenAI client at `<url>/v1`; ask for `json_object`.
- [ ] Add JSON recovery: strip fences and think blocks, repair, validate, retry once on parse or schema failure.
- [ ] Keep derived or bookkeeping fields out of the schema the model must satisfy.
- [ ] Serialize calls; stop the server before any GPU-heavy work in WanGP.
- [ ] Optional: tokens/s meter from `/health`.
- [ ] Keep an LM Studio / OpenAI fallback for when a WanGP update breaks `engine.py`.

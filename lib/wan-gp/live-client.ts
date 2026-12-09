import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Agent, fetch as undiciFetch } from "undici";
import { z } from "zod";
import fs from "node:fs/promises";
import { config } from "@/lib/config";
import { logger } from "@/lib/telemetry";
import { WanGpToolError, type MaskSupport, type WanGpClient, type WanGpJobSnapshot } from "./client";
import { assertPathInsideRoot, isPathInsideRoot } from "@/lib/security/path-policy";
import { asyncGenerationAllowed, checkpointBasename, checkpointEntries, isCheckpointFile, isCompactV2ModelRecord, isTerminalGenerationResult, loadCheckpointIndex, normalizeV2Metadata, normalizeV2ModelRecord, parseV2TerminalResult, resolveV2OutputPath, waitSchemaAllowsAsync, type CheckpointIndex } from "./api-v2";
import { availabilitySchema, mergeWanGpModelDefinition, modelListSchema, modelSummarySchema, parseLoraCatalog, parseLoraCatalogResponse, parseWanGpJobSnapshot, parseWanGpStructuredContent, parseWanGpTextContent, record } from "./schemas";
import { listLocalLoras } from "./local-lora-catalog";

const MODEL_PAGE_SIZE = 10;
const V2_PAGE_LIMIT = 100;
const V2_MAX_PAGES = 60;
const AVAILABILITY_CONCURRENCY = 8;
/** Seconds a blocking `wangp_generate` waits before returning the still-running job for polling. */
const BLOCKING_SUBMIT_TIMEOUT_S = 2;

const allowedTools = new Set([
  "wangp_list_models", "wangp_get_model_metadata", "wangp_get_model_availability", "wangp_get_default_settings",
  "wangp_get_model_schema", "wangp_get_model", "wangp_model", "wangp_generate", "wangp_get_job", "wangp_cancel_job",
  "wangp_list_lora_presets", "wangp_list_loras", "wangp_get_loras",
  "wangp_models", "wangp_session", "wangp_toolbox", "wangp_create_gallery_download",
]);

// WanGP answers MCP in plain JSON mode, so a blocking `wangp_generate` sends no
// response headers until the render ends. Node's default 300 s headers/body
// timeouts would drop longer renders with "fetch failed"; the MCP request
// timeout (WANGP_GENERATION_TIMEOUT_MS) is the limit that should apply instead.
let mcpDispatcher: Agent | undefined;
const mcpFetch: FetchLike = (url, init) => {
  mcpDispatcher ??= new Agent({ headersTimeout: config.WANGP_GENERATION_TIMEOUT_MS, bodyTimeout: config.WANGP_GENERATION_TIMEOUT_MS });
  return undiciFetch(url, { ...(init as Parameters<typeof undiciFetch>[1]), dispatcher: mcpDispatcher }) as unknown as Promise<Response>;
};

const toolResultSchema = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.unknown().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});

export class LiveWanGpClient implements WanGpClient {
  private client?: Client;
  private connecting?: Promise<Client>;
  private toolNames?: Set<string>;
  private toolInputProperties?: Map<string, Set<string>>;
  private toolInputSchemas?: Map<string, unknown>;
  private definitions = new Map<string, Promise<Record<string, unknown>>>();
  private capabilities = new Map<string, Promise<Record<string, unknown>>>();
  private availability = new Map<string, "available" | "partial" | "missing">();
  private checkpoints?: Promise<CheckpointIndex | undefined>;
  private asyncGeneration?: Promise<boolean>;
  private terminalJobs = new Map<string, WanGpJobSnapshot>();
  private v2PaginationTail: Promise<void> = Promise.resolve();
  private maskSupport?: Promise<MaskSupport>;
  constructor(private readonly endpoint: string, private readonly loraRoot?: string) {}

  async ping() {
    const client = await this.connect();
    const server = client.getServerVersion();
    return { connected: true, version: server?.version };
  }
  getMaskSupport() {
    this.maskSupport ??= this.discoverMaskSupport();
    this.maskSupport.catch(() => { this.maskSupport = undefined; });
    return this.maskSupport;
  }
  private async discoverMaskSupport(): Promise<MaskSupport> {
    if (!await this.findTool(["wangp_toolbox"])) return { supported: false, fake: false, reason: "This WanGP server does not expose Magic Mask. Update WanGP and restart the app." };
    const discovery = record(await this.call("wangp_toolbox", {}));
    const actions = Array.isArray(discovery.actions) ? discovery.actions.map((action) => record(action).name) : Object.keys(record(discovery.actions));
    if (!actions.includes("create_mask") || !actions.includes("add_to_gallery")) return { supported: false, fake: false, reason: "WanGP must expose create_mask and authorized add_to_gallery actions. Enable the required MCP filesystem access or update WanGP." };
    for (const [action, required] of [["create_mask", ["media_id", "keywords"]], ["add_to_gallery", ["path"]]] as const) {
      const contract = record(await this.call("wangp_toolbox", { action, arguments: null }));
      const properties = record(record(record(contract.action).parameters).properties);
      if (!required.every((key) => key in properties)) return { supported: false, fake: false, reason: `WanGP advertises an incompatible ${action} contract. Update WanGP and restart the app.` };
    }
    return { supported: true, fake: false };
  }
  async createImageMask(sourcePath: string, keywords: string[]) {
    const support = await this.getMaskSupport();
    if (!support.supported) throw new Error(support.reason);
    const gallery = record(await this.call("wangp_toolbox", { action: "add_to_gallery", arguments: { path: sourcePath } }));
    if (gallery.status !== "done" || gallery.error) throw new Error(typeof gallery.error === "string" && gallery.error ? gallery.error : "WanGP could not register the source image for masking.");
    const ids = z.array(z.string().min(1)).min(1).parse(gallery.media_ids);
    const generated = record(await this.call("wangp_toolbox", { action: "create_mask", arguments: { media_id: ids[0], keywords } }, config.WANGP_GENERATION_TIMEOUT_MS));
    if (generated.status !== "done" || generated.error) throw new Error(typeof generated.error === "string" && generated.error ? generated.error : "WanGP did not complete the mask suggestion.");
    const outputPath = typeof generated.output_file === "string" && (!generated.output_file.startsWith("@") || generated.output_file.startsWith("@outputs"))
      ? resolveV2OutputPath(generated.output_file, config.WANGP_OUTPUT_ROOT) : undefined;
    if (outputPath && isPathInsideRoot(outputPath, config.WANGP_OUTPUT_ROOT)) {
      const safePath = assertPathInsideRoot(outputPath, config.WANGP_OUTPUT_ROOT);
      if ((await fs.stat(safePath)).size > config.MAX_IMAGE_UPLOAD_MB * 1024 * 1024) throw new Error("The generated mask exceeds the image upload limit.");
      return fs.readFile(safePath);
    }
    const mediaId = z.string().min(1).parse(generated.media_id);
    const download = record(await (await this.usesApiV2()
      ? this.call("wangp_session", { action: "create_file_download", arguments: { source: mediaId } })
      : this.findTool(["wangp_create_gallery_download"]).then((tool) => {
        if (!tool) throw new Error("WanGP saved the mask outside the shared output root and does not expose authorized HTTP downloads.");
        return this.call(tool, { media_id: mediaId });
      })));
    const url = new URL(z.string().min(1).parse(download.url ?? download.download_url), this.endpoint);
    if (url.origin !== new URL(this.endpoint).origin || url.username || url.password) throw new Error("WanGP returned an unauthorized mask download URL.");
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(config.WANGP_GENERATION_TIMEOUT_MS) });
    if (!response.ok || !response.body) throw new Error(`Mask download failed (${response.status}).`);
    const chunks: Buffer[] = [];
    let length = 0;
    const reader = response.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > config.MAX_IMAGE_UPLOAD_MB * 1024 * 1024) {
          await reader.cancel();
          throw new Error("The generated mask exceeds the image upload limit.");
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks);
  }
  async listModels(output?: "image" | "video") {
    for (const [modelType, status] of this.availability) if (status === "partial") this.availability.delete(modelType);
    if (await this.usesApiV2()) return this.v2ListModels(output);
    const baseArguments = { ...(output ? { main_output: output } : {}), include_availability: true };
    const paginated = await this.toolSupportsArguments("wangp_list_models", ["limit", "offset"]);
    const models = paginated ? await this.listModelPages(baseArguments) : modelListSchema.parse(await this.call("wangp_list_models", baseArguments));
    return output ? models.map((model) => ({ ...model, output })) : models;
  }
  async getModelMetadata(modelType: string) {
    if (await this.usesApiV2()) return this.v2Capabilities(modelType);
    return record(await this.call("wangp_get_model_metadata", { model_type: modelType }));
  }
  async getModelAvailability(modelType: string) {
    if (await this.usesApiV2()) return this.v2Availability(modelType);
    return availabilitySchema.parse(await this.call("wangp_get_model_availability", { model_type: modelType }));
  }
  async getDefaultSettings(modelType: string) {
    if (await this.usesApiV2()) return record(await this.callModelAction(modelType, "defaults"));
    return record(await this.call("wangp_get_default_settings", { model_type: modelType }));
  }
  async getModelSchema(modelType: string) {
    if (await this.usesApiV2()) {
      const definition = await this.v2Definition(modelType);
      const metadata = normalizeV2Metadata(definition.metadata);
      return mergeWanGpModelDefinition({ metadata }, { ...definition, metadata });
    }
    const schema = record(await this.call("wangp_get_model_schema", { model_type: modelType }));
    const definitionTool = await this.findTool(["wangp_get_model", "wangp_model"]);
    if (!definitionTool) return schema;
    const args = definitionTool === "wangp_model" ? { model_type: modelType, view: "definition" } : { model_type: modelType };
    try {
      return mergeWanGpModelDefinition(schema, record(await this.call(definitionTool, args)));
    } catch {
      return schema;
    }
  }
  async listLoras(modelType: string) {
    if (await this.usesApiV2()) return this.v2ListLoras(modelType);
    const candidates = ["wangp_list_lora_presets", "wangp_list_loras", "wangp_get_loras"];
    const toolName = candidates.find((candidate) => this.toolNames?.has(candidate)) ?? await this.findTool(candidates);
    if (!toolName) {
      if (!this.loraRoot) return { supported: false, loras: [], reason: "WanGP does not expose LoRA discovery and WANGP_LORA_ROOT is not configured." };
      const metadata = record(await this.call("wangp_get_model_metadata", { model_type: modelType }));
      return listLocalLoras(this.loraRoot, { metadata });
    }
    const result = await this.call(toolName, { model_type: modelType });
    if (result && typeof result === "object" && "supported" in result && result.supported === false) {
      const reason = "reason" in result && typeof result.reason === "string" ? result.reason : "The selected WanGP model does not support LoRAs.";
      return { supported: false, loras: [], reason };
    }
    return parseLoraCatalogResponse(result, modelType);
  }
  async generate(modelType: string, settings: Record<string, unknown>) {
    const source = { ...settings, model_type: modelType };
    if (!await this.usesApiV2()) {
      const result = record(await this.call("wangp_generate", { source, wait: false }));
      return { jobId: z.string().min(1).parse(result.job_id ?? result.jobId ?? result.id) };
    }
    // Current v2 takes one flat top-level `settings` object; the first v2 release wrapped it as `action`/`arguments.source`.
    const flatSettings = await this.toolSupportsArguments("wangp_generate", ["settings"]);
    const generateArguments = (options: Record<string, unknown>) => flatSettings
      ? { settings: source, ...options }
      : { action: "generate", arguments: { source, ...options } };
    if (await this.v2AsyncGeneration(flatSettings)) {
      const result = record(await this.call("wangp_generate", generateArguments({ wait: false })));
      return { jobId: z.string().min(1).parse(result.job_id ?? result.jobId ?? result.id) };
    }
    // Without `--mcp-async` the call blocks for the whole render and returns the terminal result.
    // A short `timeout_s` (still allowed there) makes WanGP hand back the running job instead, so
    // the runner can poll `get_job` for its phases and steps rather than show one status throughout.
    const fallbackId = crypto.randomUUID();
    const boundedWait = await this.toolSupportsArguments("wangp_generate", ["timeout_s"]) ? { timeout_s: BLOCKING_SUBMIT_TIMEOUT_S } : {};
    const result = await this.call("wangp_generate", generateArguments({ wait: true, event_limit: 0, ...boundedWait }), config.WANGP_GENERATION_TIMEOUT_MS);
    const resultRecord = result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : {};
    const jobId = typeof resultRecord.job_id === "string" ? resultRecord.job_id : undefined;
    if (jobId && !isTerminalGenerationResult(result)) return { jobId };
    const snapshot = parseV2TerminalResult(await this.resolveV2Outputs(result), fallbackId);
    this.terminalJobs.set(snapshot.id, snapshot);
    return { jobId: snapshot.id };
  }
  async getJob(jobId: string) {
    const terminal = this.terminalJobs.get(jobId);
    if (terminal) return terminal;
    if (await this.usesApiV2()) {
      const result = await this.call("wangp_session", { action: "get_job", arguments: { job_id: jobId } });
      return parseWanGpJobSnapshot(await this.resolveV2Outputs(result));
    }
    return parseWanGpJobSnapshot(await this.call("wangp_get_job", { job_id: jobId }));
  }
  async cancelJob(jobId: string) {
    if (this.terminalJobs.has(jobId)) return;
    if (await this.usesApiV2()) { await this.call("wangp_session", { action: "cancel_job", arguments: { job_id: jobId } }); return; }
    await this.call("wangp_cancel_job", { job_id: jobId });
  }

  private async resolveV2Outputs(value: unknown) {
    const snapshot = record(value);
    const result = record(snapshot.result ?? snapshot);
    const files = Array.isArray(result.generated_files) ? result.generated_files : [];
    const gallery = Array.isArray(result.gallery_items) ? result.gallery_items : [];
    const paths = files.length ? z.array(z.string()).parse(files) : await Promise.all(gallery.map(async (item) => {
      const media = record(item);
      if (typeof media.path === "string" && media.path) return media.path;
      const mediaId = z.string().min(1).parse(media.media_id);
      const download = record(await this.call("wangp_session", { action: "create_file_download", arguments: { source: mediaId } }));
      return z.string().min(1).parse(download.path);
    }));
    const resolved = { ...result, generated_files: paths.map((outputPath) => resolveV2OutputPath(outputPath, config.WANGP_OUTPUT_ROOT)) };
    return snapshot.result === undefined || snapshot.result === null ? { ...snapshot, ...resolved } : { ...snapshot, result: resolved };
  }

  private async connect() {
    if (this.client) return this.client;
    if (!this.connecting) {
      this.connecting = (async () => {
        const client = new Client({ name: "easy-media-generator", version: "0.1.0" });
        await client.connect(new StreamableHTTPClientTransport(new URL(this.endpoint), { fetch: mcpFetch }));
        this.client = client;
        return client;
      })().finally(() => { this.connecting = undefined; });
    }
    return this.connecting;
  }

  private async call(toolName: string, args: Record<string, unknown>, timeoutMs?: number): Promise<unknown> {
    if (!allowedTools.has(toolName)) throw new Error("WanGP tool is not allowed.");
    const client = await this.connect();
    const response = timeoutMs
      ? await client.callTool({ name: toolName, arguments: args }, undefined, { timeout: timeoutMs, maxTotalTimeout: timeoutMs, resetTimeoutOnProgress: true })
      : await client.callTool({ name: toolName, arguments: args });
    const result = toolResultSchema.parse(response);
    if (result.isError) {
      const details = result.content.filter((item) => item.type === "text" && item.text).map((item) => item.text).join(" ");
      throw new WanGpToolError(`WanGP tool ${toolName} failed${details ? `: ${details}` : "."}`);
    }
    if (result.structuredContent !== undefined) return parseWanGpStructuredContent(result.structuredContent);
    return parseWanGpTextContent(result.content);
  }

  private async usesApiV2() {
    await this.loadTools();
    return !this.toolNames?.has("wangp_list_models") && Boolean(this.toolNames?.has("wangp_models") && this.toolNames?.has("wangp_model"));
  }

  private async callModelAction(modelType: string, action: string, actionArguments: Record<string, unknown> = {}) {
    return this.call("wangp_model", { model_type: modelType, action, arguments: actionArguments });
  }

  /** v2 pages every collection with an opaque cursor and its own per-page size budget. */
  private v2Pages<T>(read: (cursor?: string) => Promise<Record<string, unknown>>, collect: (page: Record<string, unknown>) => T[]) {
    const operation = this.v2PaginationTail.then(() => this.readV2Pages(read, collect));
    this.v2PaginationTail = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private async readV2Pages<T>(read: (cursor?: string) => Promise<Record<string, unknown>>, collect: (page: Record<string, unknown>) => T[]) {
    const items: T[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < V2_MAX_PAGES; page += 1) {
      const result = record(await read(cursor));
      items.push(...collect(result));
      if (result.has_more !== true) break;
      cursor = typeof result.next_cursor === "string" ? result.next_cursor : undefined;
      if (!cursor) break;
    }
    return items;
  }

  private async v2ListModels(output?: "image" | "video") {
    const records = await this.v2Pages(
      (cursor) => this.call("wangp_models", { action: "search", arguments: { limit: V2_PAGE_LIMIT, ...(output ? { filters: { main_output: output } } : {}), ...(cursor ? { cursor } : {}) } }) as Promise<Record<string, unknown>>,
      (page) => (Array.isArray(page.models) ? page.models : []),
    );
    const unique = new Map<string, Record<string, unknown>>();
    for (const entry of records) {
      const model = normalizeV2ModelRecord(entry);
      if (model && typeof model === "object" && typeof (model as Record<string, unknown>).model_type === "string") unique.set(String((model as Record<string, unknown>).model_type), model as Record<string, unknown>);
    }
    const modelTypes = [...unique.keys()];
    await this.primeAvailability(modelTypes);
    const enriched = await this.enrichV2Models(modelTypes.map((modelType) => unique.get(modelType) as Record<string, unknown>));
    // One model with an incomplete declaration must not hide every other model.
    const models = enriched.flatMap((model) => {
      const parsed = modelSummarySchema.safeParse({ ...model, ...(output ? { main_output: output } : {}), availability: this.availability.get(String(model.model_type)) ?? "available" });
      if (!parsed.success) logger.warn({ event: "wangp.model_skipped", modelType: model.model_type, error: parsed.error }, "WanGP model has incomplete metadata");
      return parsed.success ? [parsed.data] : [];
    });
    return output ? models.map((model) => ({ ...model, output })) : models;
  }

  /** Compact search rows are completed from each model's `capabilities` metadata. */
  private async enrichV2Models(models: Record<string, unknown>[]) {
    const enriched = new Array<Record<string, unknown>>(models.length);
    let index = 0;
    const worker = async () => {
      while (index < models.length) {
        const current = index++;
        const model = models[current];
        if (!isCompactV2ModelRecord(model)) { enriched[current] = model; continue; }
        try {
          enriched[current] = { ...await this.v2Capabilities(String(model.model_type)), ...model };
        } catch (error) {
          logger.warn({ event: "wangp.model_metadata_failed", modelType: model.model_type, err: error }, "WanGP model metadata could not be loaded");
          enriched[current] = model;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AVAILABILITY_CONCURRENCY, models.length) }, worker));
    return enriched;
  }

  private v2Capabilities(modelType: string) {
    let pending = this.capabilities.get(modelType);
    if (!pending) {
      pending = this.callModelAction(modelType, "capabilities").then((value) => {
        const capabilities = record(value);
        return normalizeV2Metadata(capabilities.metadata ?? capabilities);
      });
      pending.catch(() => this.capabilities.delete(modelType));
      this.capabilities.set(modelType, pending);
    }
    return pending;
  }

  private async v2ListLoras(modelType: string) {
    const loras = await this.v2Pages(
      (cursor) => this.callModelAction(modelType, "loras", { limit: V2_PAGE_LIMIT, ...(cursor ? { cursor } : {}) }) as Promise<Record<string, unknown>>,
      (page) => (Array.isArray(page.loras) ? page.loras : []),
    );
    return { supported: true, loras: parseLoraCatalog(loras) };
  }

  private v2Definition(modelType: string) {
    let pending = this.definitions.get(modelType);
    if (!pending) {
      pending = (async () => {
        const definition = record(await this.callModelAction(modelType, "definition"));
        const hidden = Array.isArray(definition.other_declarations) ? definition.other_declarations : [];
        const properties = await Promise.all(["URLs", "metadata", "architecture", "inpaint_support", "inpaint_video_prompt_type", "model_modes", "inpaint_with_image_ref", "image_ref_inpaint"]
          .filter((key) => definition[key] === undefined && hidden.includes(key))
          .map(async (property) => {
            const result = record(await this.callModelAction(modelType, "definition", { property }));
            if (!(property in result)) throw new Error(`WanGP omitted the requested model declaration: ${property}`);
            return result;
          }));
        return Object.assign({}, definition, ...properties);
      })();
      pending.catch(() => this.definitions.delete(modelType));
      this.definitions.set(modelType, pending);
    }
    return pending;
  }

  private checkpointIndex() {
    this.checkpoints ??= config.WANGP_CKPTS_ROOT ? loadCheckpointIndex(config.WANGP_CKPTS_ROOT) : Promise.resolve(undefined);
    return this.checkpoints;
  }

  private async primeAvailability(modelTypes: string[]) {
    if (!await this.checkpointIndex()) return;
    const pending = modelTypes.filter((modelType) => !this.availability.has(modelType));
    let index = 0;
    const worker = async () => {
      while (index < pending.length) {
        const modelType = pending[index++];
        try {
          await this.v2Availability(modelType);
        } catch (error) {
          this.availability.set(modelType, "partial");
          logger.warn({ event: "wangp.availability_failed", modelType, err: error }, "WanGP model availability could not be determined");
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AVAILABILITY_CONCURRENCY, pending.length) }, worker));
  }

  /** MCP API v2 dropped availability, so installed weights are matched against WanGP's `ckpts` folder. */
  private async v2Availability(modelType: string) {
    const cached = this.availability.get(modelType);
    if (cached) return {
      status: cached,
      ...(cached === "missing" ? { reason: "WanGP has not downloaded this model." } : cached === "partial" ? { reason: "WanGP checkpoint declarations could not be loaded. Refresh models to retry." } : {}),
    };
    const index = await this.checkpointIndex();
    if (!index) return { status: "available" as const };
    const installed = await this.hasCheckpoint(modelType, index, new Set());
    const status = installed ? "available" as const : "missing" as const;
    this.availability.set(modelType, status);
    return { status, ...(installed ? {} : { reason: "WanGP has not downloaded this model." }) };
  }

  private async hasCheckpoint(modelType: string, index: CheckpointIndex, seen: Set<string>): Promise<boolean> {
    if (seen.has(modelType) || seen.size > 8) return false;
    seen.add(modelType);
    const definition = await this.v2Definition(modelType);
    for (const entry of checkpointEntries(definition)) {
      if (isCheckpointFile(entry)) { if (index.has(checkpointBasename(entry))) return true; }
      else if (await this.hasCheckpoint(entry, index, seen)) return true;
    }
    return false;
  }

  private async v2AsyncGeneration(flatSettings: boolean) {
    this.asyncGeneration ??= flatSettings
      ? Promise.resolve(waitSchemaAllowsAsync(this.toolInputSchemas?.get("wangp_generate")))
      : this.call("wangp_generate", { action: "generate", arguments: null })
        .then(asyncGenerationAllowed)
        .catch(() => false);
    return this.asyncGeneration;
  }

  private async listModelPages(baseArguments: Record<string, unknown>) {
    const models = new Map<string, z.infer<typeof modelListSchema>[number]>();
    for (let offset = 0; ; offset += MODEL_PAGE_SIZE) {
      const page = modelListSchema.parse(await this.call("wangp_list_models", { ...baseArguments, limit: MODEL_PAGE_SIZE, offset }));
      const previousSize = models.size;
      for (const model of page) models.set(model.modelType, model);
      if (page.length < MODEL_PAGE_SIZE || models.size === previousSize) break;
    }
    return [...models.values()];
  }

  private async loadTools() {
    if (this.toolNames && this.toolInputProperties) return;
    const tools = (await (await this.connect()).listTools()).tools;
    this.toolNames = new Set(tools.map((tool) => tool.name));
    this.toolInputProperties = new Map(tools.map((tool) => [tool.name, new Set(Object.keys(tool.inputSchema.properties ?? {}))]));
    this.toolInputSchemas = new Map(tools.map((tool) => [tool.name, tool.inputSchema]));
  }

  private async toolSupportsArguments(toolName: string, argumentsToCheck: string[]) {
    await this.loadTools();
    const properties = this.toolInputProperties?.get(toolName);
    return properties ? argumentsToCheck.every((argument) => properties.has(argument)) : false;
  }

  private async findTool(candidates: string[]) {
    await this.loadTools();
    return candidates.find((candidate) => this.toolNames?.has(candidate));
  }
}
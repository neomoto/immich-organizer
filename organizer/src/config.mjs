import { loadEmbeddingConfig } from "./embedding.mjs";

export const AI_PROVIDER_DIRECT = "direct";
export const AI_PROVIDER_ZAI_CODING_PLAN = "zai-coding-plan";
export const DEFAULT_CODING_PLAN_BASE = "https://api.z.ai/api/coding/paas/v4";
export const DEFAULT_DIRECT_BASE = "https://api.z.ai/api/paas/v4";
export const DEFAULT_CODING_PLAN_MODEL = "glm-5.3";
export const DEFAULT_DIRECT_MODEL = "glm-5v-turbo";
export const MCP_MODEL_LABEL = "zai-mcp-server@0.1.5 (bundled model)";
export const DEFAULT_VISION_MAX_TOKENS = 16_384;
export const DEFAULT_VISION_TIMEOUT_MS = 600_000;
export const DEFAULT_VISION_BATCH_SIZE = 4;
export const REASONING_EFFORTS = Object.freeze(["low", "medium", "high", "xhigh"]);

function value(env, ...names) {
  for (const name of names) {
    if (typeof env[name] === "string" && env[name].trim()) return env[name].trim();
  }
  return "";
}

function positiveInt(raw, fallback, maximum) {
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(parsed, maximum) : fallback;
}

export function normalizeReasoningEffort(raw) {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") {
    const error = Error("Invalid reasoningEffort");
    error.configuration = true;
    throw error;
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return "";
  if (!REASONING_EFFORTS.includes(normalized)) {
    const error = Error(`Unsupported VISION_REASONING_EFFORT: ${raw}`);
    error.configuration = true;
    throw error;
  }
  return normalized;
}

/**
 * Apply saved database provider overrides onto a loaded runtime config.
 * Vision transport must be updated before checking whether the HTTP vision
 * endpoint applies, otherwise switching from Coding Plan (mcp) to Direct
 * (http) would skip updating `vision.base` until a second save/restart.
 */
export function applySavedProviderConfig(aiConfig, saved = {}) {
  if (saved.mode) aiConfig.mode = saved.mode;
  if (saved.visionTransport) aiConfig.vision.transport = saved.visionTransport;
  aiConfig.keeper.mode = aiConfig.mode;
  aiConfig.vision.mode = aiConfig.mode;
  aiConfig.vision.batchSize = aiConfig.vision.transport === "http"
    ? (aiConfig.vision.batchSize > 1 ? aiConfig.vision.batchSize : DEFAULT_VISION_BATCH_SIZE)
    : 1;
  if (saved.textEndpoint) aiConfig.keeper.base = saved.textEndpoint;
  if (saved.textModel) aiConfig.keeper.model = saved.textModel;
  if (saved.visionEndpoint && aiConfig.vision.transport !== "mcp") aiConfig.vision.base = saved.visionEndpoint;
  if (saved.visionModel) aiConfig.vision.model = saved.visionModel;
  if (saved.reasoningEffort !== undefined) {
    const effort = normalizeReasoningEffort(saved.reasoningEffort);
    aiConfig.keeper.reasoningEffort = effort;
    aiConfig.vision.reasoningEffort = effort;
  }
  if (saved.key) {
    aiConfig.keeper.key = saved.key;
    aiConfig.vision.key = saved.key;
    aiConfig.visionMcp.key = saved.key;
  }
  return aiConfig;
}

/**
 * Resolve worker AI settings without reading any secret from disk or emitting
 * it. The same admin-owned key can authenticate Keeper text and the local Z.AI
 * MCP process, while direct mode retains the original OpenAI-compatible path.
 */
export function loadConfig(env = process.env) {
  const requested = value(env, "AI_PROVIDER").toLowerCase() || AI_PROVIDER_DIRECT;
  if (![AI_PROVIDER_DIRECT, "openai-compatible", AI_PROVIDER_ZAI_CODING_PLAN].includes(requested)) {
    const error = Error(`Unsupported AI_PROVIDER: ${requested}`);
    error.configuration = true;
    throw error;
  }
  const mode = requested === "openai-compatible" ? AI_PROVIDER_DIRECT : requested;
  const key = mode === AI_PROVIDER_ZAI_CODING_PLAN
    ? value(env, "Z_AI_API_KEY", "VISION_API_KEY")
    : value(env, "VISION_API_KEY", "Z_AI_API_KEY");
  const keySource = mode === AI_PROVIDER_ZAI_CODING_PLAN
    ? value(env, "Z_AI_API_KEY") ? "Z_AI_API_KEY" : key ? "VISION_API_KEY_ALIAS" : "missing"
    : value(env, "VISION_API_KEY") ? "VISION_API_KEY" : key ? "Z_AI_API_KEY_ALIAS" : "missing";
  const state = { textFailure: null, visionFailure: null, embeddingFailure: null };
  const embedding = loadEmbeddingConfig(env);
  const maxTokens = positiveInt(env.VISION_MAX_TOKENS, DEFAULT_VISION_MAX_TOKENS, 32_768);
  const timeoutMs = positiveInt(env.VISION_TIMEOUT_MS, DEFAULT_VISION_TIMEOUT_MS, 900_000);
  const batchSize = positiveInt(env.VISION_BATCH_SIZE, DEFAULT_VISION_BATCH_SIZE, 6);
  const reasoningEffort = normalizeReasoningEffort(value(env, "VISION_REASONING_EFFORT"));
  const keeper = mode === AI_PROVIDER_ZAI_CODING_PLAN
    ? {
        mode,
        base: value(env, "KEEPER_BASE_URL") || DEFAULT_CODING_PLAN_BASE,
        model: value(env, "KEEPER_MODEL") || DEFAULT_CODING_PLAN_MODEL,
        key,
        keySource,
        maxTokens,
        timeoutMs,
        reasoningEffort,
      }
    : {
        mode,
        base: value(env, "KEEPER_BASE_URL", "VISION_BASE_URL") || DEFAULT_DIRECT_BASE,
        model: value(env, "KEEPER_MODEL", "VISION_MODEL") || DEFAULT_DIRECT_MODEL,
        key,
        keySource,
        maxTokens,
        timeoutMs,
        reasoningEffort,
      };
  const vision = mode === AI_PROVIDER_ZAI_CODING_PLAN
    ? { mode, transport: "mcp", model: MCP_MODEL_LABEL, key, keySource, maxTokens, timeoutMs, reasoningEffort, batchSize: 1 }
    : {
        mode,
        transport: "http",
        base: value(env, "VISION_BASE_URL") || DEFAULT_DIRECT_BASE,
        model: value(env, "VISION_MODEL") || DEFAULT_DIRECT_MODEL,
        key,
        keySource,
        maxTokens,
        timeoutMs,
        reasoningEffort,
        batchSize,
      };
  return {
    mode,
    timeZone: value(env, "TZ") || "UTC",
    keeper,
    vision,
    embedding,
    visionMcp: {
      command: value(env, "Z_AI_MCP_COMMAND") || "zai-mcp-server",
      cwd: value(env, "Z_AI_MCP_CWD") || process.cwd(),
      timeoutMs: positiveInt(env.Z_AI_MCP_TIMEOUT_MS, 120_000, 300_000),
      key,
      keySource,
      model: MCP_MODEL_LABEL,
    },
    providerState: state,
    // Status is deliberately derived from booleans and non-sensitive labels.
    status() {
      const currentMode = this.mode;
      const textConfigured = !!(this.keeper.key && this.keeper.base);
      const visionConfigured = this.vision.transport === "mcp"
        ? !!this.visionMcp.key
        : !!(this.vision.key && this.vision.base);
      const configured = textConfigured || visionConfigured;
      const currentKeySource = this.keeper.key && this.keeper.key !== key ? "saved" : keySource;
      return {
        mode: currentMode,
        model: this.keeper.model,
        configured,
        keySource: currentKeySource,
        text: {
          configured: textConfigured,
          model: this.keeper.model,
          endpoint: this.keeper.base,
          failure: state.textFailure || (!textConfigured
            ? currentMode === AI_PROVIDER_ZAI_CODING_PLAN ? "Coding Plan text key is missing" : "Direct text provider key is missing"
            : null),
        },
        vision: {
          configured: visionConfigured,
          model: this.vision.model,
          transport: this.vision.transport,
          endpoint: this.vision.transport === "mcp" ? "zai-mcp-server" : this.vision.base,
          failure: state.visionFailure || (!visionConfigured
            ? currentMode === AI_PROVIDER_ZAI_CODING_PLAN ? "Vision MCP key is missing" : "Direct vision provider key is missing"
            : null),
        },
        embedding: {
          configured: !!this.embedding,
          model: this.embedding?.model || null,
          dims: this.embedding?.dim || null,
          endpoint: this.embedding?.base || null,
          failure: this.embedding ? state.embeddingFailure || null : "Embedding provider is not configured",
        },
      };
    },
  };
}

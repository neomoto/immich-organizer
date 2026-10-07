// On-device multimodal embeddings. A llama-server instance on the NAS serves
// EmbeddingGemma 2 (`gemma-embedding2`), whose text and image inputs share one
// 768-dimensional space. Vectors are Matryoshka-truncated and re-normalized to
// `dim` dimensions before storage; queries and stored images must use the same
// model label and dimension.

export const DEFAULT_EMBEDDING_MODEL = "embeddinggemma-2";
export const DEFAULT_EMBEDDING_DIM = 256;
export const EMBEDDING_DIMS = new Set([128, 256, 512, 768]);
// EmbeddingGemma 2 asymmetric retrieval prefix from the model card.
export const SEARCH_QUERY_PREFIX = "task: search result | query: ";
export const EMBEDDING_MIN_SIMILARITY = 0.62;

export function loadEmbeddingConfig(env = process.env) {
  const base = String(env.EMBEDDING_API_BASE || "").trim().replace(/\/+$/, "");
  if (!base) return null;
  const dim = Number(env.EMBEDDING_DIM);
  const minSimilarity = Number(env.EMBEDDING_MIN_SIMILARITY);
  return {
    base,
    model: String(env.EMBEDDING_MODEL || "").trim() || DEFAULT_EMBEDDING_MODEL,
    dim: EMBEDDING_DIMS.has(dim) ? dim : DEFAULT_EMBEDDING_DIM,
    key: String(env.EMBEDDING_API_KEY || "").trim(),
    minSimilarity:
      Number.isFinite(minSimilarity) && minSimilarity > 0 && minSimilarity < 1
        ? minSimilarity
        : EMBEDDING_MIN_SIMILARITY,
    timeoutMs: 15_000,
  };
}

/**
 * Matryoshka truncation: keep the leading `dim` components and L2-normalize.
 * The model card requires re-normalization after slicing; skipping it silently
 * degrades cosine ranking.
 */
export function truncateNormalize(vector, dim) {
  if (!Array.isArray(vector) || vector.length < dim) throw Error("Embedding vector is too short");
  const head = vector.slice(0, dim);
  const norm = Math.sqrt(head.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(norm) || norm === 0) throw Error("Embedding vector is not finite");
  return head.map((value) => Number((value / norm).toFixed(6)));
}

async function requestEmbedding(config, input, fetcher) {
  const r = await fetcher(`${config.base}/embeddings`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(config.key ? { Authorization: `Bearer ${config.key}` } : {}),
    },
    body: JSON.stringify({ model: config.model, input }),
    signal: AbortSignal.timeout(config.timeoutMs || 15_000),
  });
  if (!r.ok) {
    const error = Error(`Embedding provider HTTP ${r.status}`);
    error.retryable = r.status === 429 || r.status >= 500;
    throw error;
  }
  const body = await r.json();
  const vector = body?.data?.[0]?.embedding;
  if (
    !Array.isArray(vector) ||
    !vector.length ||
    vector.some((value) => typeof value !== "number" || !Number.isFinite(value))
  ) {
    throw Error("Embedding provider returned no usable vector");
  }
  return truncateNormalize(vector, config.dim);
}

/** Embed one text input. Task prefixes are the caller's responsibility. */
export function embedText(config, text, fetcher = fetch) {
  return requestEmbedding(config, [text], fetcher);
}

/**
 * Embed one image. llama-server accepts the OpenAI-style wrapped content
 * array; each `{"content": [...]}` object produces exactly one embedding.
 */
export function embedImage(config, dataUrl, fetcher = fetch) {
  return requestEmbedding(
    config,
    [{ content: [{ type: "image_url", image_url: { url: dataUrl } }] }],
    fetcher,
  );
}

export function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    dot += a[index] * b[index];
    na += a[index] * a[index];
    nb += b[index] * b[index];
  }
  const denominator = Math.sqrt(na) * Math.sqrt(nb);
  return denominator ? dot / denominator : 0;
}

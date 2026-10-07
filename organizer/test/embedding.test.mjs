import test from "node:test";
import assert from "node:assert/strict";
import {
  cosine,
  embedImage,
  embedText,
  loadEmbeddingConfig,
  truncateNormalize,
  SEARCH_QUERY_PREFIX,
} from "../src/embedding.mjs";

const vector = (value, length = 768) => Array.from({ length }, (_, index) => (index % 2 ? -value : value));

function responder(payload, capture) {
  return async (url, init) => {
    capture.url = String(url);
    capture.body = JSON.parse(init.body);
    capture.headers = init.headers;
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: [{ embedding: payload }] }),
    };
  };
}

const config = { base: "http://127.0.0.1:8090/v1", model: "embeddinggemma-2", dim: 256, key: "k", timeoutMs: 1000 };

test("loadEmbeddingConfig is disabled without a base and enforces supported dims", () => {
  assert.equal(loadEmbeddingConfig({}), null);
  assert.equal(loadEmbeddingConfig({ EMBEDDING_API_BASE: "  " }), null);
  const enabled = loadEmbeddingConfig({
    EMBEDDING_API_BASE: "http://nas:8090/v1///",
    EMBEDDING_MODEL: "eg2",
    EMBEDDING_DIM: "333",
  });
  assert.equal(enabled.base, "http://nas:8090/v1");
  assert.equal(enabled.model, "eg2");
  assert.equal(enabled.dim, 256);
  assert.equal(loadEmbeddingConfig({ EMBEDDING_API_BASE: "http://x", EMBEDDING_DIM: "512" }).dim, 512);
  assert.equal(loadEmbeddingConfig({ EMBEDDING_API_BASE: "http://x", EMBEDDING_MIN_SIMILARITY: "0.7" }).minSimilarity, 0.7);
  assert.equal(loadEmbeddingConfig({ EMBEDDING_API_BASE: "http://x" }).minSimilarity, 0.62);
});

test("truncateNormalize keeps the head, renormalizes, and rejects unusable input", () => {
  const raw = vector(0.5, 768);
  const truncated = truncateNormalize(raw, 256);
  assert.equal(truncated.length, 256);
  const norm = Math.sqrt(truncated.reduce((sum, value) => sum + value * value, 0));
  assert.ok(Math.abs(norm - 1) < 1e-3);
  // Alternating sign keeps direction, so the truncated vector stays normalized
  // rather than collapsing to a rescaled copy.
  assert.ok(truncated.every((value) => Math.abs(Math.abs(value) - norm / Math.sqrt(256)) < 1e-6));
  assert.throws(() => truncateNormalize([0.1, 0.2], 256), /too short/);
  assert.throws(() => truncateNormalize(new Array(256).fill(0), 256), /not finite/);
  assert.throws(() => truncateNormalize(new Array(256).fill(Number.NaN), 256), /not finite/);
});

test("embedText sends one plain string input and returns a truncated vector", async () => {
  const capture = {};
  const result = await embedText(config, SEARCH_QUERY_PREFIX + "a dog on the beach", responder(vector(0.25), capture));
  assert.equal(capture.url, "http://127.0.0.1:8090/v1/embeddings");
  assert.equal(capture.body.model, "embeddinggemma-2");
  assert.deepEqual(capture.body.input, ["task: search result | query: a dog on the beach"]);
  assert.equal(capture.headers.Authorization, "Bearer k");
  assert.equal(result.length, 256);
});

test("embedImage sends the OpenAI-style wrapped content array", async () => {
  const capture = {};
  const dataUrl = "data:image/jpeg;base64,AAAA";
  const result = await embedImage({ ...config, key: "" }, dataUrl, responder(vector(0.25), capture));
  assert.deepEqual(capture.body.input, [
    { content: [{ type: "image_url", image_url: { url: dataUrl } }] },
  ]);
  assert.equal(capture.headers.Authorization, undefined);
  assert.equal(result.length, 256);
});

test("provider errors are classified and malformed vectors rejected", async () => {
  const failure = async () => ({ ok: false, status: 503, json: async () => ({}) });
  await assert.rejects(() => embedText(config, "x", failure), /HTTP 503/);
  const badPayload = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ embedding: [0.1] }] }) });
  await assert.rejects(() => embedText(config, "x", badPayload), /too short/);
  const noPayload = async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) });
  await assert.rejects(() => embedText(config, "x", noPayload), /no usable vector/);
});

test("cosine separates aligned from orthogonal vectors and is symmetric", () => {
  assert.ok(Math.abs(cosine([1, 0], [1, 0]) - 1) < 1e-12);
  assert.ok(Math.abs(cosine([1, 0], [0, 1])) < 1e-12);
  assert.ok(cosine([1, 0], [-1, 0]) + 1 < 1e-12);
  assert.equal(cosine([0.2, 0.3], [0.9, 0.1]), cosine([0.9, 0.1], [0.2, 0.3]));
  assert.equal(cosine([], []), 0);
});

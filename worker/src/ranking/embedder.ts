import path from "node:path";
import { repoRoot } from "@outcome/db";

/** Turns texts into unit-length vectors, so a dot product is cosine similarity. */
export type Embedder = {
  /** Recorded on each score row, prefixed with "local:". */
  model: string;
  embed(texts: string[]): Promise<Float32Array[]>;
};

export const LOCAL_EMBEDDING_MODEL = "Xenova/bge-small-en-v1.5";

/**
 * A small embedding model that runs on this machine with ONNX Runtime: free, no API key.
 * The first run downloads about 33 MB from Hugging Face into .cache/models (gitignored).
 */
export async function createLocalEmbedder(model = LOCAL_EMBEDDING_MODEL): Promise<Embedder> {
  const { pipeline, env } = await import("@huggingface/transformers");
  env.cacheDir = path.join(repoRoot(), ".cache", "models");
  const extract = await pipeline("feature-extraction", model, { dtype: "q8" });
  return {
    model,
    async embed(texts) {
      const out: Float32Array[] = [];
      for (let i = 0; i < texts.length; i += 32) {
        const batch = texts.slice(i, i + 32);
        // BGE models are trained with CLS pooling.
        const tensor = await extract(batch, { pooling: "cls", normalize: true });
        const [rows, dims] = tensor.dims as [number, number];
        const data = tensor.data as Float32Array;
        for (let r = 0; r < rows; r++) out.push(data.slice(r * dims, (r + 1) * dims));
      }
      return out;
    },
  };
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

export function meanVector(vectors: Float32Array[]): Float32Array | null {
  if (!vectors.length) return null;
  const out = new Float32Array(vectors[0]!.length);
  for (const v of vectors) for (let i = 0; i < v.length; i++) out[i]! += v[i]!;
  let norm = 0;
  for (const x of out) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < out.length; i++) out[i]! /= norm;
  return out;
}

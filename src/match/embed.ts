import { fileURLToPath } from "node:url";

/** Turns texts into unit-length vectors. The default runs a small open-source model in-process. */
export type Embedder = (texts: string[]) => Promise<Float32Array[]>;

export const MODEL = "Xenova/all-MiniLM-L6-v2"; // sentence-transformers/all-MiniLM-L6-v2, Apache-2.0, 384 dimensions
export const DIMS = 384;
const MODELS_DIR = fileURLToPath(new URL("../../models/", import.meta.url));

let pipe: Promise<(texts: string[], o: object) => Promise<{ data: Float32Array; dims: number[] }>> | null = null;

/** all-MiniLM-L6-v2 (8-bit ONNX, 23 MB, downloaded into models/ by `npm run model`). Loaded on first use, about 150 MB of memory. */
export const localEmbedder: Embedder = async (texts) => {
  if (!texts.length) return [];
  pipe ??= (async () => {
    const { pipeline, env } = await import("@huggingface/transformers");
    env.localModelPath = MODELS_DIR;
    env.allowRemoteModels = false;
    // Small-server settings: one thread, and no memory arena (the arena grows to hundreds of MB on long texts).
    const session_options = { intraOpNumThreads: 1, interOpNumThreads: 1, enableCpuMemArena: false, enableMemPattern: false };
    return (await pipeline("feature-extraction", MODEL, { dtype: "q8", session_options } as never)) as never;
  })();
  // One text at a time: padded batches of long postings use far more memory (about 550 MB vs 300 MB) and are no faster.
  const run = await pipe;
  const vectors: Float32Array[] = [];
  for (const t of texts) vectors.push((await run([t], { pooling: "mean", normalize: true })).data.slice(0, DIMS));
  return vectors;
};

export const toBytes = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
export function fromBytes(b: Uint8Array): Float32Array {
  const copy = new Uint8Array(b); // aligned copy
  return new Float32Array(copy.buffer, 0, copy.byteLength / 4);
}

export function dot(a: Float32Array, b: Float32Array, bOffset = 0): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[bOffset + i];
  return s;
}

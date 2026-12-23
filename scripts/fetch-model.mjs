// Downloads the open-source embedding model used for resume matching into models/ (about 23 MB).
// Model: sentence-transformers/all-MiniLM-L6-v2 (Apache-2.0), ONNX 8-bit build from Xenova/all-MiniLM-L6-v2.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "Xenova/all-MiniLM-L6-v2";
const REV = "main";
const FILES = ["config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "onnx/model_quantized.onnx"];
const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "models", REPO);

for (const f of FILES) {
  const out = join(dir, f);
  if (existsSync(out)) continue;
  const res = await fetch(`https://huggingface.co/${REPO}/resolve/${REV}/${f}`);
  if (!res.ok) throw new Error(`Download failed for ${f}: HTTP ${res.status}`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  console.log(`Downloaded ${f}`);
}
console.log(`Model ready in ${dir}`);

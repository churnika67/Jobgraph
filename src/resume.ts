import { extractText, getDocumentProxy } from "unpdf";

export const RESUME_MAX_BYTES = 2 * 1024 * 1024;

/** Reads the text out of an uploaded resume. Accepts PDF (checked by its bytes, not its name) or plain text. */
export async function readResume(bytes: Uint8Array, filename: string): Promise<string> {
  const isPdf = bytes.length > 4 && String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-";
  let text: string;
  if (isPdf) {
    const pdf = await getDocumentProxy(bytes.slice());
    const r = await extractText(pdf, { mergePages: true });
    text = Array.isArray(r.text) ? r.text.join("\n") : r.text;
  } else if (/\.(txt|md)$/i.test(filename)) {
    text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } else {
    throw new Error("Upload your resume as a PDF or a .txt file.");
  }
  text = text.replace(/\u0000/g, "").replace(/[ \t]+/g, " ").trim();
  if (text.length < 50) throw new Error("We couldn't read any text in that file. If it's a scanned PDF, export it as a text PDF.");
  return text.slice(0, 50_000);
}

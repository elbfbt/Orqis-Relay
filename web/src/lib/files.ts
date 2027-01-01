/** Browser-side file handling. Text never leaves the iPad except as chat context. */

export type Attachment = { name: string; kind: "text" | "image"; text?: string; dataUrl?: string; tokens: number };

/** Rough token estimate (~4 characters per token), labelled as an estimate. */
export function estimateTokens(text: string): number {
  return Math.ceil((text ?? "").length / 4);
}
export const formatTokens = (n: number): string => `about ${Math.round(n).toLocaleString()} tokens`;

/** A vision model still has a context window: warn before sending. */
export function tooBigForModel(tokens: number, context: number): boolean {
  if (!context) return false; // unknown context: do not claim it fits or not
  return tokens > Math.floor(context * 0.6);
}

export const TEXT_EXTENSIONS = ["txt", "md", "csv", "json", "log"];
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"];

export function extension(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1].toLowerCase() : "";
}
export function isTextFile(name: string): boolean { return TEXT_EXTENSIONS.includes(extension(name)); }
export function isImageFile(name: string): boolean { return IMAGE_EXTENSIONS.includes(extension(name)); }
export function isPdf(name: string): boolean { return extension(name) === "pdf"; }
export function isDocx(name: string): boolean { return extension(name) === "docx"; }
export function safeName(name: string): string {
  return name.replace(/[\\/]/g, "_").replace(/\.\./g, "_").slice(0, 120);
}

/** Extract text from txt/md/csv/json, PDF.js and docx (mammoth). */
export async function extractText(file: File): Promise<string> {
  const ext = extension(file.name);
  if (TEXT_EXTENSIONS.includes(ext)) return (await file.text()).slice(0, 500_000);
  if (ext === "pdf") {
    const pdfjs = await import("pdfjs-dist");
    // Vite serves the worker as a URL; no CDN, no remote asset.
    const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const pages: string[] = [];
    for (let i = 1; i <= Math.min(doc.numPages, 60); i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
    }
    const text = pages.join("\n").trim();
    if (!text) throw new Error("This PDF has no selectable text. It may be a scan, so add it as an image for a vision model.");
    return text.slice(0, 500_000);
  }
  if (ext === "docx") {
    const mammoth = await import("mammoth/mammoth.browser");
    const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return result.value.slice(0, 500_000);
  }
  throw new Error(`Unsupported file type: ${ext || "unknown"}`);
}

/** Downscale an image before upload so large photos do not blow the context. */
export async function downscaleImage(file: File, maxPx = 1536): Promise<{ dataUrl: string; tokens: number }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxPx / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Image processing is unavailable");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  // Rough vision-token estimate from tile count, labelled as an estimate.
  const tiles = Math.ceil(canvas.width / 512) * Math.ceil(canvas.height / 512);
  return { dataUrl, tokens: tiles * 250 };
}

/** @param {File} file @param {{ vision: boolean, context: number }} model */
export async function prepareAttachment(file: File, model: { vision: boolean; context: number }): Promise<{ attachment?: Attachment; error?: string; needsVision?: boolean }> {
  const name = safeName(file.name);
  if (file.size > 20 * 1024 * 1024) return { error: `${name} is larger than 20 MB` };
  if (isImageFile(name)) {
    if (!model.vision) return { needsVision: true, error: `${name} needs a model that reads images. Switch to a vision model, or remove the image.` };
    const { dataUrl, tokens } = await downscaleImage(file);
    return { attachment: { name, kind: "image", dataUrl, tokens } };
  }
  if (isTextFile(name) || isPdf(name) || isDocx(name)) {
    try {
      const text = await extractText(file);
      const tokens = estimateTokens(text);
      return { attachment: { name, kind: "text", text, tokens } };
    } catch (e) { return { error: e instanceof Error ? e.message : "Could not read this file" }; }
  }
  return { error: `${name} is not a supported file type` };
}

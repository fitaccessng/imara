import JSZip from "jszip";
import type { ScannedOcrPage } from "../../document-tools/ocr";
import type { ScanPage } from "./scanDraft";

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const PAGE_PADDING = 28;

async function imageAsJpeg(blob: Blob): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("Could not prepare this scan for the PDF.");
  }
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const jpeg = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blobResult) => (blobResult ? resolve(blobResult) : reject(new Error("Could not prepare this scan for the PDF."))),
      "image/jpeg",
      0.92,
    );
  });
  canvas.width = 0;
  canvas.height = 0;
  return new Uint8Array(await jpeg.arrayBuffer());
}

function searchableText(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\x20-\x7E]/g, "")
    .trim();
}

export async function createScannedPdf(pages: ScanPage[], ocrPages?: ScannedOcrPage[]) {
  if (!pages.length) throw new Error("Add at least one page before creating a PDF.");
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const font = ocrPages?.length ? await pdf.embedFont(StandardFonts.Helvetica) : undefined;

  for (const [index, scanPage] of pages.entries()) {
    const imageData = await imageAsJpeg(scanPage.blob);
    const image = await pdf.embedJpg(imageData);
    const scale = Math.min(
      (PAGE_WIDTH - PAGE_PADDING * 2) / image.width,
      (PAGE_HEIGHT - PAGE_PADDING * 2) / image.height,
    );
    const width = image.width * scale;
    const height = image.height * scale;
    const x = (PAGE_WIDTH - width) / 2;
    const y = (PAGE_HEIGHT - height) / 2;
    const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    page.drawImage(image, { x, y, width, height });

    const ocrPage = ocrPages?.[index];
    if (!font || !ocrPage || !ocrPage.width || !ocrPage.height) continue;
    const scaleX = width / ocrPage.width;
    const scaleY = height / ocrPage.height;
    for (const word of ocrPage.words) {
      const text = searchableText(word.text);
      if (!text) continue;
      const wordHeight = (word.bbox.y1 - word.bbox.y0) * scaleY;
      if (wordHeight <= 0) continue;
      page.drawText(text, {
        x: x + word.bbox.x0 * scaleX,
        y: y + height - word.bbox.y1 * scaleY,
        size: Math.max(1, wordHeight),
        font,
        color: rgb(0, 0, 0),
        opacity: 0,
      });
    }
  }
  return new Blob([await pdf.save()], { type: "application/pdf" });
}

function escapeXml(text: string) {
  return text.replace(/[<>&"']/g, (character) => {
    switch (character) {
      case "<": return "&lt;";
      case ">": return "&gt;";
      case "&": return "&amp;";
      case '"': return "&quot;";
      default: return "&apos;";
    }
  });
}

export async function createTextDocx(text: string) {
  const archive = new JSZip();
  const paragraphs = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`)
    .join("");
  archive.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  archive.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  archive.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
  );
  return archive.generateAsync({
    type: "blob",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}

export function downloadScanFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

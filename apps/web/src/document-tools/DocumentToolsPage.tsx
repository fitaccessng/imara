import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { PDFDocument } from "pdf-lib";
import JSZip from "jszip";
import { renderDocxAsPdf } from "./DocxPagePreview";
import {
  AlertCircle,
  ArrowRight,
  Camera,
  Check,
  ChevronDown,
  Download,
  FileImage,
  FileText,
  Files,
  Image,
  LoaderCircle,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Link } from "react-router-dom";

type Conversion = "images-pdf" | "pdf-images" | "docx-pdf" | "pdf-docx";
type Artifact = { name: string; blob: Blob; url: string };

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 8;
const MAX_PDF_PAGES = 40;
const MAX_BATCH_BYTES = 60 * 1024 * 1024;
const MAX_RENDERED_PAGES = 60;
const MAX_RENDERED_PIXELS = 40_000_000;
const MAX_IMAGE_PIXELS = 40_000_000;

const conversions: Array<{
  id: Conversion;
  label: string;
  detail: string;
  accept: string;
  icon: typeof FileText;
}> = [
  {
    id: "images-pdf",
    label: "Images to PDF",
    detail: "JPG, PNG, WebP",
    accept: "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp",
    icon: Image,
  },
  {
    id: "pdf-images",
    label: "PDF to Images",
    detail: "PNG or JPEG zip",
    accept: "application/pdf,.pdf",
    icon: FileImage,
  },
  {
    id: "docx-pdf",
    label: "Docs to PDF",
    detail: "DOCX layout render",
    accept:
      ".doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    icon: FileText,
  },
  {
    id: "pdf-docx",
    label: "PDF to Word",
    detail: "Page-faithful DOCX",
    accept: "application/pdf,.pdf",
    icon: FileText,
  },
];

const safeName = (name: string) =>
  name
    .replace(/\.[^.]+$/, "")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .slice(0, 70) || "document";

function makeImageDocx(pages: Array<{ bytes: Uint8Array; width: number; height: number }>) {
  const firstPage = pages[0];
  const lastPage = pages[pages.length - 1];
  if (!firstPage || !lastPage) throw new Error("No PDF pages were available to convert.");

  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
  );
  const sectionProperties = (page: typeof firstPage, nextPage: boolean) => {
    const scale = Math.min(1, 1584 / Math.max(page.width, page.height));
    const widthTwips = Math.round(page.width * scale * 20);
    const heightTwips = Math.round(page.height * scale * 20);
    return `<w:sectPr>${nextPage ? '<w:type w:val="nextPage"/>' : ""}<w:pgSz w:w="${widthTwips}" w:h="${heightTwips}"/><w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`;
  };
  const documentPages = pages
    .map((page, index) => {
      const scale = Math.min(1, 1584 / Math.max(page.width, page.height));
      const width = Math.round(page.width * scale * 12700);
      const height = Math.round(page.height * scale * 12700);
      const section = index < pages.length - 1 ? sectionProperties(page, true) : "";
      return `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/>${section}</w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${width}" cy="${height}"/><wp:docPr id="${index + 1}" name="Page ${index + 1}" descr="Full-page image from the original PDF"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${index + 1}" name="Page ${index + 1}.png" descr="Full-page image from the original PDF"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId${index + 1}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    })
    .join("");
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${documentPages}${sectionProperties(lastPage, false)}</w:body></w:document>`
  );
  const relationships = pages
    .map(
      (_, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/page-${String(index + 1).padStart(3, "0")}.png"/>`
    )
    .join("");
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`
  );
  pages.forEach((page, index) =>
    zip.file(`word/media/page-${String(index + 1).padStart(3, "0")}.png`, page.bytes)
  );
  return zip.generateAsync({
    type: "blob",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}

async function toPdfFromImage(file: File, pixelBudget: { used: number }) {
  const bitmap = await createImageBitmap(file);
  const pixelCount = bitmap.width * bitmap.height;
  bitmap.close();
  if (pixelCount > 25_000_000) {
    throw new Error(`${file.name} is too large to safely convert in this browser.`);
  }
  if (pixelBudget.used + pixelCount > MAX_IMAGE_PIXELS) {
    throw new Error(
      "The selected images exceed the safe combined pixel limit. Choose fewer or smaller images."
    );
  }
  pixelBudget.used += pixelCount;
  const bytes = await file.arrayBuffer();
  let pdf: PDFDocument;
  let embedded: Awaited<ReturnType<PDFDocument["embedJpg"]>>;
  if (file.type === "image/jpeg" || /\.jpe?g$/i.test(file.name)) {
    pdf = await PDFDocument.create();
    embedded = await pdf.embedJpg(bytes);
  } else {
    pdf = await PDFDocument.create();
    if (file.type === "image/png" || /\.png$/i.test(file.name)) {
      embedded = await pdf.embedPng(bytes);
    } else {
      const convertedBitmap = await createImageBitmap(file);
      try {
        const canvas = document.createElement("canvas");
        canvas.width = convertedBitmap.width;
        canvas.height = convertedBitmap.height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Your browser could not create an image canvas.");
        context.drawImage(convertedBitmap, 0, 0);
        const converted = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (blob) => (blob ? resolve(blob) : reject(new Error("Could not decode this image."))),
            "image/png"
          )
        );
        embedded = await pdf.embedPng(await converted.arrayBuffer());
        canvas.width = 0;
        canvas.height = 0;
      } finally {
        convertedBitmap.close();
      }
    }
  }
  const scale = Math.min(1, 1000 / Math.max(embedded.width, embedded.height));
  const width = embedded.width * scale;
  const height = embedded.height * scale;
  const page = pdf.addPage([width, height]);
  page.drawImage(embedded, { x: 0, y: 0, width, height });
  return new Blob([await pdf.save()], { type: "application/pdf" });
}

async function loadPdf(file: File) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const task = pdfjs.getDocument({ data: await file.arrayBuffer() });
  const pdf = await task.promise;
  if (pdf.numPages > MAX_PDF_PAGES) {
    await pdf.destroy();
    throw new Error(
      `${file.name} has ${pdf.numPages} pages. This browser tool supports up to ${MAX_PDF_PAGES} at a time.`
    );
  }
  return { pdf, task };
}

async function addPdfPages(
  file: File,
  format: "png" | "jpeg",
  zip: JSZip,
  progress: (value: number) => void,
  offset: number,
  total: number,
  pixelBudget: { used: number }
) {
  const { pdf } = await loadPdf(file);
  const mime = format === "png" ? "image/png" : "image/jpeg";
  try {
    for (let index = 1; index <= pdf.numPages; index += 1) {
      const page = await pdf.getPage(index);
      const viewport = page.getViewport({ scale: 1.25 });
      const pixelCount = Math.ceil(viewport.width) * Math.ceil(viewport.height);
      if (pixelCount > 8_000_000 || pixelBudget.used + pixelCount > MAX_RENDERED_PIXELS) {
        throw new Error(
          `Page ${index} is too large to render safely. Try a smaller PDF or split the batch.`
        );
      }
      pixelBudget.used += pixelCount;
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Your browser could not create an image canvas.");
      await page.render({ canvasContext: context, viewport }).promise;
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (value) =>
            value ? resolve(value) : reject(new Error(`Could not export page ${index}.`)),
          mime,
          0.92
        )
      );
      zip.file(
        `${safeName(file.name)}/page-${String(index).padStart(3, "0")}.${format}`,
        blob
      );
      page.cleanup();
      canvas.width = 0;
      canvas.height = 0;
      progress(Math.round(((offset + index / pdf.numPages) / total) * 100));
    }
    return pdf.numPages;
  } finally {
    await pdf.destroy();
  }
}

async function pdfToDocx(file: File, progress: (value: number) => void, offset: number, total: number) {
  const { pdf } = await loadPdf(file);
  const pages: Array<{ bytes: Uint8Array; width: number; height: number }> = [];
  const pixelBudget = { used: 0 };
  try {
    for (let i = 1; i <= pdf.numPages; i += 1) {
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale: 1.25 });
      const pixels = Math.ceil(viewport.width) * Math.ceil(viewport.height);
      if (pixels > 8_000_000 || pixelBudget.used + pixels > MAX_RENDERED_PIXELS) {
        throw new Error(
          "The selected PDF exceeds the safe page-image limit. Split it into smaller files."
        );
      }
      pixelBudget.used += pixels;
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Your browser could not create an image canvas.");
      await page.render({ canvasContext: context, viewport, background: "rgb(255,255,255)" })
        .promise;
      const image = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (result) =>
            result ? resolve(result) : reject(new Error(`PDF page ${i} could not be exported.`)),
          "image/png"
        )
      );
      pages.push({
        bytes: new Uint8Array(await image.arrayBuffer()),
        width: viewport.width / 1.25,
        height: viewport.height / 1.25,
      });
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();
      progress(Math.round(((offset + i / pdf.numPages) / total) * 100));
    }
  } finally {
    await pdf.destroy();
  }
  return makeImageDocx(pages);
}

async function docxToPdf(file: File, progress: (value: number) => void, offset: number, total: number) {
  return renderDocxAsPdf(file, (page, pageCount) => {
    progress(Math.round(((offset + page / pageCount) / total) * 100));
  });
}

export function DocumentToolsPage() {
  const [conversion, setConversion] = useState<Conversion>("images-pdf");
  const [files, setFiles] = useState<File[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const [working, setWorking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [format, setFormat] = useState<"png" | "jpeg">("png");
  const inputRef = useRef<HTMLInputElement>(null);
  const active = conversions.find((item) => item.id === conversion)!;

  useEffect(
    () => () => artifacts.forEach((artifact) => URL.revokeObjectURL(artifact.url)),
    [artifacts]
  );

  function chooseConversion(next: Conversion) {
    setConversion(next);
    setFiles([]);
    setError("");
    setArtifacts([]);
    setProgress(0);
  }

  function acceptFiles(incoming: FileList | File[]) {
    const list = Array.from(incoming);
    setError("");
    if (list.length > MAX_FILES) {
      setFiles([]);
      setError(`Choose no more than ${MAX_FILES} files at once.`);
      return;
    }
    if (list.reduce((total, file) => total + file.size, 0) > MAX_BATCH_BYTES) {
      setFiles([]);
      setError("The selected batch is over 60 MB. Choose fewer or smaller files.");
      return;
    }
    const supported = list.filter(
      (file) =>
        file.size <= MAX_FILE_BYTES &&
        (conversion === "images-pdf"
          ? ["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
            /\.(jpe?g|png|webp)$/i.test(file.name)
          : conversion === "docx-pdf"
            ? file.name.toLowerCase().endsWith(".docx")
            : file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"))
    );
    if (supported.length !== list.length) {
      setFiles([]);
      setError(
        "One or more files are unsupported or over 25 MB. Use JPEG, PNG or WebP images, DOCX documents, or PDFs as selected. Legacy .doc files must be saved as .docx first."
      );
      return;
    }
    if (conversion === "pdf-images" && list.length > 4) {
      setFiles([]);
      setError("Choose up to 4 PDFs for image export.");
      return;
    }
    setFiles(supported);
    setArtifacts([]);
    setProgress(0);
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    if (event.currentTarget.files) acceptFiles(event.currentTarget.files);
    event.currentTarget.value = "";
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files) acceptFiles(event.dataTransfer.files);
  }

  async function convert() {
    if (!files.length || working) return;
    setWorking(true);
    setError("");
    setArtifacts([]);
    setProgress(0);
    const results: Array<{ name: string; blob: Blob }> = [];
    try {
      if (conversion === "images-pdf") {
        const pixelBudget = { used: 0 };
        if (files.length > 1) {
          const pdf = await PDFDocument.create();
          for (const [i, file] of files.entries()) {
            const blob = await toPdfFromImage(file, pixelBudget);
            const part = await PDFDocument.load(await blob.arrayBuffer());
            const pages = await pdf.copyPages(part, part.getPageIndices());
            pages.forEach((page) => pdf.addPage(page));
            setProgress(Math.round(((i + 1) / files.length) * 100));
          }
          results.push({
            name: "images-combined.pdf",
            blob: new Blob([await pdf.save()], { type: "application/pdf" }),
          });
        } else {
          results.push({
            name: `${safeName(files[0].name)}.pdf`,
            blob: await toPdfFromImage(files[0], pixelBudget),
          });
        }
        setProgress(100);
      } else if (conversion === "docx-pdf") {
        for (const [i, file] of files.entries()) {
          const blob = await docxToPdf(file, setProgress, i, files.length);
          results.push({ name: `${safeName(file.name)}.pdf`, blob });
        }
      } else if (conversion === "pdf-docx") {
        for (const [i, file] of files.entries()) {
          const blob = await pdfToDocx(file, setProgress, i, files.length);
          results.push({ name: `${safeName(file.name)}.docx`, blob });
        }
      } else {
        let totalPages = 0;
        const zip = new JSZip();
        const pixelBudget = { used: 0 };
        for (const file of files) {
          const { pdf } = await loadPdf(file);
          totalPages += pdf.numPages;
          await pdf.destroy();
          if (totalPages > MAX_RENDERED_PAGES) {
            throw new Error(
              `This batch has more than ${MAX_RENDERED_PAGES} pages. Split it into smaller batches.`
            );
          }
        }
        for (const [i, file] of files.entries()) {
          await addPdfPages(file, format, zip, setProgress, i, files.length, pixelBudget);
          setProgress(Math.round(((i + 1) / files.length) * 100));
        }
        results.push({ name: "pdf-pages.zip", blob: await zip.generateAsync({ type: "blob" }) });
      }
      const finalResults =
        results.length > 1
          ? [{ name: "imara-converted-files.zip", blob: await zipResults(results) }]
          : results;
      setArtifacts(
        finalResults.map((item) => ({ ...item, url: URL.createObjectURL(item.blob) }))
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "The file could not be converted. Please try another file."
      );
    } finally {
      setWorking(false);
    }
  }

  async function zipResults(results: Array<{ name: string; blob: Blob }>) {
    const zip = new JSZip();
    results.forEach((result) => zip.file(result.name, result.blob));
    return zip.generateAsync({ type: "blob" });
  }

  const totalSizeMb = (
    files.reduce((sum, file) => sum + file.size, 0) /
    (1024 * 1024)
  ).toFixed(2);

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      {/* Sticky Minimal Top Bar */}
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#16834A] text-white shadow-2xs">
              <Files size={16} />
            </span>
            <div>
              <p className="text-sm font-semibold tracking-tight text-slate-950">
                Document Tools
              </p>
              <p className="hidden text-xs text-slate-500 sm:block">
                Local browser conversion
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#16834A]/25 bg-[#16834A]/10 px-2.5 py-1 text-xs font-medium text-[#16834A]">
            <ShieldCheck size={14} />
            <span>On-device only</span>
          </span>
        </div>
      </header>

      <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-10">
        {/* Compact Hero */}
        <section className="mb-6 flex flex-col gap-3 sm:mb-8 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-tight text-[#16834A] sm:text-3xl">
              Convert files cleanly
            </h1>
            <p className="max-w-xl text-sm text-slate-600">
              Switch between images, PDFs, and Word documents without uploading anything to a server.
            </p>
            <Link
              to="/scanner"
              className="mt-2 inline-flex min-h-9 items-center gap-2 text-sm font-semibold text-[#16834A] transition hover:text-[#106b3c]"
            >
              <Camera size={16} />
              Scan a document
              <ArrowRight size={14} />
            </Link>
          </div>
          <p className="text-xs font-medium text-slate-500">
            Max 25 MB / file · 60 MB batch
          </p>
        </section>

        {/* Main Workspace Card */}
        <section
          aria-labelledby="dt-convert-title"
          className="space-y-6 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-6"
        >
          {/* Step 1: Conversion Mode */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 id="dt-convert-title" className="text-sm font-semibold text-slate-900">
                1. Choose format
              </h2>
              {conversion === "pdf-images" && (
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600">
                  <span>Output</span>
                  <span className="relative">
                    <select
                      value={format}
                      onChange={(event) => setFormat(event.target.value as "png" | "jpeg")}
                      className="appearance-none rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-7 pl-2.5 text-xs font-medium text-slate-800 transition focus:border-[#16834A] focus:bg-white focus:outline-none"
                    >
                      <option value="png">PNG (Sharp)</option>
                      <option value="jpeg">JPEG (Compact)</option>
                    </select>
                    <ChevronDown
                      size={13}
                      className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-slate-500"
                    />
                  </span>
                </label>
              )}
            </div>

            <div
              role="radiogroup"
              aria-label="Choose file conversion"
              className="grid grid-cols-2 gap-2.5 sm:grid-cols-4"
            >
              {conversions.map((item) => {
                const Icon = item.icon;
                const selected = conversion === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={selected}
                    disabled={working}
                    onClick={() => chooseConversion(item.id)}
                    className={`group flex flex-col items-start justify-between gap-3 rounded-xl border p-3.5 text-left transition-all active:scale-[0.99] disabled:opacity-50 ${
                      selected
                        ? "border-[#16834A] bg-[#16834A]/[0.03] ring-1 ring-[#16834A]"
                        : "border-slate-200/80 bg-white hover:border-slate-300 hover:bg-slate-50/70"
                    }`}
                  >
                    <span
                      className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
                        selected
                          ? "bg-[#16834A] text-white"
                          : "bg-slate-100 text-slate-600 group-hover:bg-slate-200/70"
                      }`}
                    >
                      <Icon size={17} />
                    </span>
                    <span className="space-y-0.5">
                      <span className="block text-sm font-medium text-slate-900">
                        {item.label}
                      </span>
                      <span className="block text-xs text-slate-500">{item.detail}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            {(conversion === "docx-pdf" || conversion === "pdf-docx") && (
              <p className="rounded-xl border border-[#ff9300]/25 bg-[#ff9300]/5 px-3.5 py-2.5 text-xs leading-relaxed text-slate-700">
                {conversion === "docx-pdf"
                  ? "DOCX files are rendered with their page layout into PDF. Save legacy .doc files as .docx first; rendered output text may not be selectable."
                  : "PDF pages are embedded into DOCX as full-page images to preserve visual layout. Text inside the generated Word file is not directly editable."}
              </p>
            )}
          </div>

          {/* Step 2: Dropzone */}
          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">2. Select files</h2>

            <div
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              onClick={() => !working && inputRef.current?.click()}
              className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed px-4 py-8 text-center transition-colors sm:py-10 ${
                dragging
                  ? "border-[#16834A] bg-[#16834A]/5"
                  : "border-slate-300 bg-slate-50/60 hover:border-slate-400 hover:bg-slate-50"
              } ${working ? "pointer-events-none opacity-60" : ""}`}
            >
              <input
                ref={inputRef}
                type="file"
                accept={active.accept}
                multiple
                disabled={working}
                tabIndex={-1}
                aria-hidden="true"
                onChange={onFileChange}
                className="hidden"
              />
              <span className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-700 shadow-2xs">
                <Upload size={18} />
              </span>
              <p className="text-sm font-medium text-slate-900">
                Drop{" "}
                {conversion === "images-pdf"
                  ? "images"
                  : conversion.startsWith("pdf")
                    ? "PDFs"
                    : "a DOCX file"}{" "}
                here, or{" "}
                <span className="font-semibold text-[#16834A] underline underline-offset-2">
                  browse
                </span>
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {conversion === "pdf-images"
                  ? "Up to 4 PDFs (max 40 pages each)"
                  : conversion === "images-pdf"
                    ? "Up to 8 images (merged in selection order)"
                    : "Up to 8 files"}{" "}
                · Up to 25 MB each
              </p>
            </div>
          </div>

          {/* Selected File List */}
          {files.length > 0 && (
            <div className="space-y-2.5" aria-label="Selected files">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>
                  {files.length} {files.length === 1 ? "file" : "files"} selected ({totalSizeMb} MB)
                </span>
                {!working && (
                  <button
                    type="button"
                    onClick={() => {
                      setFiles([]);
                      setArtifacts([]);
                      setError("");
                    }}
                    className="font-medium text-slate-600 hover:text-slate-950"
                  >
                    Clear all
                  </button>
                )}
              </div>

              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200/80 bg-white">
                {files.map((file) => (
                  <li
                    key={`${file.name}-${file.lastModified}`}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileText size={15} className="shrink-0 text-slate-400" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-800">{file.name}</p>
                        <p className="text-xs text-slate-400">
                          {(file.size / (1024 * 1024)).toFixed(2)} MB
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={working}
                      aria-label={`Remove ${file.name}`}
                      onClick={() => setFiles((current) => current.filter((entry) => entry !== file))}
                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                    >
                      <Trash2 size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs leading-relaxed text-rose-800"
            >
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-rose-600" />
              <span>{error}</span>
            </div>
          )}

          {/* Progress Bar */}
          {working && (
            <div
              role="status"
              aria-live="polite"
              className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5"
            >
              <div className="flex items-center justify-between text-xs font-medium text-slate-700">
                <span>Processing locally…</span>
                <span className="tabular-nums">{progress}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                <div
                  className="h-full rounded-full bg-[#16834A] transition-all duration-150"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}

          {/* Primary Action Bar */}
          <div className="flex flex-col-reverse gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="flex items-center gap-1.5 text-xs text-slate-500">
              <ShieldCheck size={14} className="shrink-0 text-[#16834A]" />
              <span>Files never leave your device.</span>
            </p>

            <button
              type="button"
              disabled={!files.length || working}
              onClick={convert}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#16834A] px-5 py-2.5 text-sm font-medium text-white shadow-2xs transition hover:bg-[#106b3c] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto"
            >
              {working ? (
                <>
                  <LoaderCircle size={16} className="animate-spin" />
                  <span>Converting…</span>
                </>
              ) : (
                <>
                  <Sparkles size={15} />
                  <span>Convert</span>
                  <ArrowRight size={15} />
                </>
              )}
            </button>
          </div>

          {/* Output Artifacts */}
          {artifacts.length > 0 && (
            <div
              role="status"
              className="space-y-3 rounded-2xl border border-[#16834A]/30 bg-[#16834A]/[0.04] p-4 sm:p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#16834A] text-white">
                    <Check size={15} />
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-slate-900">Ready to download</p>
                    <p className="text-xs text-slate-500">Generated locally in your browser</p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setFiles([]);
                    setArtifacts([]);
                    setProgress(0);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-white hover:text-slate-950"
                >
                  <RotateCcw size={13} />
                  <span>Reset</span>
                </button>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                {artifacts.map((artifact) => (
                  <a
                    key={artifact.url}
                    href={artifact.url}
                    download={artifact.name}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#16834A] px-4 py-2.5 text-xs font-medium text-white transition hover:bg-[#106b3c]"
                  >
                    <Download size={14} />
                    <span className="truncate">{artifact.name}</span>
                  </a>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Minimal Footer */}
        <footer className="mt-8 flex flex-col gap-1 text-xs text-slate-400 sm:flex-row sm:items-center sm:justify-between">
          <span>Client-side document converter</span>
          <span>Large PDFs or multi-page files may take longer.</span>
        </footer>
      </div>
    </main>
  );
}
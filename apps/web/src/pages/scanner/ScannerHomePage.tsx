import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  Download,
  FileText,
  FileType2,
  LoaderCircle,
  RotateCcw,
  RotateCw,
  Save,
  Sparkles,
  Trash2,
  Upload,
  Camera,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "../../auth/AuthProvider";
import { PlanLimitMessage } from "../../components/PlanLimitMessage";
import { apiRequest } from "../../lib/api";
import { extractScannedImagesText, type OcrProgress, type ScannedOcrResult } from "../../document-tools/ocr";
import { deleteScanDraft, loadScanDraft, saveScanDraft, type ScanPage } from "./scanDraft";
import { createScannedPdf, createTextDocx, downloadScanFile } from "./scanExports";
import { enhanceScanImage, rotateScanImage } from "./imageProcessing";
import "./scanner.css";

const MAX_SCAN_PAGES = 100;

interface ScanAiResult {
  correctedText: string;
  organizedContent: string;
  summary: string;
}

export function ScannerHomePage() {
  const { user } = useAuth();
  const userId = user?.id;
  const [searchParams] = useSearchParams();
  const folderId = searchParams.get("folder") ?? "";
  const queryClient = useQueryClient();
  const uploadPolicyQuery = useQuery({
    queryKey: ["subscription"],
    queryFn: () => apiRequest<{ storage: { maxUploadBytes: string } }>("/subscription"),
  });
  const uploadLimitBytes = Number(uploadPolicyQuery.data?.storage.maxUploadBytes);
  const uploadPolicyReady = Number.isSafeInteger(uploadLimitBytes) && uploadLimitBytes > 0;
  const cameraInput = useRef<HTMLInputElement>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const uploadController = useRef<AbortController | null>(null);
  const [pages, setPages] = useState<ScanPage[]>([]);
  const [selectedPageId, setSelectedPageId] = useState("");
  const [documentName, setDocumentName] = useState("Scanned document");
  const [showOriginal, setShowOriginal] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<OcrProgress | null>(null);
  const [ocrResult, setOcrResult] = useState<ScannedOcrResult | null>(null);
  const [aiResult, setAiResult] = useState<ScanAiResult | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewBlob, setPreviewBlob] = useState<Blob | null>(null);
  const [imageUrl, setImageUrl] = useState("");

  const selectedPage = pages.find((page) => page.id === selectedPageId) ?? pages[0];
  const exportBaseName = documentName.trim().replace(/[\\/]/g, "-").replace(/\.(pdf|docx|txt)$/i, "") || "Scanned document";
  const visibleImage = showOriginal && selectedPage
    ? selectedPage.originalBlob ?? selectedPage.blob
    : selectedPage?.blob;
  const exportText = aiResult?.organizedContent ?? ocrResult?.text ?? "";

  useEffect(() => {
    let active = true;
    if (!userId) {
      setReady(true);
      return () => { active = false; };
    }
    void loadScanDraft(userId).then((draft) => {
      if (!active) return;
      if (draft) {
        const restoredPages = draft.pages.map((page) => ({
          ...page,
          originalBlob: page.originalBlob ?? page.blob,
        }));
        setPages(restoredPages);
        setSelectedPageId(restoredPages[0]?.id ?? "");
        setDocumentName(draft.name);
      }
      setReady(true);
    }).catch((reason: unknown) => {
      if (active) {
        setError(reason instanceof Error ? reason.message : "Could not restore the saved scan.");
        setReady(true);
      }
    });
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    let active = true;
    let nextUrl = "";
    setPreviewBlob(null);
    setPreviewUrl("");
    if (!pages.length) return;

    void createScannedPdf(pages, ocrResult?.pages).then((blob) => {
      if (!active) return;
      nextUrl = URL.createObjectURL(blob);
      setPreviewBlob(blob);
      setPreviewUrl(nextUrl);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not create the PDF preview.");
    });
    return () => {
      active = false;
      if (nextUrl) URL.revokeObjectURL(nextUrl);
    };
  }, [pages, ocrResult]);

  useEffect(() => {
    if (!visibleImage) {
      setImageUrl("");
      return;
    }
    const url = URL.createObjectURL(visibleImage);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [visibleImage]);

  async function persist(nextPages: ScanPage[], nextName = documentName) {
    if (!userId) throw new Error("Sign in again before saving this scan draft.");
    await saveScanDraft(userId, { name: nextName, pages: nextPages });
    setPages(nextPages);
    setOcrResult(null);
    setAiResult(null);
    setShowOriginal(false);
    setError("");
    setNotice("");
  }

  async function addFiles(fileList: FileList | null) {
    if (!fileList?.length) return;
    setBusy(true);
    setError("");
    try {
      if (!uploadPolicyReady) throw new Error("Your upload limit could not be checked. Refresh the page before adding files.");
      const selected = Array.from(fileList);
      if (pages.length + selected.length > MAX_SCAN_PAGES) {
        throw new Error(`A scan can contain up to ${MAX_SCAN_PAGES} pages.`);
      }
      const oversized = selected.find((file) => file.size > uploadLimitBytes);
      if (oversized) throw new Error(`${oversized.name} exceeds your plan’s ${Math.round(uploadLimitBytes / 1024 ** 2)} MiB per-file limit.`);
      const newPages: ScanPage[] = [];
      for (const file of selected) {
        const originalBlob = file.slice(0, file.size, file.type);
        const enhanced = await enhanceScanImage(originalBlob);
        newPages.push({
          id: crypto.randomUUID(),
          name: file.name,
          originalBlob,
          blob: enhanced,
        });
      }
      const next = [...pages, ...newPages];
      await persist(next);
      if (!selectedPageId) setSelectedPageId(newPages[0]?.id ?? "");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not add these pages.");
    } finally {
      setBusy(false);
      if (cameraInput.current) cameraInput.current.value = "";
      if (uploadInput.current) uploadInput.current.value = "";
    }
  }

  async function movePage(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= pages.length) return;
    const next = [...pages];
    [next[index], next[target]] = [next[target]!, next[index]!];
    try {
      await persist(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not reorder the scan pages.");
    }
  }

  async function removePage(id: string) {
    const next = pages.filter((page) => page.id !== id);
    try {
      await persist(next);
      if (selectedPageId === id) setSelectedPageId(next[0]?.id ?? "");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not remove this page.");
    }
  }

  async function editSelectedImage(edit: (blob: Blob) => Promise<Blob>) {
    if (!selectedPage) return;
    setBusy(true);
    setError("");
    try {
      const editedBlob = await edit(selectedPage.blob);
      await persist(pages.map((page) => page.id === selectedPage.id ? { ...page, blob: editedBlob } : page));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not edit this scan.");
    } finally {
      setBusy(false);
    }
  }

  async function restoreOriginal() {
    if (!selectedPage?.originalBlob) return;
    setBusy(true);
    setError("");
    try {
      await persist(pages.map((page) => page.id === selectedPage.id
        ? { ...page, blob: page.originalBlob! }
        : page));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not restore the original image.");
    } finally {
      setBusy(false);
    }
  }

  async function saveName(value: string) {
    setDocumentName(value);
    if (!userId) return;
    try {
      await saveScanDraft(userId, { name: value, pages });
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the document name.");
    }
  }

  async function prepareText() {
    if (!pages.length) return;
    setBusy(true);
    setError("");
    setNotice("");
    setAiResult(null);
    try {
      let extracted = ocrResult;
      if (!extracted || extracted.pages.length !== pages.length) {
        extracted = await extractScannedImagesText(
          pages.map((page, index) => ({
            file: new File([page.blob], page.name, { type: page.blob.type || "image/jpeg" }),
            label: `Page ${index + 1}`,
          })),
          setOcrProgress,
        );
        setOcrResult(extracted);
      }
      setOcrProgress({ label: "Analysing text securely…", percent: 5 });
      const result = await apiRequest<ScanAiResult>("/scanner/analyze", {
        method: "POST",
        body: JSON.stringify({ text: extracted.text }),
      });
      if (!result.correctedText?.trim() || !result.organizedContent?.trim() || !result.summary?.trim()) {
        throw new Error("The AI analysis returned an incomplete result. Please try again.");
      }
      setAiResult(result);
      setOcrProgress({ label: "OCR + AI analysis is ready.", percent: 100 });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Text processing could not be completed.");
    } finally {
      setBusy(false);
      setOcrProgress(null);
    }
  }

  async function uploadPdf() {
    if (!pages.length || saving) return;
    if (!ocrResult || !aiResult) {
      setError("Run OCR + AI before saving this scan.");
      return;
    }
    if (!uploadPolicyReady) {
      setError("Your upload limit could not be checked. Refresh the page before uploading.");
      return;
    }

    setSaving(true);
    setError("");
    setNotice("");
    const controller = new AbortController();
    uploadController.current = controller;
    try {
      const pdf = await createScannedPdf(pages, ocrResult.pages);
      if (pdf.size > uploadLimitBytes) {
        throw new Error(`This PDF is larger than your plan’s ${Math.round(uploadLimitBytes / 1024 ** 2)} MiB upload limit. Remove some pages or upgrade your plan at /pricing.`);
      }
      setPreviewBlob(pdf);
      const baseName = documentName.trim().replace(/[\\/]/g, "-") || "Scanned document";
      const name = baseName.toLowerCase().endsWith(".pdf") ? baseName : `${baseName}.pdf`;
      const body = new FormData();
      body.append("file", new File([pdf], name, { type: "application/pdf" }));
      if (folderId) body.append("folderId", folderId);
      const savedFile = await apiRequest<{ id: string }>("/files/scan", {
        method: "POST",
        body,
        signal: controller.signal,
      });

      let indexWarning = "";
      try {
        await apiRequest(`/files/${savedFile.id}/ocr-text`, {
          method: "PUT",
          body: JSON.stringify({ text: aiResult.correctedText }),
          signal: controller.signal,
        });
      } catch (reason) {
        indexWarning = reason instanceof Error ? reason.message : "Recognised text could not be indexed.";
      }

      if (!userId) throw new Error("The scan was uploaded, but its local draft could not be cleared because the session expired.");
      await deleteScanDraft(userId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["storage-files"] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard-summary"] }),
      ]);
      setPages([]);
      setSelectedPageId("");
      setOcrResult(null);
      setAiResult(null);
      setNotice("Your searchable, AI-processed PDF was saved to My Files.");
      if (indexWarning) setError(indexWarning);
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : "Could not save the scanned PDF.");
      }
    } finally {
      uploadController.current = null;
      setOcrProgress(null);
      setSaving(false);
    }
  }

  async function clearScan() {
    if (!userId) return;
    try {
      await deleteScanDraft(userId);
      setPages([]);
      setSelectedPageId("");
      setDocumentName("Scanned document");
      setOcrResult(null);
      setAiResult(null);
      setPreviewBlob(null);
      setError("");
      setNotice("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not clear the scan.");
    }
  }

  const canPrepareText = pages.length > 0 && !busy && !saving;
  const readyToSave = Boolean(ocrResult) && Boolean(aiResult);

  return (
    <main className="ai-scanner">
      <Link to={folderId ? `/files?folder=${encodeURIComponent(folderId)}` : "/files"} className="ai-scanner-back">
        <ArrowLeft size={15} /> My files
      </Link>
      <header className="ai-scanner-heading">
        <div>
          <span className="ai-scanner-eyebrow">IMARA · DOCUMENT SCANNER</span>
          <h1>Scan smarter.<br /><em>Save clearly.</em></h1>
          <p>Capture pages, recognise and refine their text, and save a searchable PDF.</p>
        </div>
        <span className="ai-scanner-count">{pages.length.toString().padStart(2, "0")} <small>/ {MAX_SCAN_PAGES} pages</small></span>
      </header>

      {error && <div className="ai-scanner-alert" role="alert"><PlanLimitMessage message={error} /></div>}
      {uploadPolicyQuery.isError && <p className="ai-scanner-alert" role="alert">Your upload limit could not be checked. Refresh the page before uploading.</p>}
      {notice && <p className="ai-scanner-notice" role="status"><CheckCircle2 size={17} />{notice}<Link to="/files">Open My Files</Link></p>}
      {ocrProgress && <p className="ai-scanner-notice" role="status"><LoaderCircle className="ai-scanner-spin" size={16} />{ocrProgress.label} {ocrProgress.percent}%</p>}

      {!ready ? (
        <div className="ai-scanner-loading"><LoaderCircle className="ai-scanner-spin" size={20} />Restoring your scan draft…</div>
      ) : (
        <div className="ai-scanner-layout">
          <section className="ai-scanner-panel ai-scanner-controls">
            <div className="ai-scanner-section-heading">
              <div><span className="ai-scanner-step">01</span><h2>Add pages</h2></div>
              <span>{pages.length} / {MAX_SCAN_PAGES}</span>
            </div>
            <div className="ai-scanner-add-actions">
              <button
                type="button"
                className="ai-scanner-primary"
                disabled={busy || saving || !uploadPolicyReady || pages.length >= MAX_SCAN_PAGES}
                onClick={() => cameraInput.current?.click()}
              >
                <Camera size={17} /> Use camera
              </button>
              <button
                type="button"
                className="ai-scanner-secondary"
                disabled={busy || saving || !uploadPolicyReady || pages.length >= MAX_SCAN_PAGES}
                onClick={() => uploadInput.current?.click()}
              >
                <Upload size={17} /> Upload images
              </button>
              <input
                ref={cameraInput}
                className="ai-scanner-file-input"
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(event) => void addFiles(event.currentTarget.files)}
              />
              <input
                ref={uploadInput}
                className="ai-scanner-file-input"
                type="file"
                accept="image/*"
                multiple
                onChange={(event) => void addFiles(event.currentTarget.files)}
              />
            </div>
            <p className="ai-scanner-help">Edges are detected and corrected automatically. Images are enhanced on this device.</p>
            <p className="ai-scanner-privacy">OCR runs on this device. Recognised text is sent to IMARA’s secure backend for DeepSeek analysis.</p>

            <label className="ai-scanner-name">Document name
              <input
                value={documentName}
                maxLength={120}
                onChange={(event) => setDocumentName(event.target.value)}
                onBlur={(event) => void saveName(event.currentTarget.value)}
              />
            </label>

            <div className="ai-scanner-section-heading ai-scanner-pages-heading">
              <div><span className="ai-scanner-step">02</span><h2>Pages</h2></div>
              {pages.length > 0 && <button type="button" className="ai-scanner-text-button" disabled={saving || busy} onClick={() => void clearScan()}>Clear all</button>}
            </div>
            {pages.length ? (
              <ol className="ai-scanner-pages">
                {pages.map((page, index) => (
                  <li key={page.id} className={selectedPage?.id === page.id ? "is-selected" : ""}>
                    <button type="button" className="ai-scanner-page-select" onClick={() => { setSelectedPageId(page.id); setShowOriginal(false); }}>
                      <span className="ai-scanner-page-number">{String(index + 1).padStart(2, "0")}</span>
                      <span className="ai-scanner-page-name" title={page.name}>{page.name}</span>
                    </button>
                    <div className="ai-scanner-page-actions">
                      <button type="button" aria-label={`Move page ${index + 1} up`} disabled={index === 0 || saving || busy} onClick={() => void movePage(index, -1)}><ArrowUp size={14} /></button>
                      <button type="button" aria-label={`Move page ${index + 1} down`} disabled={index === pages.length - 1 || saving || busy} onClick={() => void movePage(index, 1)}><ArrowDown size={14} /></button>
                      <button type="button" aria-label={`Remove page ${index + 1}`} disabled={saving || busy} onClick={() => void removePage(page.id)}><Trash2 size={14} /></button>
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="ai-scanner-empty"><FileText size={22} /><strong>Your scan starts with a page.</strong><span>Add a photo or choose an image from your device.</span></div>
            )}

            <div className="ai-scanner-save-actions">
              <button type="button" className="ai-scanner-secondary" disabled={!canPrepareText} onClick={() => void prepareText()}>
                {busy ? <LoaderCircle className="ai-scanner-spin" size={16} /> : <Sparkles size={16} />}
                {busy ? "Recognising and analysing…" : "Recognise text + AI"}
              </button>
              <button
                type="button"
                className="ai-scanner-primary"
                disabled={!pages.length || saving || busy || !uploadPolicyReady || !readyToSave}
                onClick={() => void uploadPdf()}
              >
                {saving ? <LoaderCircle className="ai-scanner-spin" size={16} /> : <Save size={16} />}
                {saving ? "Saving PDF…" : folderId ? "Save PDF to this folder" : "Save PDF to My Files"}
              </button>
              {saving && <button type="button" className="ai-scanner-text-button" onClick={() => uploadController.current?.abort()}>Cancel upload</button>}
            </div>
          </section>

          <section className="ai-scanner-panel ai-scanner-preview-panel">
            <div className="ai-scanner-section-heading">
              <div><span className="ai-scanner-step">PREVIEW</span><h2>{selectedPage ? selectedPage.name : "Your document"}</h2></div>
              {selectedPage && <span className="ai-scanner-enhanced">Enhanced</span>}
            </div>
            {imageUrl ? (
              <>
                <div className="ai-scanner-image-frame">
                  <img src={imageUrl} alt={`${showOriginal ? "Original" : "Enhanced"} preview of ${selectedPage?.name ?? "scan"}`} decoding="async" />
                </div>
                <div className="ai-scanner-edit-actions">
                  <button type="button" disabled={busy || saving} onClick={() => void editSelectedImage((blob) => rotateScanImage(blob, -1))}><RotateCcw size={15} /> Rotate left</button>
                  <button type="button" disabled={busy || saving} onClick={() => void editSelectedImage((blob) => rotateScanImage(blob, 1))}><RotateCw size={15} /> Rotate right</button>
                  <button type="button" disabled={busy || saving || !selectedPage?.originalBlob} onClick={() => void restoreOriginal()}>Restore original</button>
                  <button type="button" disabled={!selectedPage?.originalBlob} onClick={() => setShowOriginal((current) => !current)}>{showOriginal ? "Show enhanced" : "Compare original"}</button>
                </div>
              </>
            ) : (
              <div className="ai-scanner-preview-empty"><Upload size={24} /><span>Choose or capture a page to preview your scan.</span></div>
            )}

            {previewUrl && <iframe className="ai-scanner-pdf-preview" title="Combined PDF preview" src={previewUrl} />}
            {previewBlob && pages.length > 0 && (
              <button type="button" className="ai-scanner-download" onClick={() => downloadScanFile(previewBlob, `${exportBaseName}.pdf`)}>
                <Download size={15} /> Download PDF
              </button>
            )}
            <p className="ai-scanner-help">Original photos are kept in your local draft; edits apply to the scan copy.</p>
          </section>

          {(ocrResult || aiResult) && (
            <section className="ai-scanner-panel ai-scanner-text-panel">
              <div className="ai-scanner-section-heading">
                <div><span className="ai-scanner-step">TEXT</span><h2>                {aiResult ? "Recognised and refined text" : "Recognised text"}</h2></div>
                {exportText && <div className="ai-scanner-export-actions">
                  <button type="button" onClick={() => downloadScanFile(new Blob([exportText], { type: "text/plain;charset=utf-8" }), `${exportBaseName}.txt`)}><Download size={14} /> TXT</button>
                  <button type="button" onClick={async () => {
                    try {
                      const docx = await createTextDocx(exportText);
                      downloadScanFile(docx, `${exportBaseName}.docx`);
                    } catch (reason) {
                      setError(reason instanceof Error ? reason.message : "The Word document could not be created.");
                    }
                  }}><FileType2 size={14} /> DOCX</button>
                </div>}
              </div>
              {aiResult && <div className="ai-scanner-summary"><Sparkles size={16} /><div><strong>Summary</strong><p>{aiResult.summary}</p></div></div>}
              <label className="ai-scanner-text-label">Organised content
                <textarea readOnly value={exportText} rows={10} />
              </label>
              {aiResult && <details className="ai-scanner-corrected"><summary>View corrected OCR text</summary><pre>{aiResult.correctedText}</pre></details>}
            </section>
          )}
        </div>
      )}
    </main>
  );
}

export default ScannerHomePage;

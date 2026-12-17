import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Download, FileText, LoaderCircle, Printer, Save, Upload, X, CloudDownload, Check, ScanText, Maximize2, Minimize2 } from "lucide-react";
import { apiBlobWithEtag, apiRequest } from "../lib/api";
import { OfficePreviewEditor } from "./OfficePreviewEditor";
import { saveOfflineFile, type OfflineScope } from "../offline/offlineFiles";
import { useAuth } from "../auth/AuthProvider";
import type { OcrProgress } from "../document-tools/ocr";
import { PlanLimitMessage } from "./PlanLimitMessage";

export interface ViewableFile {
  id: string;
  name: string;
  mimeType: string;
  initialContentDraft?: boolean;
}

interface FileViewerModalProps {
  file: ViewableFile;
  readUrl: string;
  saveUrl: string;
  indexUrl?: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
  canEdit: boolean;
  canDownload: boolean;
  onDownload: () => void;
  maxUploadBytes?: number;
  offlineScope?: OfflineScope;
  offlineFolderId?: string | null;
}

function isEditableText(file: ViewableFile) {
  if (isOfficeDocument(file)) return false;
  const extension = file.name.split(".").pop()?.toLowerCase();
  return file.mimeType.startsWith("text/")
    || ["json", "xml", "javascript", "x-javascript"].includes(file.mimeType.split("/").pop() ?? "")
    || ["txt", "md", "markdown", "json", "xml", "js", "ts", "css", "html", "yaml", "yml", "log"].includes(extension ?? "");
}

function isOfficeDocument(file: ViewableFile) {
  const extension = file.name.split(".").pop()?.toLowerCase();
  return ["csv", "doc", "docx", "pdf", "ppt", "pptx", "xls", "xlsx", "wps"].includes(extension ?? "");
}

function responseEtag(value: unknown): string {
  if (typeof value === "object" && value !== null && !Array.isArray(value) && "etag" in value
    && typeof value.etag === "string" && /^"[a-f0-9]{64}"$/.test(value.etag)) {
    return value.etag;
  }
  throw new Error("The server did not confirm the saved file version. Refresh the file before editing again.");
}

export function FileViewerModal({ file, readUrl, saveUrl, indexUrl = `/files/${file.id}/ocr-text`, onClose, onSaved, canEdit, canDownload, onDownload, maxUploadBytes, offlineScope, offlineFolderId = null }: FileViewerModalProps) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [blob, setBlob] = useState<Blob | null>(null);
  const [etag, setEtag] = useState("");
  const [text, setText] = useState("");
  const [savedText, setSavedText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [initialContentDraft, setInitialContentDraft] = useState(Boolean(file.initialContentDraft));
  const [error, setError] = useState("");
  const [replacement, setReplacement] = useState<File | null>(null);
  const [replacementError, setReplacementError] = useState("");
  const [officeDirty, setOfficeDirty] = useState(false);
  const [savingOffline, setSavingOffline] = useState(false);
  const [offlineSaved, setOfflineSaved] = useState(false);
  const [offlineError, setOfflineError] = useState("");
  const [savingToMyFiles, setSavingToMyFiles] = useState(false);
  const [savedToMyFiles, setSavedToMyFiles] = useState(false);
  const [myFilesError, setMyFilesError] = useState("");
  const [ocrProgress, setOcrProgress] = useState<OcrProgress | null>(null);
  const [ocrError, setOcrError] = useState("");
  const [ocrComplete, setOcrComplete] = useState(false);
  const uploadController = useRef<AbortController | null>(null);
  const officeDocument = isOfficeDocument(file);
  const canEditContent = canEdit || initialContentDraft;
  const editableText = canEditContent && isEditableText(file);
  const canReplace = canEdit && officeDocument;
  const objectUrl = useMemo(() => blob ? URL.createObjectURL(blob) : "", [blob]);
  const dirty = editableText && text !== savedText;
  const hasUnsavedChanges = Boolean(dirty || officeDirty || replacement);

  function requestClose() {
    if (saving) return;
    if (hasUnsavedChanges) {
      setError("Save or cancel your changes before closing this file.");
      return;
    }
    onClose();
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    setBlob(null);
    setError("");
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (["xlsx", "xls", "csv", "tsv"].includes(extension ?? "")) {
      void import("@e965/xlsx").catch(() => undefined);
    } else if (["docx", "pptx", "wps"].includes(extension ?? "")) {
      void import("jszip").catch(() => undefined);
    }
    void apiBlobWithEtag(readUrl).then(async ({ blob: contents, etag: currentEtag }) => {
      if (!active) return;
      setBlob(contents);
      setEtag(currentEtag);
      if (editableText) {
        const content = await contents.text();
        if (!active) return;
        setText(content);
        setSavedText(content);
      }
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to open this file.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [readUrl, editableText]);

  useEffect(() => () => {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }, [objectUrl]);

  useEffect(() => {
    setOfflineSaved(false);
    setOfflineError("");
    setSavedToMyFiles(false);
    setMyFilesError("");
    setOcrProgress(null);
    setOcrError("");
    setOcrComplete(false);
  }, [file.id]);

  useEffect(() => {
    setInitialContentDraft(Boolean(file.initialContentDraft));
    setFullScreen(false);
  }, [file.id, file.initialContentDraft]);

  async function save() {
    setSaving(true);
    setError("");
    const controller = new AbortController();
    uploadController.current = controller;
    try {
      const body = new FormData();
      const updatedFile = new File([text], file.name, { type: file.mimeType || "text/plain" });
      if (typeof maxUploadBytes !== "number" || !Number.isSafeInteger(maxUploadBytes) || maxUploadBytes < 1) {
        throw new Error("Your upload limit could not be checked. Refresh the page before uploading.");
      }
      if (updatedFile.size > maxUploadBytes) {
        throw new Error(`This file exceeds your plan’s ${Math.round(maxUploadBytes / 1024 ** 2)} MiB upload limit. Upgrade your plan for larger files.`);
      }
      body.append("file", updatedFile);
      const result = await apiRequest<unknown>(saveUrl, {
        method: "PATCH",
        body,
        signal: controller.signal,
        headers: { "If-Match": etag },
      });
      setEtag(responseEtag(result));
      setSavedText(text);
      setBlob(new Blob([text], { type: file.mimeType || "text/plain" }));
      setInitialContentDraft(false);
      await onSaved();
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "Unable to save this file.");
    } finally {
      uploadController.current = null;
      setSaving(false);
    }
  }

  async function saveForOffline() {
    if (!blob || savingOffline) return;
    if (!user) {
      setOfflineError("Sign in to save this document for offline access.");
      return;
    }
    setSavingOffline(true);
    setOfflineError("");
    try {
      const extension = file.name.split(".").pop()?.toLowerCase();
      if (canEditContent && ["xlsx", "xls", "csv", "tsv"].includes(extension ?? "")) await import("@e965/xlsx");
      if (canEditContent && ["docx", "pptx", "wps"].includes(extension ?? "")) await import("jszip");
      if (canEditContent && extension === "pdf") await import("pdf-lib");
      await saveOfflineFile({
        id: file.id,
        userId: user?.id ?? "",
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: blob.size,
        blob,
        folderId: offlineFolderId,
        scope: offlineScope ?? { type: "personal" },
        canEdit: canEditContent,
        canDownload,
      });
      setOfflineSaved(true);
    } catch (reason) {
      setOfflineError(reason instanceof Error ? reason.message : "This file couldn’t be saved for offline use.");
    } finally {
      setSavingOffline(false);
    }
  }

  async function saveToMyFiles() {
    if (!blob || offlineScope?.type !== "workspace" || savingToMyFiles || savedToMyFiles) return;
    setSavingToMyFiles(true);
    setMyFilesError("");
    try {
      if (typeof maxUploadBytes !== "number" || !Number.isSafeInteger(maxUploadBytes) || maxUploadBytes < 1) {
        throw new Error("Your upload limit could not be checked. Refresh the page before saving a copy.");
      }
      if (blob.size > maxUploadBytes) {
        throw new Error(`This file exceeds your plan’s ${Math.round(maxUploadBytes / 1024 ** 2)} MiB upload limit.`);
      }
      const body = new FormData();
      body.append("file", new File([blob], file.name, { type: file.mimeType || blob.type }));
      await apiRequest("/files", { method: "POST", body });
      setSavedToMyFiles(true);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["storage-files"] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard-summary"] }),
      ]);
    } catch (reason) {
      setMyFilesError(reason instanceof Error ? reason.message : "Unable to save a copy to My Files.");
    } finally {
      setSavingToMyFiles(false);
    }
  }

  function printFile() {
    if (pdf && objectUrl) {
      const printWindow = window.open(objectUrl, "_blank");
      if (!printWindow) {
        setError("Allow pop-ups for this site to print the PDF.");
        return;
      }
      printWindow.addEventListener("load", () => {
        printWindow.focus();
        printWindow.print();
      }, { once: true });
      return;
    }
    window.print();
  }

  async function indexDocumentText() {
    if (!blob || !user || ocrProgress) return;
    setOcrError("");
    setOcrComplete(false);
    setOcrProgress({ label: "Preparing text recognition…", percent: 0 });
    try {
      const sourceFile = new File([blob], file.name, { type: file.mimeType || blob.type });
      const { extractDocumentText } = await import("../document-tools/ocr");
      const extractedText = await extractDocumentText(sourceFile, setOcrProgress);
      await apiRequest(indexUrl, {
        method: "PUT",
        body: JSON.stringify({ text: extractedText }),
      });
      setOcrComplete(true);
      setOcrProgress(null);
    } catch (reason) {
      setOcrProgress(null);
      setOcrError(reason instanceof Error ? reason.message : "Text recognition could not be completed.");
    }
  }

  function chooseReplacement(selected: File | undefined) {
    if (!selected) return;
    if (typeof maxUploadBytes !== "number" || !Number.isSafeInteger(maxUploadBytes) || maxUploadBytes < 1) {
      setReplacementError("Your upload limit could not be checked. Refresh the page before uploading.");
      setReplacement(null);
      return;
    }
    if (selected.size > maxUploadBytes) {
      setReplacementError(`${selected.name} exceeds your plan’s ${Math.round(maxUploadBytes / 1024 ** 2)} MiB upload limit. Upgrade your plan at /pricing for larger files.`);
      setReplacement(null);
      return;
    }
    const extension = file.name.split(".").pop()?.toLowerCase();
    const selectedExtension = selected.name.split(".").pop()?.toLowerCase();
    if (!extension || selectedExtension !== extension) {
      setReplacementError(`Choose an edited file with the same .${extension ?? "original"} extension.`);
      return;
    }
    setReplacementError("");
    setReplacement(selected);
  }

  async function uploadReplacement() {
    if (!replacement) return;
    setSaving(true);
    setReplacementError("");
    const controller = new AbortController();
    uploadController.current = controller;
    try {
      const body = new FormData();
      body.append("file", replacement);
      const result = await apiRequest<unknown>(saveUrl, {
        method: "PATCH",
        body,
        signal: controller.signal,
        headers: { "If-Match": etag },
      });
      setEtag(responseEtag(result));
      setReplacement(null);
      await onSaved();
    } catch (reason) {
      if (controller.signal.aborted) return;
      setReplacementError(reason instanceof Error ? reason.message : "Unable to upload the edited file.");
    } finally {
      uploadController.current = null;
      setSaving(false);
    }
  }

  const image = file.mimeType.startsWith("image/");
  const pdf = file.mimeType === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  const audio = file.mimeType.startsWith("audio/");
  const video = file.mimeType.startsWith("video/");

  return (
    <div className="file-viewer-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) requestClose();
    }}>
      <section className={`file-viewer-dialog${fullScreen ? " is-fullscreen" : ""}`} role="dialog" aria-modal="true" aria-labelledby="file-viewer-title">
        <header className="file-viewer-header">
          <button className="file-viewer-back-button" type="button" onClick={requestClose} disabled={saving}>
            <ArrowLeft size={17} />
            <span>Back</span>
          </button>
          <div className="file-viewer-file"><span><FileText size={17} /></span><div><h2 id="file-viewer-title">{file.name}</h2><p>{initialContentDraft ? "New document · save to create its first version" : file.name.toLowerCase().endsWith(".docx") ? "Word editor" : editableText ? "Text editor" : "File preview"}</p></div></div>
          <div className="file-viewer-actions">
            <button
              className="icon-button file-viewer-fullscreen"
              type="button"
              aria-label={fullScreen ? "Exit full screen" : "Enter full screen"}
              aria-pressed={fullScreen}
              title={fullScreen ? "Exit full screen" : "Enter full screen"}
              onClick={() => setFullScreen((value) => !value)}
            >
              {fullScreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
            </button>
            {editableText && <button className="button button-green" disabled={!dirty || saving || loading} onClick={() => void save()}><Save size={15} />{saving ? "Saving…" : "Save changes"}</button>}
            {saving && !replacement && <button className="button button-outline" onClick={() => uploadController.current?.abort()}>Cancel upload</button>}
            {canReplace && <>
              <input
                id={`replace-${file.id}`}
                className="file-replacement-input"
                type="file"
                accept={`.${file.name.split(".").pop()?.toLowerCase()}`}
                aria-label={`Choose an edited ${file.name} file`}
                onChange={(event) => {
                  chooseReplacement(event.currentTarget.files?.[0]);
                  event.currentTarget.value = "";
                }}
              />
              <label className="button button-outline" htmlFor={`replace-${file.id}`}><Upload size={15} />Upload edited version</label>
            </>}
            {canDownload && <button className="button button-outline" onClick={onDownload}><Download size={15} /> Download</button>}
            {canDownload && blob && <button className="button button-outline" type="button" disabled={savingOffline} onClick={() => void saveForOffline()}>{offlineSaved ? <Check size={15} /> : <CloudDownload size={15} />}{savingOffline ? "Saving offline…" : offlineSaved ? "Saved offline" : "Save offline"}</button>}
            {canDownload && blob && offlineScope?.type === "workspace" && <button className="button button-outline" type="button" disabled={savingToMyFiles || savedToMyFiles} onClick={() => void saveToMyFiles()}>{savedToMyFiles ? <Check size={15} /> : <Save size={15} />}{savingToMyFiles ? "Saving copy…" : savedToMyFiles ? "Saved to My Files" : "Save to My Files"}</button>}
            {canDownload && blob && (file.mimeType.startsWith("image/") || file.mimeType === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) && <button className="button button-outline" type="button" disabled={Boolean(ocrProgress) || !user} onClick={() => void indexDocumentText()}>{ocrComplete ? <Check size={15} /> : ocrProgress ? <LoaderCircle size={15} className="file-viewer-spinner" /> : <ScanText size={15} />}{ocrProgress ? `${ocrProgress.percent}%` : ocrComplete ? "Searchable" : "Make searchable"}</button>}
            {canDownload && blob && <button className="button button-outline" type="button" onClick={printFile}><Printer size={15} /> Print</button>}
            <button className="icon-button" aria-label="Close file preview" onClick={requestClose} disabled={saving}><X size={18} /></button>
          </div>
        </header>
        {error && <p className="form-alert file-viewer-error" role="alert">{error}</p>}
        {offlineError && <p className="form-alert file-viewer-error" role="alert">{offlineError}</p>}
        {myFilesError && <p className="form-alert file-viewer-error" role="alert">{myFilesError}</p>}
        {ocrProgress && <div className="file-ocr-progress" role="status"><span>{ocrProgress.label}</span><div><i style={{ width: `${ocrProgress.percent}%` }} /></div><small>Document processing happens on this device. Extracted text will be stored in IMARA so you can search it across devices.</small></div>}
        {ocrComplete && <p className="file-ocr-success" role="status"><Check size={14} />Text recognised. You can now find this file by searching its contents.</p>}
        {ocrError && <p className="form-alert file-viewer-error" role="alert">{ocrError}</p>}
        <div className="file-viewer-content">
          {loading ? <div className="file-viewer-state"><LoaderCircle size={20} className="file-viewer-spinner" />Opening file…</div>
            : officeDocument && blob ? <OfficePreviewEditor
              file={file}
              blob={blob}
              etag={etag}
              saveUrl={saveUrl}
              readUrl={readUrl}
              editorSessionUrl={canEditContent && saveUrl.endsWith("/content")
                ? `${saveUrl.slice(0, -"/content".length)}/zoho-office-session`
                : undefined}
              canEdit={canEditContent}
              maxUploadBytes={maxUploadBytes}
              onDirtyChange={setOfficeDirty}
              onSaved={async (updatedBlob, updatedEtag) => {
                setBlob(updatedBlob);
                if (updatedEtag) setEtag(updatedEtag);
                setInitialContentDraft(false);
                await onSaved();
              }}
            />
              : editableText ? <textarea className="file-text-editor" aria-label={`Edit ${file.name}`} spellCheck={file.name.toLowerCase().endsWith(".md")} value={text} onChange={(event) => setText(event.target.value)} />
              : objectUrl && image ? <div className="file-image-preview"><img src={objectUrl} alt={file.name} decoding="async" /></div>
                : objectUrl && pdf ? <iframe className="file-pdf-preview" src={objectUrl} title={file.name} />
                  : objectUrl && audio ? <div className="file-media-preview"><audio controls src={objectUrl}>Your browser cannot play this audio.</audio></div>
                    : objectUrl && video ? <div className="file-media-preview"><video controls src={objectUrl}>Your browser cannot play this video.</video></div>
                      : !error && <div className="file-viewer-state"><FileText size={28} /><h3>Preview not available</h3><p>{officeDocument ? "This file format can’t be previewed here. Download it to open in a compatible app, then upload the edited version." : "This format can’t be previewed in the browser yet. Download it to open it in a compatible app."}</p></div>}
        </div>
        {dirty && <div className="file-viewer-unsaved" role="status">Unsaved changes</div>}
        {replacement && <div className="file-replace-backdrop">
          <section className="file-replace-dialog" role="dialog" aria-modal="true" aria-labelledby="file-replace-title">
            <h3 id="file-replace-title">Replace this file?</h3>
            <p><strong>{replacement.name}</strong> will replace the current {file.name} version. This can’t be undone.</p>
            {replacementError && <p className="form-alert" role="alert"><PlanLimitMessage message={replacementError} /></p>}
            <div className="folder-move-actions">
              <button className="button button-outline" onClick={() => saving ? uploadController.current?.abort() : (setReplacement(null), setReplacementError(""))}>{saving ? "Cancel upload" : "Cancel"}</button>
              <button className="button button-green" onClick={() => void uploadReplacement()} disabled={saving}>{saving ? "Uploading…" : "Replace file"}</button>
            </div>
          </section>
        </div>}
        {!replacement && replacementError && <p className="form-alert file-viewer-error" role="alert"><PlanLimitMessage message={replacementError} /></p>}
      </section>
    </div>
  );
}

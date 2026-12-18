import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, CheckCircle2, ExternalLink, LoaderCircle, X } from "lucide-react";
import { apiBlobWithEtag, apiRequest } from "../lib/api";

interface ZohoEditorSession {
  sessionId: string;
  editorUrl: string;
}

interface ZohoEditorStatus {
  lastSavedAt: string | null;
  saveError: string | null;
}

interface ZohoOfficeEditorProps {
  sessionUrl: string;
  readUrl: string;
  documentName: string;
  onSaved: (updatedBlob: Blob, etag: string) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
  onClose: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function editorSession(value: unknown): ZohoEditorSession {
  if (!isRecord(value) || typeof value.sessionId !== "string" || typeof value.editorUrl !== "string") {
    throw new Error("The document editor returned an invalid session.");
  }
  let url: URL;
  try {
    url = new URL(value.editorUrl);
  } catch {
    throw new Error("The document editor returned an invalid address.");
  }
  if (
    url.protocol !== "https:"
    || url.username
    || url.password
    || url.hash
    || !/(?:^|\.)zoho\.(?:com(?:\.[a-z]{2})?|eu|in|jp|sa|ca)$|(?:^|\.)office-integrator\.(?:com(?:\.[a-z]{2})?|eu|in|jp|sa|ca)$/i.test(url.hostname)
  ) {
    throw new Error("The document editor returned an untrusted address.");
  }
  return { sessionId: value.sessionId, editorUrl: url.toString() };
}

function editorStatus(value: unknown): ZohoEditorStatus {
  if (!isRecord(value)) throw new Error("The document editor returned an invalid save status.");
  return {
    lastSavedAt: typeof value.lastSavedAt === "string" ? value.lastSavedAt : null,
    saveError: typeof value.saveError === "string" ? value.saveError : null,
  };
}

export function ZohoOfficeEditor({ sessionUrl, readUrl, documentName, onSaved, onDirtyChange, onClose }: ZohoOfficeEditorProps) {
  const [session, setSession] = useState<ZohoEditorSession | null>(null);
  const [error, setError] = useState("");
  const [savedAt, setSavedAt] = useState("");
  const [saveConfirmationOpen, setSaveConfirmationOpen] = useState(false);
  const savedAtRef = useRef("");
  const callbacksRef = useRef({ onSaved, onDirtyChange });
  callbacksRef.current = { onSaved, onDirtyChange };

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void apiRequest<unknown>(sessionUrl, { method: "POST", signal: controller.signal })
      .then(editorSession)
      .then((result) => {
        if (!active) return;
        callbacksRef.current.onDirtyChange(true);
        setSession(result);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : "Unable to open the full document editor.");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [sessionUrl]);

  useEffect(() => {
    if (!session) return;
    const sessionId = session.sessionId;
    let active = true;
    let timeout: ReturnType<typeof setTimeout>;

    async function checkSaveStatus() {
      try {
        const status = editorStatus(await apiRequest<unknown>(`/zoho-office/sessions/${encodeURIComponent(sessionId)}`));
        if (!active) return;
        if (status.saveError) setError(status.saveError);
        else setError("");

        if (status.lastSavedAt && status.lastSavedAt !== savedAtRef.current) {
          const { blob: updatedBlob, etag } = await apiBlobWithEtag(readUrl);
          if (!active) return;
          await callbacksRef.current.onSaved(updatedBlob, etag);
          if (!active) return;
          callbacksRef.current.onDirtyChange(false);
          savedAtRef.current = status.lastSavedAt;
          setSavedAt(status.lastSavedAt);
          setSaveConfirmationOpen(true);
        }
      } catch (reason) {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : "Unable to check whether the document has been saved.");
      }

      if (active) timeout = setTimeout(() => void checkSaveStatus(), 2500);
    }

    void checkSaveStatus();
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [session, readUrl]);

  function closeEditor() {
    callbacksRef.current.onDirtyChange(false);
    onClose();
  }

  return (
    <section className="zoho-office-editor" aria-label={`Editing ${documentName}`}>
      <header className="zoho-office-editor-header">
        <div className="zoho-office-editor-heading">
          <span className="zoho-office-editor-mark" aria-hidden="true">W</span>
          <div>
            <strong>Full document editor</strong>
            <span>{savedAt ? `Saved to IMARA · ${new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(savedAt))}` : "Your original layout and formatting are preserved"}</span>
          </div>
        </div>
        <div className="zoho-office-editor-actions">
          {session && <a className="button button-outline" href={session.editorUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} />Open in new tab</a>}
          <button className="button button-outline" type="button" onClick={closeEditor}><ArrowLeft size={15} />Back to preview</button>
        </div>
      </header>
      {error && <p className="form-alert zoho-office-editor-error" role="alert">{error}</p>}
      {!session
        ? <div className="zoho-office-editor-loading"><LoaderCircle size={20} className="file-viewer-spinner" />Preparing your editable document…</div>
        : <iframe
          className="zoho-office-editor-frame"
          src={session.editorUrl}
          title={`Edit ${documentName}`}
          referrerPolicy="no-referrer"
          allow="clipboard-read; clipboard-write; fullscreen"
        />}
      <footer className="zoho-office-editor-footer">
        <span>{savedAt ? <><Check size={14} />Changes are saved to this document in IMARA.</> : "Save in the editor to write your changes back to this file."}</span>
        <span>Formatting stays with the original document.</span>
      </footer>
      {saveConfirmationOpen && <div className="document-save-modal-backdrop">
        <section className="document-save-modal" role="dialog" aria-modal="true" aria-labelledby="document-save-modal-title">
          <button className="icon-button document-save-modal-close" type="button" aria-label="Close save confirmation" onClick={() => setSaveConfirmationOpen(false)}><X size={18} /></button>
          <span className="document-save-modal-icon"><CheckCircle2 size={26} /></span>
          <h2 id="document-save-modal-title">Document saved</h2>
          <p><strong>{documentName}</strong> was saved to your IMARA files.</p>
          {savedAt && <small>{new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(savedAt))}</small>}
          <button className="button button-green document-save-modal-done" type="button" onClick={() => setSaveConfirmationOpen(false)}>Done</button>
        </section>
      </div>}
    </section>
  );
}

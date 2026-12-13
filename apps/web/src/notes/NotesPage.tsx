import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Check,
  Copy,
  FileText,
  Grid2X2,
  List,
  LoaderCircle,
  Mic,
  Paperclip,
  Pin,
  PinOff,
  Plus,
  Search,
  Square,
  Star,
  Trash2,
} from "lucide-react";
import { PageShell } from "../pages/PageShell";
import { apiRequest } from "../lib/api";
import { useWorkspaceScope } from "../workspaces/useWorkspaceScope";
import { fileLabel, type ProductivityAttachment, type ProductivityFile } from "../productivity/types";
import "../productivity/mobileCreateForms.css";
import {
  startLocalModelDictation,
  type DictationSession,
} from "../productivity/localDictation";
import { RichNoteEditor } from "./RichNoteEditor";
import type { Editor } from "@tiptap/core";

interface Note {
  id: string;
  title: string;
  body: string;
  isFavorite: boolean;
  isPinned: boolean;
  isArchived: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  attachments: ProductivityAttachment[];
}

interface NoteDraft {
  id: string | null;
  session: number;
  title: string;
  body: string;
  fileIds: string[];
  originalTitle: string;
  originalBody: string;
  originalFileIds: string[];
}

function isDirty(draft: NoteDraft | null) {
  return Boolean(
    draft &&
      (draft.title !== draft.originalTitle ||
        draft.body !== draft.originalBody ||
        draft.fileIds.join(",") !== draft.originalFileIds.join(","))
  );
}

function dateLabel(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));
}

function noteText(body: string) {
  const parsed = new DOMParser().parseFromString(body, "text/html");
  return parsed.body.innerText ?? parsed.body.textContent ?? "";
}

function hasNoteContent(body: string) {
  return noteText(body).trim().length > 0;
}

export function NotesPage({ shared = false }: { shared?: boolean }) {
  const { workspaces, workspace, workspacesQuery, selectWorkspace } = useWorkspaceScope();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [noteFilter, setNoteFilter] = useState<
    "all" | "recent" | "favourites" | "pinned" | "archived" | "trash"
  >("all");
  const [draft, setDraft] = useState<NoteDraft | null>(null);
  const [feedback, setFeedback] = useState("");
  const [dictating, setDictating] = useState(false);
  const [dictationBusy, setDictationBusy] = useState(false);
  const [dictationError, setDictationError] = useState("");
  const [dictationStatus, setDictationStatus] = useState("");
  const dictationSession = useRef<DictationSession | null>(null);
  const dictationAbort = useRef<AbortController | null>(null);
  const editorSession = useRef(0);
  const activeDraft = useRef<NoteDraft | null>(null);
  const noteEditor = useRef<Editor | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const autosaveTimer = useRef<number | null>(null);
  const [autosaveState, setAutosaveState] = useState<"saved" | "saving" | "failed" | "idle">("idle");
  const saveInFlight = useRef(false);
  const [saveError, setSaveError] = useState("");
  activeDraft.current = draft;

  const scopeId = shared ? workspace?.id : null;
  const notesPath = shared ? `/workspaces/${scopeId}/notes` : "/notes";
  const filesPath = shared ? `/workspaces/${scopeId}/storage` : "/files";

  const notesQuery = useQuery({
    queryKey: ["productivity-notes", scopeId ?? "personal", noteFilter],
    queryFn: () =>
      apiRequest<Note[]>(
        noteFilter === "trash"
          ? `${notesPath}?trash=true`
          : noteFilter === "archived"
            ? `${notesPath}?archived=true`
            : notesPath
      ),
    enabled: !shared || Boolean(scopeId),
  });

  const filesQuery = useQuery({
    queryKey: ["productivity-files", scopeId ?? "personal"],
    queryFn: () => apiRequest<{ files: ProductivityFile[] }>(filesPath),
    enabled: Boolean(draft) && (!shared || Boolean(scopeId)),
  });

  const notes = useMemo(() => {
    let allNotes = (notesQuery.data ?? []).filter((note) =>
      noteFilter === "trash" ? Boolean(note.deletedAt) : !note.deletedAt
    );
    if (noteFilter === "favourites") allNotes = allNotes.filter((note) => note.isFavorite);
    if (noteFilter === "pinned") allNotes = allNotes.filter((note) => note.isPinned);
    if (noteFilter === "recent") {
      const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      allNotes = allNotes.filter((note) => new Date(note.updatedAt).getTime() >= weekAgo);
    }
    const term = search.trim().toLowerCase();
    return term
      ? allNotes.filter((note) =>
          `${note.title}\n${noteText(note.body)}`.toLowerCase().includes(term)
        )
      : allNotes;
  }, [notesQuery.data, search, noteFilter]);

  const selectedNote = draft?.id ? notes.find((note) => note.id === draft.id) : undefined;
  const dirty = isDirty(draft);
  const files = filesQuery.data?.files ?? [];
  const editorText = draft ? noteText(draft.body).trim() : "";
  const wordCount = editorText ? editorText.split(/\s+/).length : 0;
  const characterCount = editorText.length;

  useEffect(() => {
    if (!draft) return;
    const viewport = window.visualViewport;
    if (!viewport) return;
    let frame = 0;
    const adjustForKeyboard = () => {
      const keyboardInset = Math.max(
        0,
        window.innerHeight - viewport.height - viewport.offsetTop
      );
      document.documentElement.style.setProperty("--imara-keyboard-inset", `${keyboardInset}px`);
      document.documentElement.style.setProperty("--imara-visual-height", `${viewport.height}px`);
      if (!keyboardInset) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const focused = document.activeElement;
        if (!(focused instanceof HTMLElement)) return;
        const visibleBottom = viewport.offsetTop + viewport.height - 16;
        const bounds = focused.getBoundingClientRect();
        if (bounds.bottom > visibleBottom) {
          window.scrollBy({ top: bounds.bottom - visibleBottom, behavior: "auto" });
        }
      });
    };
    viewport.addEventListener("resize", adjustForKeyboard);
    viewport.addEventListener("scroll", adjustForKeyboard);
    adjustForKeyboard();
    return () => {
      viewport.removeEventListener("resize", adjustForKeyboard);
      viewport.removeEventListener("scroll", adjustForKeyboard);
      cancelAnimationFrame(frame);
      document.documentElement.style.removeProperty("--imara-keyboard-inset");
      document.documentElement.style.removeProperty("--imara-visual-height");
    };
  }, [Boolean(draft)]);

  useEffect(
    () => () => {
      dictationAbort.current?.abort();
      dictationSession.current?.cancel();
    },
    []
  );

  const saveMutation = useMutation({
    mutationFn: async (value: NoteDraft) => {
      if (saveInFlight.current) throw new Error("Saving the previous change. Please wait.");
      saveInFlight.current = true;
      setSaveError("");
      const payload = {
        title: value.title.trim(),
        body: value.body.trim(),
        fileIds: value.fileIds,
      };
      return value.id
        ? apiRequest<Note>(`${notesPath}/${encodeURIComponent(value.id)}`, {
            method: "PATCH",
            body: JSON.stringify(payload),
          })
        : apiRequest<Note>(notesPath, {
            method: "POST",
            body: JSON.stringify(payload),
          });
    },
    onSuccess: async (note, savedDraft) => {
      saveInFlight.current = false;
      await queryClient.invalidateQueries({
        queryKey: ["productivity-notes", scopeId ?? "personal"],
      });
      const fileIds = note.attachments.map(({ fileId }) => fileId);
      const current = activeDraft.current;
      const unchanged =
        current?.session === savedDraft.session &&
        current.title === savedDraft.title &&
        current.body === savedDraft.body &&
        current.fileIds.join(",") === savedDraft.fileIds.join(",");
      setDraft((value) =>
        value?.session === savedDraft.session
          ? {
              ...value,
              id: note.id,
              originalTitle: note.title,
              originalBody: note.body,
              originalFileIds: fileIds,
              ...(unchanged ? { title: note.title, body: note.body, fileIds } : {}),
            }
          : value
      );
      setAutosaveState(unchanged ? "saved" : "idle");
      setFeedback(unchanged ? "Saved" : "");
    },
    onError: (cause) => {
      saveInFlight.current = false;
      const message = cause instanceof Error ? cause.message : "The note could not be saved.";
      setSaveError(message);
      setAutosaveState("failed");
    },
  });

  const updateNoteMutation = useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      patch: Partial<Pick<Note, "isFavorite" | "isPinned" | "isArchived">>;
    }) =>
      apiRequest<Note>(`${notesPath}/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["productivity-notes", scopeId ?? "personal"],
      });
    },
  });

  const restoreMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<Note>(`${notesPath}/${encodeURIComponent(id)}/restore`, { method: "POST" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["productivity-notes", scopeId ?? "personal"],
      });
      setFeedback("Note restored");
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: async (note: Note) =>
      apiRequest<Note>(notesPath, {
        method: "POST",
        body: JSON.stringify({
          title: `${note.title || "Untitled note"} (Copy)`.slice(0, 120),
          body: note.body,
          isFavorite: false,
          isPinned: false,
          isArchived: false,
          fileIds: note.attachments.map(({ fileId }) => fileId),
        }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["productivity-notes", scopeId ?? "personal"],
      });
      setFeedback("Note duplicated");
    },
  });

  function triggerImmediateSave(targetDraft: NoteDraft | null) {
    if (
      !targetDraft ||
      !targetDraft.title.trim() ||
      !hasNoteContent(targetDraft.body) ||
      dictating ||
      dictationBusy ||
      saveMutation.isPending ||
      saveInFlight.current
    ) {
      return;
    }
    if (autosaveTimer.current) {
      window.clearTimeout(autosaveTimer.current);
      autosaveTimer.current = null;
    }
    setFeedback("");
    setSaveError("");
    setAutosaveState("saving");
    saveMutation.mutate(targetDraft);
  }

  useEffect(() => {
    if (!draft || dictating || dictationBusy) return;
    if (!draft.title.trim() || !hasNoteContent(draft.body)) return;
    if (!dirty) return;
    if (autosaveState === "failed") return;
    if (saveMutation.isPending || saveInFlight.current) return;
    setAutosaveState("saving");
    const timer = window.setTimeout(() => {
      autosaveTimer.current = null;
      saveMutation.mutate(draft);
    }, 900);
    autosaveTimer.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (autosaveTimer.current === timer) autosaveTimer.current = null;
    };
  }, [draft, dictating, dictationBusy, dirty, autosaveState, saveMutation.isPending]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      if (mod && key === "s") {
        if (!activeDraft.current) return;
        event.preventDefault();
        triggerImmediateSave(activeDraft.current);
        return;
      }

      const target = event.target as HTMLElement | null;
      const isTyping =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);

      if (!activeDraft.current && ((mod && key === "k") || (!mod && !event.altKey && event.key === "/" && !isTyping))) {
        if (searchInputRef.current) {
          event.preventDefault();
          searchInputRef.current.focus();
          searchInputRef.current.select();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dictating, dictationBusy, saveMutation.isPending]);

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<void>(`${notesPath}/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["productivity-notes", scopeId ?? "personal"],
      });
      setDraft(null);
      setFeedback("Note moved to trash");
    },
    onError: (cause) =>
      setFeedback(cause instanceof Error ? cause.message : "The note could not be deleted."),
  });

  function cancelDictation() {
    dictationAbort.current?.abort();
    dictationAbort.current = null;
    dictationSession.current?.cancel();
    dictationSession.current = null;
    setDictating(false);
    setDictationBusy(false);
    setDictationError("");
    setDictationStatus("");
  }

  function chooseNote(note: Note) {
    if (dirty && !window.confirm("Discard your unsaved changes?")) return;
    cancelDictation();
    setFeedback("");
    setSaveError("");
    setAutosaveState("idle");
    const fileIds = note.attachments.map(({ fileId }) => fileId);
    const session = ++editorSession.current;
    setDraft({
      id: note.id,
      session,
      title: note.title,
      body: note.body,
      fileIds,
      originalTitle: note.title,
      originalBody: note.body,
      originalFileIds: fileIds,
    });
  }

  function startNote() {
    if (dirty && !window.confirm("Discard your unsaved changes?")) return;
    cancelDictation();
    setFeedback("");
    setSaveError("");
    setAutosaveState("idle");
    const session = ++editorSession.current;
    setDraft({
      id: null,
      session,
      title: "",
      body: "",
      fileIds: [],
      originalTitle: "",
      originalBody: "",
      originalFileIds: [],
    });
  }

  async function toggleDictation() {
    if (dictating) {
      setDictationBusy(true);
      setDictating(false);
      setDictationStatus("Transcribing on this device…");
      dictationSession.current?.stop();
      return;
    }
    setDictationError("");
    setDictationBusy(true);
    const controller = new AbortController();
    dictationAbort.current = controller;
    try {
      const session = await startLocalModelDictation(
        (text) => {
          const editor = noteEditor.current;
          if (!editor || editor.isDestroyed) return;
          const spacer = editor.getText().trim() ? " " : "";
          editor.chain().focus("end").insertContent(`${spacer}${text}`).run();
        },
        setDictationStatus,
        () => {
          dictationSession.current = null;
          dictationAbort.current = null;
          setDictating(false);
          setDictationBusy(false);
          setDictationStatus("");
        },
        (message) => setDictationError(message),
        controller.signal
      );
      if (controller.signal.aborted) {
        session.cancel();
        return;
      }
      dictationSession.current = session;
      setDictating(true);
      setDictationBusy(false);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (!(cause instanceof DOMException && cause.name === "AbortError")) {
        setDictationError(
          cause instanceof Error ? cause.message : "Local dictation could not start."
        );
      }
      dictationAbort.current = null;
      setDictationBusy(false);
      setDictationStatus("");
    }
  }

  function saveNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    triggerImmediateSave(draft);
  }

  async function deleteNote() {
    if (!draft?.id || !window.confirm("Delete this note? This can’t be undone.")) return;
    cancelDictation();
    setFeedback("");
    deleteMutation.mutate(draft.id);
  }

  function toggleAttachment(fileId: string) {
    setDraft((current) => {
      if (!current) return current;
      const exists = current.fileIds.includes(fileId);
      return {
        ...current,
        fileIds: exists
          ? current.fileIds.filter((id) => id !== fileId)
          : [...current.fileIds, fileId],
      };
    });
    setFeedback("");
    setSaveError("");
    setAutosaveState("idle");
  }

  const filterOptions: Array<
    ["all" | "recent" | "favourites" | "pinned" | "archived" | "trash", string]
  > = [
    ["all", "All"],
    ["recent", "Recent"],
    ["favourites", "Favourites"],
    ["pinned", "Pinned"],
    ["archived", "Archived"],
    ["trash", "Trash"],
  ];

  return (
    <PageShell
      eyebrow={shared ? "BUSINESS WORKSPACE" : "PERSONAL SPACE"}
      title="IMARA Notes"
      description="Keep meeting notes, ideas, and records connected to your workspace."
    >
      <main className="mx-auto w-full max-w-5xl bg-slate-50/60 px-4 py-6 text-slate-900 sm:px-6 sm:py-8">
        {shared && workspacesQuery.isError ? (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800"
          >
            <AlertCircle size={15} className="shrink-0 text-rose-600" />
            <span>Workspaces could not be loaded. Try refreshing the page.</span>
          </div>
        ) : shared && !workspace ? (
          <div className="rounded-2xl border border-slate-200/80 bg-white p-8 text-center text-sm text-slate-500 shadow-2xs">
            Join a business workspace to view shared notes.
          </div>
        ) : !draft ? (
          <section aria-label="Notes" className="space-y-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  {shared ? "Shared notes" : "Your notes"}
                </h2>
                <span className="rounded-full bg-slate-200/70 px-2 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">
                  {notes.length}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <button
                  type="button"
                  onClick={startNote}
                  className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl bg-[#09294b] px-3.5 text-xs font-semibold text-white transition hover:bg-[#0A192F]"
                >
                  <Plus size={14} />
                  <span>Create a note</span>
                </button>
                {shared && workspaces.length > 1 && (
                  <label className="inline-flex shrink-0 items-center gap-2 text-xs font-medium text-slate-600">
                    <span className="sr-only">Workspace</span>
                    <select
                      value={workspace?.id ?? ""}
                      onChange={(event) => selectWorkspace(event.target.value)}
                      aria-label="Select business workspace"
                      className="max-w-36 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-900 transition focus:border-[#09294b] focus:outline-none"
                    >
                      {workspaces.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="relative flex-1 sm:w-64 sm:flex-initial">
                  <Search
                    size={15}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-400"
                  />
                  <input
                    ref={searchInputRef}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search notes (/ or ⌘K)..."
                    aria-label="Search notes"
                    className="w-full rounded-xl border border-slate-200/80 bg-white py-2 pr-3 pl-9 text-xs text-slate-900 placeholder:text-slate-400 transition focus:border-[#09294b] focus:outline-none"
                  />
                </label>

                <div
                  className="inline-flex rounded-xl border border-slate-200/80 bg-white p-0.5"
                  aria-label="Notes layout"
                >
                  <button
                    type="button"
                    aria-label="Grid view"
                    aria-pressed={viewMode === "grid"}
                    onClick={() => setViewMode("grid")}
                    className={`rounded-lg p-1.5 transition ${
                      viewMode === "grid"
                        ? "bg-[#09294b] text-white"
                        : "text-slate-500 hover:text-slate-900"
                    }`}
                  >
                    <Grid2X2 size={15} />
                  </button>
                  <button
                    type="button"
                    aria-label="List view"
                    aria-pressed={viewMode === "list"}
                    onClick={() => setViewMode("list")}
                    className={`rounded-lg p-1.5 transition ${
                      viewMode === "list"
                        ? "bg-[#09294b] text-white"
                        : "text-slate-500 hover:text-slate-900"
                    }`}
                  >
                    <List size={15} />
                  </button>
                </div>
              </div>
            </div>

            <div
              className="flex gap-1.5 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              aria-label="Notes filters"
            >
              {filterOptions.map(([value, label]) => {
                const active = noteFilter === value;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setNoteFilter(value)}
                    className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? "bg-[#09294b] text-white"
                        : "border border-slate-200/80 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {feedback && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-xl border border-[#20ad43]/25 bg-[#20ad43]/10 px-3.5 py-2.5 text-xs font-medium text-[#15803d]"
              >
                <Check size={14} className="shrink-0" />
                <span>{feedback}</span>
              </div>
            )}

            {notesQuery.isPending ? (
              <div className="flex items-center justify-center rounded-2xl border border-slate-200/80 bg-white py-20 text-slate-400">
                <LoaderCircle className="animate-spin" size={20} />
              </div>
            ) : notesQuery.isError ? (
              <div
                role="alert"
                className="flex flex-col items-start justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-xs text-rose-800 sm:flex-row sm:items-center"
              >
                <span>
                  {notesQuery.error instanceof Error
                    ? notesQuery.error.message
                    : "Notes could not be loaded."}
                </span>
                <button
                  type="button"
                  onClick={() => void notesQuery.refetch()}
                  className="w-full rounded-lg bg-[#09294b] px-3.5 py-2 font-medium text-white hover:bg-[#0A192F] sm:w-auto sm:py-1.5"
                >
                  Try again
                </button>
              </div>
            ) : notes.length ? (
              <div
                className={
                  viewMode === "list"
                    ? "divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200/80 bg-white"
                    : "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
                }
              >
                {notes.map((note) => {
                  const plainPreview = noteText(note.body).replace(/\s+/g, " ").trim();
                  return (
                    <article
                      key={note.id}
                      className={`group flex justify-between bg-white transition hover:bg-slate-50/70 ${
                        viewMode === "list"
                          ? "flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:px-5"
                          : "flex-col rounded-2xl border border-slate-200/80 p-4 shadow-2xs hover:border-slate-300"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => chooseNote(note)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="truncate text-sm font-semibold text-slate-900 group-hover:text-[#09294b]">
                            {note.title || "Untitled note"}
                          </h3>
                          {note.isPinned && (
                            <Pin size={13} className="shrink-0 text-[#20ad43]" />
                          )}
                        </div>
                        <p
                          className={`mt-1 text-xs leading-relaxed text-slate-500 ${
                            viewMode === "list" ? "line-clamp-1" : "line-clamp-3"
                          }`}
                        >
                          {plainPreview || "Empty note"}
                        </p>
                        <div className="mt-2.5 flex items-center gap-3 text-[11px] text-slate-400">
                          <span>{dateLabel(note.updatedAt)}</span>
                          {note.attachments.length > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <Paperclip size={11} />
                              {note.attachments.length}
                            </span>
                          )}
                        </div>
                      </button>

                      <div
                        className={`flex items-center gap-1 text-slate-400 ${
                          viewMode === "list"
                            ? "justify-end border-t border-slate-100 pt-2 sm:border-t-0 sm:pt-0"
                            : "mt-3 border-t border-slate-100 pt-2.5"
                        }`}
                      >
                        {note.deletedAt ? (
                          <button
                            type="button"
                            title="Restore note"
                            onClick={() => restoreMutation.mutate(note.id)}
                            className="rounded-lg p-1.5 transition hover:bg-emerald-50 hover:text-[#20ad43]"
                          >
                            <ArchiveRestore size={14} />
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              title={note.isFavorite ? "Remove favourite" : "Favourite"}
                              aria-pressed={note.isFavorite}
                              onClick={() =>
                                updateNoteMutation.mutate({
                                  id: note.id,
                                  patch: { isFavorite: !note.isFavorite },
                                })
                              }
                              className={`rounded-lg p-1.5 transition hover:bg-slate-100 ${
                                note.isFavorite ? "text-amber-500" : "hover:text-slate-700"
                              }`}
                            >
                              <Star
                                size={14}
                                fill={note.isFavorite ? "currentColor" : "none"}
                              />
                            </button>
                            <button
                              type="button"
                              title={note.isPinned ? "Unpin note" : "Pin note"}
                              aria-pressed={note.isPinned}
                              onClick={() =>
                                updateNoteMutation.mutate({
                                  id: note.id,
                                  patch: { isPinned: !note.isPinned },
                                })
                              }
                              className={`rounded-lg p-1.5 transition hover:bg-slate-100 ${
                                note.isPinned ? "text-[#20ad43]" : "hover:text-slate-700"
                              }`}
                            >
                              {note.isPinned ? <PinOff size={14} /> : <Pin size={14} />}
                            </button>
                            <button
                              type="button"
                              title={note.isArchived ? "Unarchive note" : "Archive note"}
                              aria-pressed={note.isArchived}
                              onClick={() =>
                                updateNoteMutation.mutate({
                                  id: note.id,
                                  patch: { isArchived: !note.isArchived },
                                })
                              }
                              className="rounded-lg p-1.5 transition hover:bg-slate-100 hover:text-slate-700"
                            >
                              {note.isArchived ? (
                                <ArchiveRestore size={14} />
                              ) : (
                                <Archive size={14} />
                              )}
                            </button>
                            <button
                              type="button"
                              title="Duplicate note"
                              onClick={() => duplicateMutation.mutate(note)}
                              className="rounded-lg p-1.5 transition hover:bg-slate-100 hover:text-slate-700"
                            >
                              <Copy size={14} />
                            </button>
                            <button
                              type="button"
                              title="Move to trash"
                              onClick={() => deleteMutation.mutate(note.id)}
                              className="rounded-lg p-1.5 transition hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 size={14} />
                            </button>
                          </>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-col items-center rounded-2xl border border-dashed border-slate-200 bg-white px-4 py-14 text-center">
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-400">
                  <FileText size={19} />
                </span>
                <p className="mt-3 text-sm font-semibold text-slate-900">
                  {search ? "No matching notes" : "No notes yet"}
                </p>
                <p className="mt-1 max-w-xs text-xs text-slate-500">
                  {search
                    ? "Try a different keyword or filter."
                    : "Start writing whenever you have an idea or meeting summary."}
                </p>
                {!search && (
                  <button
                    type="button"
                    onClick={startNote}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[#09294b] px-4 py-2 text-xs font-medium text-white transition hover:bg-[#0A192F]"
                  >
                    <Plus size={14} />
                    <span>Write first note</span>
                  </button>
                )}
              </div>
            )}
          </section>
        ) : (
          <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-2xs">
            <form onSubmit={saveNote} className="flex flex-col">
              <div className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-slate-100 bg-white/90 px-4 py-3 backdrop-blur-md sm:px-6">
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (dirty && !window.confirm("Discard your unsaved changes?")) return;
                      cancelDictation();
                      setDraft(null);
                      setFeedback("");
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-950"
                  >
                    <ArrowLeft size={14} />
                    <span>Notes</span>
                  </button>
                  <span className="text-xs text-slate-300">/</span>
                  <span className="text-xs font-medium text-slate-500">
                    {shared ? "Shared" : "Personal"}
                    {selectedNote ? ` · ${dateLabel(selectedNote.updatedAt)}` : ""}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <span className="hidden text-xs text-slate-400 sm:inline" role="status">
                    {saveMutation.isPending || autosaveState === "saving"
                      ? "Saving…"
                      : autosaveState === "failed" || saveMutation.isError
                        ? "Save failed"
                        : dirty
                          ? "Unsaved · ⌘S"
                          : autosaveState === "saved" || draft.id || feedback
                            ? "Saved"
                            : ""}
                  </span>
                  {draft.id && (
                    <button
                      type="button"
                      onClick={() => void deleteNote()}
                      disabled={deleteMutation.isPending}
                      aria-label="Delete note"
                      className="rounded-xl p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-6 p-4 sm:p-6">
                {saveError && (
                  <p
                    role="alert"
                    className="flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
                  >
                    <AlertCircle size={14} className="shrink-0 text-rose-600" />
                    <span>{saveError}</span>
                  </p>
                )}

                <input
                  value={draft.title}
                  onChange={(event) => {
                    setDraft((current) =>
                      current ? { ...current, title: event.target.value } : current
                    );
                    setFeedback("");
                    setSaveError("");
                    setAutosaveState("idle");
                  }}
                  maxLength={120}
                  required
                  placeholder="Note title"
                  aria-label="Note title"
                  className="w-full border-0 bg-transparent p-0 text-xl font-semibold tracking-tight text-slate-950 placeholder:text-slate-300 focus:outline-none sm:text-2xl"
                />

                <RichNoteEditor
                  key={draft.session}
                  initialContent={draft.body}
                  onChange={(body) => {
                    setDraft((current) => (current ? { ...current, body } : current));
                    setFeedback("");
                    setSaveError("");
                    setAutosaveState("idle");
                  }}
                  onEditorReady={(editor) => {
                    noteEditor.current = editor;
                  }}
                />

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-400">
                  <span className="tabular-nums">
                    {wordCount} {wordCount === 1 ? "word" : "words"} · {characterCount}{" "}
                    {characterCount === 1 ? "char" : "chars"}
                  </span>
                  <span className="sm:hidden" role="status">
                    {saveMutation.isPending || autosaveState === "saving"
                      ? "Saving…"
                      : autosaveState === "failed" || saveMutation.isError
                        ? "Save failed"
                        : dirty
                          ? "Unsaved"
                          : autosaveState === "saved" || draft.id || feedback
                            ? "Saved"
                            : ""}
                  </span>
                </div>

                <div className="flex flex-col gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <button
                    type="button"
                    onClick={() => void toggleDictation()}
                    disabled={dictationBusy}
                    className={`inline-flex items-center justify-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition sm:w-auto ${
                      dictating
                        ? "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                        : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                    }`}
                  >
                    {dictationBusy ? (
                      <LoaderCircle size={14} className="animate-spin" />
                    ) : dictating ? (
                      <Square size={13} />
                    ) : (
                      <Mic size={14} />
                    )}
                    <span>
                      {dictationBusy
                        ? dictationStatus.toLowerCase().includes("transcrib")
                          ? "Transcribing…"
                          : "Preparing…"
                        : dictating
                          ? "Stop dictation"
                          : "Dictate"}
                    </span>
                  </button>
                  <span className="text-xs text-slate-500" role="status" aria-live="polite">
                    {dictationStatus || "Local on-device transcription · cached after first use."}
                  </span>
                </div>

                {dictationError && (
                  <p
                    role="alert"
                    className="flex items-center gap-1.5 text-xs font-medium text-rose-700"
                  >
                    <AlertCircle size={14} className="shrink-0 text-rose-600" />
                    <span>{dictationError}</span>
                  </p>
                )}

                <fieldset className="space-y-2">
                  <legend className="text-xs font-medium text-slate-600">
                    Attachments ({draft.fileIds.length})
                  </legend>
                  {filesQuery.isPending ? (
                    <p className="text-xs text-slate-400">Loading files…</p>
                  ) : files.length ? (
                    <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-slate-200/80 bg-slate-50/40 p-2">
                      {files.map((file) => {
                        const checked = draft.fileIds.includes(file.id);
                        return (
                          <label
                            key={file.id}
                            className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs text-slate-700 transition hover:bg-white"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleAttachment(file.id)}
                              className="rounded border-slate-300 text-[#09294b] focus:ring-[#09294b]"
                            />
                            <span className="truncate">{fileLabel(file)}</span>
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">No workspace files available.</p>
                  )}
                </fieldset>
              </div>
            </form>
          </section>
        )}
      </main>
    </PageShell>
  );
}
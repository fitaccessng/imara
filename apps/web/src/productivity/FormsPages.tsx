import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Eye,
  FilePlus2,
  Link2,
  LoaderCircle,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useParams } from "react-router-dom";
import { apiRequest } from "../lib/api";
import { buildPublicAppUrl } from "../lib/public-url";
import { PageShell } from "../pages/PageShell";
import { useWorkspaceScope } from "../workspaces/useWorkspaceScope";
import "../documents/documents.css";
import type { FormQuestion, FormQuestionType, FormResponse, WorkspaceForm } from "./types";

type QuestionDraft = FormQuestion & { choicesText: string };
type FormDraft = { id?: string; title: string; description: string; questions: QuestionDraft[] };

const questionTypes: Array<{ value: FormQuestionType; label: string }> = [
  { value: "SHORT_ANSWER", label: "Short answer" },
  { value: "PARAGRAPH", label: "Paragraph" },
  { value: "EMAIL", label: "Email" },
  { value: "NUMBER", label: "Number" },
  { value: "MULTIPLE_CHOICE", label: "Multiple choice" },
  { value: "CHECKBOXES", label: "Checkboxes" },
  { value: "FILE_UPLOAD", label: "File upload (PDF/JPEG/PNG)" },
];

function freshQuestion(): QuestionDraft {
  return { id: crypto.randomUUID(), prompt: "", type: "SHORT_ANSWER", required: false, choicesText: "" };
}

function toDraft(form: WorkspaceForm): FormDraft {
  return {
    id: form.id,
    title: form.title,
    description: form.description ?? "",
    questions: form.schema.questions.map((question) => ({ ...question, choicesText: question.choices?.join("\n") ?? "" })),
  };
}

function cleanQuestion(question: QuestionDraft): FormQuestion {
  const { choicesText, ...clean } = question;
  const choiceType = clean.type === "MULTIPLE_CHOICE" || clean.type === "CHECKBOXES";
  return {
    ...clean,
    prompt: clean.prompt.trim(),
    ...(choiceType ? { choices: choicesText.split("\n").map((choice) => choice.trim()).filter(Boolean) } : {}),
  };
}

function hasFormDraftChanges(draft: FormDraft, saved: WorkspaceForm | null): boolean {
  if (!saved) {
    return Boolean(
      draft.title.trim() ||
      draft.description.trim() ||
      draft.questions.some((question) =>
        question.prompt.trim() ||
        question.choicesText.trim() ||
        question.required ||
        question.type !== "SHORT_ANSWER"
      )
    );
  }
  if (
    draft.title.trim() !== saved.title ||
    draft.description.trim() !== (saved.description ?? "") ||
    draft.questions.length !== saved.schema.questions.length
  ) return true;

  return draft.questions.some((question, index) => {
    const original = saved.schema.questions[index];
    const isChoiceQuestion = question.type === "MULTIPLE_CHOICE" || question.type === "CHECKBOXES";
    const choices = isChoiceQuestion
      ? question.choicesText.split("\n").map((choice) => choice.trim()).filter(Boolean)
      : [];
    const originalChoices = isChoiceQuestion ? original.choices ?? [] : [];
    return question.id !== original.id ||
      question.prompt.trim() !== original.prompt ||
      question.type !== original.type ||
      question.required !== original.required ||
      JSON.stringify(choices) !== JSON.stringify(originalChoices);
  });
}

function publicFormUrl(token: string): string {
  return buildPublicAppUrl(
    `/form/${encodeURIComponent(token)}`,
    import.meta.env.VITE_PUBLIC_APP_URL,
    window.location.origin,
  );
}

export function FormsPage() {
  const { workspaces, workspace, workspacesQuery, selectWorkspace } = useWorkspaceScope();
  const queryClient = useQueryClient();
  const workspaceId = workspace?.id;
  const basePath = `/workspaces/${workspaceId}/forms`;
  const [draft, setDraft] = useState<FormDraft | null>(null);
  const [selectedForm, setSelectedForm] = useState<WorkspaceForm | null>(null);
  const [activePanel, setActivePanel] = useState<"EDITOR" | "RESPONSES">("EDITOR");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [shareLink, setShareLink] = useState("");
  useEffect(() => {
    setSelectedForm(null);
    setDraft(null);
    setActivePanel("EDITOR");
    setShareLink("");
    setMessage("");
    setError("");
  }, [workspaceId]);

  const formsQuery = useQuery({
    queryKey: ["workspace-forms", workspaceId],
    queryFn: () => apiRequest<WorkspaceForm[]>(basePath),
    enabled: Boolean(workspaceId),
  });
  const responsesQuery = useQuery({
    queryKey: ["workspace-form-responses", workspaceId, selectedForm?.id],
    queryFn: () => apiRequest<FormResponse[]>(`${basePath}/${selectedForm?.id}/responses`),
    enabled: Boolean(selectedForm?.id && activePanel === "RESPONSES"),
  });

  const save = useMutation({
    mutationFn: (value: FormDraft) => {
      const payload = {
        title: value.title.trim(),
        description: value.description.trim() || null,
        schema: { questions: value.questions.map(cleanQuestion) },
      };
      return apiRequest<WorkspaceForm>(value.id ? `${basePath}/${value.id}` : basePath, {
        method: value.id ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      });
    },
    onSuccess: async (form) => {
      await queryClient.invalidateQueries({ queryKey: ["workspace-forms", workspaceId] });
      setSelectedForm(form);
      setDraft(toDraft(form));
      setMessage("Form saved.");
      setError("");
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : "The form could not be saved."),
  });
  const share = useMutation({
    mutationFn: (formId: string) => apiRequest<{ token: string }>(`${basePath}/${formId}/share`, { method: "POST" }),
    onSuccess: async ({ token }) => {
      try {
        setShareLink(publicFormUrl(token));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "The public form URL is not configured correctly.");
        return;
      }
      setMessage("A new public link is ready. Earlier links stay active until sharing is disabled.");
      await queryClient.invalidateQueries({ queryKey: ["workspace-forms", workspaceId] });
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : "The share link could not be created."),
  });
  const revoke = useMutation({
    mutationFn: (formId: string) => apiRequest<void>(`${basePath}/${formId}/share`, { method: "DELETE" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["workspace-forms", workspaceId] });
      setMessage("The form link has been disabled.");
      setShareLink("");
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : "The public link could not be disabled."),
  });
  const remove = useMutation({
    mutationFn: (formId: string) => apiRequest<void>(`${basePath}/${formId}`, { method: "DELETE" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["workspace-forms", workspaceId] });
      setSelectedForm(null);
      setDraft(null);
      setActivePanel("EDITOR");
      setMessage("Form deleted.");
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : "The form could not be deleted."),
  });

  const forms = formsQuery.data ?? [];
  const selectedIsCurrent = selectedForm ? forms.find((form) => form.id === selectedForm.id) : null;
  const activeResponseForm = selectedForm ? selectedIsCurrent ?? selectedForm : null;

  function openForm(form: WorkspaceForm) {
    if (
      draft &&
      activePanel === "EDITOR" &&
      hasFormDraftChanges(draft, selectedForm) &&
      !window.confirm("Discard your unsaved changes and open another form?")
    ) return;
    setSelectedForm(form);
    setDraft(toDraft(form));
    setActivePanel("EDITOR");
    setMessage("");
    setError("");
    setShareLink("");
  }

  function openResponses() {
    setActivePanel("RESPONSES");
    setMessage("");
    setError("");
  }

  function closeForm() {
    setSelectedForm(null);
    setDraft(null);
    setActivePanel("EDITOR");
    setMessage("");
    setError("");
    setShareLink("");
  }

  function updateQuestion(index: number, patch: Partial<QuestionDraft>) {
    setDraft((current) => current ? {
      ...current,
      questions: current.questions.map((question, itemIndex) => itemIndex === index ? { ...question, ...patch } : question),
    } : current);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft?.title.trim()) {
      setError("Add a form title.");
      return;
    }
    if (!draft.questions.length) {
      setError("Add at least one question before sharing the form.");
      return;
    }
    if (draft.questions.some((question) => !question.prompt.trim())) {
      setError("Every question needs a prompt.");
      return;
    }
    save.mutate(draft);
  }

  return (
    <PageShell
      eyebrow="BUSINESS WORKSPACE"
      title="IMARA Forms"
      description="Build shareable forms and collect responses directly in the workspace."
      showHeading={false}
    >
      <main className="document-studio-page workspace-forms-page">
        <header className="document-studio-page-head">
          <div className="document-studio-page-copy">
            <p className="document-studio-kicker">
              IMARA <span>/</span> BUSINESS WORKSPACE
            </p>
            <h1>Workspace forms</h1>
            <p>Build thoughtful forms, share them with your team, and keep every response in one place.</p>
            {workspace && workspaces.length > 1 && (
              <label className="workspace-form-workspace-select">
                <span>Workspace</span>
                <span>
                  <select
                    value={workspace.id}
                    onChange={(event) => {
                      closeForm();
                      selectWorkspace(event.target.value);
                    }}
                    aria-label="Select business workspace"
                  >
                    {workspaces.map((item) => (
                      <option key={item.id} value={item.id}>{item.name}</option>
                    ))}
                  </select>
                  <ChevronDown size={14} aria-hidden="true" />
                </span>
              </label>
            )}
          </div>

          <section className="document-studio-template-picker" aria-label="Create a form">
            <div className="document-studio-template-heading">
              <span>GET STARTED</span>
              <span>One simple step</span>
            </div>
            <div className="document-studio-create">
              <button
                type="button"
                className="document-studio-template"
                disabled={!workspace || save.isPending}
                onClick={() => {
                  if (
                    draft &&
                    activePanel === "EDITOR" &&
                    hasFormDraftChanges(draft, selectedForm) &&
                    !window.confirm("Discard your unsaved changes and create a new form?")
                  ) return;
                  closeForm();
                  setDraft({ title: "", description: "", questions: [freshQuestion()] });
                }}
              >
                <span className="document-studio-type-icon type-form"><FilePlus2 size={18} /></span>
                <span className="document-studio-template-copy">
                  <strong>Create a form</strong>
                  <small>Start with a blank form</small>
                </span>
                <Plus size={16} aria-hidden="true" />
              </button>
            </div>
          </section>
        </header>

        {workspacesQuery.isError ? (
          <p role="alert" className="document-studio-error workspace-forms-alert">
            Workspaces could not be loaded. Try refreshing the page.
          </p>
        ) : !workspace ? (
          <section className="document-studio">
            <div className="document-studio-welcome workspace-forms-welcome">
              <span className="document-studio-welcome-mark"><ClipboardList size={23} /></span>
              <p className="eyebrow">BUSINESS WORKSPACE</p>
              <h2>Your team’s forms<br />start here.</h2>
              <p>Join or create a business workspace to build forms and manage responses together.</p>
            </div>
          </section>
        ) : (
          <>
            <section className="document-studio workspace-forms-studio" aria-label="Workspace form library">
              <aside className="document-studio-rail">
                <div className="document-studio-rail-heading">
                  <div>
                    <h2>Form library</h2>
                    <span>{forms.length} {forms.length === 1 ? "form" : "forms"} in {workspace.name}</span>
                  </div>
                  <span className="document-studio-count">{forms.length}</span>
                </div>

                <div className="document-studio-list workspace-form-library">
                  {formsQuery.isPending ? (
                    <p className="document-studio-muted">Loading your forms…</p>
                  ) : formsQuery.isError ? (
                    <div className="document-studio-error">
                      <p>{formsQuery.error.message}</p>
                      <button type="button" onClick={() => void formsQuery.refetch()}>Try again</button>
                    </div>
                  ) : forms.length ? (
                    forms.map((form) => (
                      <button
                        key={form.id}
                        type="button"
                        aria-pressed={selectedForm?.id === form.id}
                        onClick={() => openForm(form)}
                        className={`document-studio-list-item ${selectedForm?.id === form.id ? "is-current" : ""}`}
                      >
                        <div className="document-studio-list-icon type-form"><ClipboardList size={16} /></div>
                        <span>
                          <strong>{form.title || "Untitled form"}</strong>
                          <small>{form.schema.questions.length} questions · {form.shareActive ? "Shared" : "Draft"}</small>
                        </span>
                        <em>{form.responseCount}</em>
                      </button>
                    ))
                  ) : (
                    <div className="document-studio-library-empty">
                      <ClipboardList size={20} />
                      <strong>No forms yet</strong>
                      <span>Create your first form to begin collecting responses.</span>
                    </div>
                  )}
                </div>
              </aside>

              <div className="document-studio-workspace">
                {(!draft && !activeResponseForm) ? (
                  <div className="document-studio-welcome">
                    <span className="document-studio-welcome-mark"><ClipboardList size={23} /></span>
                    <p className="eyebrow">YOUR WORKSPACE, ORGANIZED</p>
                    <h2>Good questions<br />make better work.</h2>
                    <p>Select a form from your library to edit it or review its responses. New forms are easy to create and ready to share with your team.</p>
                    <div className="document-studio-welcome-note">
                      <CheckCircle2 size={15} />
                      <span>Responses stay connected to this business workspace.</span>
                    </div>
                  </div>
                ) : (
                  <section className="document-studio-editor">
                    <div className="document-editor-topbar">
                      <div className="workspace-form-editor-controls">
                        <button type="button" className="document-back-button" onClick={closeForm}>
                          <ArrowLeft size={14} /> Form library
                        </button>
                        <button
                          type="button"
                          className="document-editor-close-mobile"
                          aria-label="Close form"
                          onClick={closeForm}
                        >
                          <X size={18} />
                        </button>
                        {activeResponseForm && activePanel === "RESPONSES" && (
                          <span className={`workspace-form-status ${activeResponseForm.shareActive ? "is-shared" : ""}`}>
                            <span />
                            {activeResponseForm.shareActive ? "Shared" : "Draft"}
                          </span>
                        )}
                      </div>
                      <div className="workspace-form-actions">
                        {activeResponseForm && (
                          <>
                            {activePanel === "EDITOR" ? (
                              <button type="button" onClick={openResponses} className="document-secondary-button">
                                <Eye size={14} /> Responses
                                <span>{activeResponseForm.responseCount}</span>
                              </button>
                            ) : (
                              <button type="button" onClick={() => setActivePanel("EDITOR")} className="document-secondary-button">
                                Edit form
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => share.mutate(activeResponseForm.id)}
                              disabled={share.isPending}
                              className="document-primary-button"
                            >
                              <Link2 size={14} /> {share.isPending ? "Sharing…" : "Share"}
                            </button>
                            {activeResponseForm.shareActive && (
                              <button
                                type="button"
                                onClick={() => revoke.mutate(activeResponseForm.id)}
                                disabled={revoke.isPending}
                                className="document-secondary-button"
                              >
                                {revoke.isPending ? "Disabling…" : "Disable link"}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                if (window.confirm(`Delete “${activeResponseForm.title}” and its responses?`)) {
                                  remove.mutate(activeResponseForm.id);
                                }
                              }}
                              disabled={remove.isPending}
                              aria-label={`Delete ${activeResponseForm.title}`}
                              className="document-icon-button workspace-form-delete"
                            >
                              <Trash2 size={15} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {message && <p role="status" className="document-studio-notice">{message}</p>}
                    {error && activePanel === "RESPONSES" && <p role="alert" className="form-alert workspace-forms-alert">{error}</p>}
                    {shareLink && (
                      <div className="document-share-link workspace-form-share-link">
                        <div className="document-share-link-head">
                          <Link2 size={15} />
                          <strong>Your form is ready to share</strong>
                          <span>Anyone with this link can respond</span>
                        </div>
                        <div>
                          <input readOnly aria-label="Public form link" value={shareLink} />
                          <button
                            type="button"
                            onClick={() => void navigator.clipboard.writeText(shareLink).then(
                              () => setMessage("Form link copied."),
                              () => setError("Clipboard access is unavailable. Select and copy the link."),
                            )}
                            className="document-secondary-button"
                          >
                            Copy link
                          </button>
                        </div>
                      </div>
                    )}

                    {activePanel === "EDITOR" && draft ? (
                      <form onSubmit={submit} className="document-editor-body workspace-form-editor">
                        <div className="document-editor-intro">
                          <span className="document-studio-type-icon type-form"><ClipboardList size={19} /></span>
                          <div>
                            <p className="document-studio-section-kicker">FORM BUILDER</p>
                            <h2>{draft.id ? "Edit your form" : "Create a new form"}</h2>
                            <p>Keep it clear, relevant, and easy to complete.</p>
                          </div>
                        </div>
                        <label className="document-editor-field document-title-field">
                          <span>Form title</span>
                          <input
                            required
                            maxLength={160}
                            value={draft.title}
                            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                            placeholder="e.g. Team feedback"
                          />
                        </label>
                        <label className="document-editor-field">
                          <span>Description <small>Optional introduction for respondents</small></span>
                          <textarea
                            maxLength={1000}
                            value={draft.description}
                            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                            rows={3}
                            placeholder="What should people know before they begin?"
                          />
                        </label>

                        <div className="form-question-editor">
                          <div className="form-question-heading">
                            <div>
                              <p className="eyebrow">FORM CONTENT</p>
                              <h3>Questions</h3>
                            </div>
                            <span>{draft.questions.length} {draft.questions.length === 1 ? "question" : "questions"}</span>
                          </div>
                          {draft.questions.map((question, index) => (
                            <article key={question.id} className="form-question-card workspace-form-question">
                              <div className="form-question-card-top">
                                <span className="workspace-form-question-number">{String(index + 1).padStart(2, "0")}</span>
                                <strong>Question {index + 1}</strong>
                                <button
                                  type="button"
                                  aria-label={`Remove question ${index + 1}`}
                                  onClick={() => setDraft({
                                    ...draft,
                                    questions: draft.questions.filter((_, itemIndex) => itemIndex !== index),
                                  })}
                                  className="document-icon-button"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                              <input
                                value={question.prompt}
                                maxLength={500}
                                onChange={(event) => updateQuestion(index, { prompt: event.target.value })}
                                placeholder="What would you like to ask?"
                                aria-label={`Question ${index + 1} prompt`}
                              />
                              <div className="workspace-form-question-options">
                                <select
                                  value={question.type}
                                  onChange={(event) => updateQuestion(index, {
                                    type: event.target.value as FormQuestionType,
                                    choicesText: "",
                                  })}
                                  aria-label={`Question ${index + 1} type`}
                                >
                                  {questionTypes.map((type) => (
                                    <option key={type.value} value={type.value}>{type.label}</option>
                                  ))}
                                </select>
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={question.required}
                                    onChange={(event) => updateQuestion(index, { required: event.target.checked })}
                                  />
                                  Required
                                </label>
                              </div>
                              {(question.type === "MULTIPLE_CHOICE" || question.type === "CHECKBOXES") && (
                                <label className="document-editor-field workspace-form-options">
                                  <span>Answer options <small>One per line</small></span>
                                  <textarea
                                    value={question.choicesText}
                                    onChange={(event) => updateQuestion(index, { choicesText: event.target.value })}
                                    rows={3}
                                  />
                                </label>
                              )}
                            </article>
                          ))}
                          <button
                            type="button"
                            onClick={() => setDraft({ ...draft, questions: [...draft.questions, freshQuestion()] })}
                            className="workspace-form-add-question"
                          >
                            <Plus size={15} /> Add a question
                          </button>
                        </div>

                        {error && <p role="alert" className="form-alert">{error}</p>}
                        <div className="document-editor-actions">
                          <button type="button" onClick={closeForm} className="document-secondary-button">Cancel</button>
                          <button type="submit" disabled={save.isPending} className="document-primary-button">
                            {save.isPending && <LoaderCircle size={14} className="document-spin" />}
                            {save.isPending ? "Saving…" : "Save form"}
                          </button>
                        </div>
                      </form>
                    ) : activePanel === "RESPONSES" && activeResponseForm ? (
                      <div className="form-response-panel">
                        <div className="document-editor-intro">
                          <span className="document-studio-type-icon type-form"><Eye size={19} /></span>
                          <div>
                            <p className="document-studio-section-kicker">FORM RESULTS</p>
                            <h2>{activeResponseForm.title}</h2>
                            <p>Responses collected in {workspace.name}.</p>
                          </div>
                        </div>
                        <div className="form-response-summary">
                          <span><ClipboardList size={19} /></span>
                          <div>
                            <strong>{responsesQuery.data?.length ?? activeResponseForm.responseCount}</strong>
                            <p>Total responses</p>
                          </div>
                        </div>
                        {responsesQuery.isPending ? (
                          <div className="workspace-form-loading"><LoaderCircle size={19} className="document-spin" /><span>Loading responses…</span></div>
                        ) : responsesQuery.isError ? (
                          <div role="alert" className="document-studio-error">
                            <p>{responsesQuery.error.message}</p>
                            <button type="button" onClick={() => void responsesQuery.refetch()}>Try again</button>
                          </div>
                        ) : responsesQuery.data?.length ? (
                          <div className="workspace-form-response-list">
                            {responsesQuery.data.map((response, index) => (
                              <article key={response.id} className="form-response-card">
                                <header>
                                  <span className="form-response-index">{String(index + 1).padStart(2, "0")}</span>
                                  <div>
                                    <strong>{response.respondentName}</strong>
                                    <small>{response.respondentEmail}</small>
                                  </div>
                                  <time>{new Intl.DateTimeFormat(undefined, {
                                    dateStyle: "medium",
                                    timeStyle: "short",
                                  }).format(new Date(response.submittedAt))}</time>
                                </header>
                                <dl>
                                  {activeResponseForm.schema.questions.map((question) => (
                                    <div key={question.id}>
                                      <dt>{question.prompt}</dt>
                                      <dd>{question.type === "FILE_UPLOAD" && response.answers[question.id]
                                        ? "File attached"
                                        : formatAnswer(response.answers[question.id])}</dd>
                                    </div>
                                  ))}
                                </dl>
                              </article>
                            ))}
                          </div>
                        ) : (
                          <div className="form-response-empty">
                            <Eye size={19} />
                            <strong>No responses yet</strong>
                            <span>When someone submits this form, their answers will appear here.</span>
                          </div>
                        )}
                      </div>
                    ) : null}
                  </section>
                )}
              </div>
            </section>
          </>
        )}
      </main>
    </PageShell>
  );
}

function formatAnswer(answer: unknown): string {
  if (typeof answer === "string" || typeof answer === "number") return String(answer);
  if (typeof answer === "boolean") return answer ? "Yes" : "No";
  if (Array.isArray(answer)) return answer.map((item) => typeof item === "string" ? item : JSON.stringify(item)).join(", ");
  if (answer && typeof answer === "object") return JSON.stringify(answer, null, 2);
  return "—";
}

interface PublicForm {
  id: string;
  title: string;
  description: string | null;
  schema: { questions: FormQuestion[] };
}

export function PublicFormPage() {
  const { token = "" } = useParams();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [submittedResponse, setSubmittedResponse] = useState<{ id: string; submittedAt: string } | null>(null);
  const formQuery = useQuery({
    queryKey: ["public-workspace-form", token],
    queryFn: () => apiRequest<PublicForm>(`/public-forms/${encodeURIComponent(token)}`),
    enabled: Boolean(token),
  });
  const submit = useMutation({
    mutationFn: () => apiRequest<{ id: string; submittedAt: string }>(`/public-forms/${encodeURIComponent(token)}/responses`, {
      method: "POST",
      body: JSON.stringify({ name: name.trim(), email: email.trim(), answers }),
    }),
    onSuccess: (response) => setSubmittedResponse(response),
    onError: (cause) => setError(cause instanceof Error ? cause.message : "Your response could not be submitted."),
  });

  async function uploadFile(questionId: string, event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const data = new FormData();
    data.append("file", file);
    setUploading(questionId);
    setError("");
    try {
      const result = await apiRequest<{ fileId: string }>(`/public-forms/${encodeURIComponent(token)}/questions/${encodeURIComponent(questionId)}/uploads`, { method: "POST", body: data });
      setAnswers((current) => ({ ...current, [questionId]: result.fileId }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The file could not be uploaded.");
    } finally {
      setUploading(null);
      event.target.value = "";
    }
  }

  function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const missingChoice = questions.find((question) =>
      question.required
      && question.type === "CHECKBOXES"
      && (!Array.isArray(answers[question.id]) || !(answers[question.id] as unknown[]).length),
    );
    if (missingChoice) {
      setError(`Select at least one option for “${missingChoice.prompt}”.`);
      return;
    }
    submit.mutate();
  }

  const questions = useMemo(() => formQuery.data?.schema.questions ?? [], [formQuery.data]);
  return (
    <PageShell eyebrow="PUBLIC FORM" title={formQuery.data?.title ?? "Workspace form"} description={formQuery.data?.description ?? undefined}>
      <main className="mx-auto max-w-2xl pb-10">
        {formQuery.isPending ? <p className="rounded-2xl bg-white p-6 text-sm text-slate-500">Loading form…</p>
          : formQuery.isError ? <p role="alert" className="rounded-2xl bg-white p-6 text-sm text-red-700">This form is unavailable or its link has been disabled.</p>
            : submittedResponse ? <section className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm sm:p-7">
              <div className="flex items-start gap-3 border-b border-slate-100 pb-5">
                <CheckCircle2 className="mt-0.5 shrink-0 text-emerald-700" size={24} />
                <div><h2 className="text-lg font-bold text-slate-900">Response submitted</h2><p className="mt-1 text-sm leading-6 text-slate-600">Thank you, {name}. Your response has been sent securely to the workspace.</p><p className="mt-2 text-xs text-slate-500">Submitted {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(submittedResponse.submittedAt))}</p></div>
              </div>
              <div className="mt-5">
                <h3 className="text-sm font-semibold text-slate-900">Your answers</h3>
                <dl className="mt-3 grid gap-3">
                  <div className="rounded-lg bg-slate-50 px-3 py-2.5"><dt className="text-xs font-semibold text-slate-500">Name and email</dt><dd className="mt-1 break-words text-sm text-slate-800">{name} · {email}</dd></div>
                  {questions.map((question) => <div key={question.id} className="rounded-lg bg-slate-50 px-3 py-2.5"><dt className="text-xs font-semibold leading-5 text-slate-500">{question.prompt}</dt><dd className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800">{question.type === "FILE_UPLOAD" && answers[question.id] ? "File attached" : formatAnswer(answers[question.id])}</dd></div>)}
                </dl>
              </div>
            </section>
              : <form onSubmit={submitForm} className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
                <div><h2 className="text-lg font-semibold text-slate-900">Your information</h2><div className="mt-4 grid gap-4 sm:grid-cols-2"><label className="text-sm font-medium text-slate-700">Name<input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} className="mt-1.5 min-h-11 w-full rounded-xl border border-slate-200 px-3" /></label><label className="text-sm font-medium text-slate-700">Email<input required type="email" maxLength={320} value={email} onChange={(event) => setEmail(event.target.value)} className="mt-1.5 min-h-11 w-full rounded-xl border border-slate-200 px-3" /></label></div></div>
                {questions.map((question) => <fieldset key={question.id} className="space-y-2"><legend className="text-sm font-semibold text-slate-800">{question.prompt}{question.required && <span className="ml-1 text-red-600" aria-label="required">*</span>}</legend>
                  {question.type === "PARAGRAPH" ? <textarea required={question.required} maxLength={10000} value={String(answers[question.id] ?? "")} onChange={(event) => setAnswers({ ...answers, [question.id]: event.target.value })} rows={4} className="w-full rounded-xl border border-slate-200 p-3" />
                    : question.type === "MULTIPLE_CHOICE" ? <div className="space-y-2">{(question.choices ?? []).map((choice) => <label key={choice} className="flex items-center gap-2 text-sm text-slate-700"><input required={question.required && !answers[question.id]} type="radio" name={question.id} value={choice} checked={answers[question.id] === choice} onChange={() => setAnswers({ ...answers, [question.id]: choice })} />{choice}</label>)}</div>
                      : question.type === "CHECKBOXES" ? <div className="space-y-2">{(question.choices ?? []).map((choice) => { const selected = Array.isArray(answers[question.id]) ? answers[question.id] as string[] : []; return <label key={choice} className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={selected.includes(choice)} onChange={(event) => setAnswers({ ...answers, [question.id]: event.target.checked ? [...selected, choice] : selected.filter((item) => item !== choice) })} />{choice}</label>; })}</div>
                        : question.type === "FILE_UPLOAD" ? <div><input required={question.required && !answers[question.id]} type="file" accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg" onChange={(event) => void uploadFile(question.id, event)} className="block w-full text-sm text-slate-600 file:mr-3 file:min-h-9 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:text-xs file:font-semibold" /><p className="mt-1 text-xs text-slate-500">{uploading === question.id ? "Uploading…" : answers[question.id] ? "File uploaded." : "PDF, PNG or JPEG up to 5 MiB."}</p></div>
                          : <input required={question.required} type={question.type === "EMAIL" ? "email" : question.type === "NUMBER" ? "number" : "text"} maxLength={question.type === "EMAIL" ? 320 : 2000} value={String(answers[question.id] ?? "")} onChange={(event) => setAnswers({ ...answers, [question.id]: question.type === "NUMBER" && event.target.value ? Number(event.target.value) : event.target.value })} className="min-h-11 w-full rounded-xl border border-slate-200 px-3" />}
                </fieldset>)}
                {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
                <button disabled={submit.isPending || uploading !== null} className="min-h-11 w-full rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white disabled:opacity-50">{submit.isPending ? "Submitting…" : "Submit response"}</button>
              </form>}
      </main>
    </PageShell>
  );
}

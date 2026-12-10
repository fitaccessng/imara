export type ActionFeedbackKind = "success" | "error" | "info" | "progress";

export interface ActionFeedbackMessage {
  id: string;
  message: string;
  kind: ActionFeedbackKind;
  duration: number;
}

const ACTION_FEEDBACK_EVENT = "imara:action-feedback";
const DISMISS_ACTION_FEEDBACK_EVENT = "imara:dismiss-action-feedback";

function dispatch(name: string, detail: unknown) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

export function notifyAction(
  message: string,
  kind: ActionFeedbackKind = "success",
  options: { id?: string; duration?: number } = {},
) {
  const id = options.id ?? crypto.randomUUID();
  const duration = options.duration ?? (kind === "error" ? 7_000 : kind === "progress" ? 0 : 4_500);
  dispatch(ACTION_FEEDBACK_EVENT, { id, message, kind, duration } satisfies ActionFeedbackMessage);
  return id;
}

export function dismissActionFeedback(id: string) {
  dispatch(DISMISS_ACTION_FEEDBACK_EVENT, { id });
}

export const actionFeedbackEvents = {
  message: ACTION_FEEDBACK_EVENT,
  dismiss: DISMISS_ACTION_FEEDBACK_EVENT,
};

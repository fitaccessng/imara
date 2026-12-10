import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Info, LoaderCircle, X } from "lucide-react";
import {
  actionFeedbackEvents,
  type ActionFeedbackKind,
  type ActionFeedbackMessage,
} from "../lib/action-feedback";

const MAX_VISIBLE_FEEDBACK = 4;

function isFeedbackMessage(value: unknown): value is ActionFeedbackMessage {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ActionFeedbackMessage>;
  return typeof candidate.id === "string"
    && typeof candidate.message === "string"
    && ["success", "error", "info", "progress"].includes(candidate.kind as string)
    && typeof candidate.duration === "number";
}

export function ActionFeedbackHost() {
  const [messages, setMessages] = useState<ActionFeedbackMessage[]>([]);
  const timers = useRef(new Map<string, number>());

  useEffect(() => {
    const clearTimer = (id: string) => {
      const timer = timers.current.get(id);
      if (timer !== undefined) window.clearTimeout(timer);
      timers.current.delete(id);
    };

    const onMessage = (event: Event) => {
      if (!(event instanceof CustomEvent) || !isFeedbackMessage(event.detail)) return;
      const next = event.detail;
      clearTimer(next.id);
      setMessages((current) => [
        ...current.filter((item) => item.id !== next.id),
        next,
      ].slice(-MAX_VISIBLE_FEEDBACK));
      if (next.duration > 0) {
        timers.current.set(next.id, window.setTimeout(() => {
          setMessages((current) => current.filter((item) => item.id !== next.id));
          timers.current.delete(next.id);
        }, next.duration));
      }
    };

    const onDismiss = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "object" || event.detail === null) return;
      const { id } = event.detail as { id?: unknown };
      if (typeof id !== "string") return;
      clearTimer(id);
      setMessages((current) => current.filter((item) => item.id !== id));
    };

    window.addEventListener(actionFeedbackEvents.message, onMessage);
    window.addEventListener(actionFeedbackEvents.dismiss, onDismiss);
    return () => {
      window.removeEventListener(actionFeedbackEvents.message, onMessage);
      window.removeEventListener(actionFeedbackEvents.dismiss, onDismiss);
      timers.current.forEach((timer) => window.clearTimeout(timer));
      timers.current.clear();
    };
  }, []);

  return (
    <div className="action-feedback-region" aria-label="App notifications">
      {messages.map((item) => (
        <FeedbackToast key={item.id} item={item} />
      ))}
    </div>
  );
}

function FeedbackToast({ item }: { item: ActionFeedbackMessage }) {
  const Icon = iconFor(item.kind);
  return (
    <div
      className={`action-feedback-toast action-feedback-${item.kind}`}
      role={item.kind === "error" ? "alert" : "status"}
      aria-live={item.kind === "error" ? "assertive" : "polite"}
      aria-atomic="true"
    >
      <span className="action-feedback-icon"><Icon size={16} aria-hidden="true" /></span>
      <span className="action-feedback-message">{item.message}</span>
      {item.kind === "progress" && <span className="action-feedback-spinner" aria-hidden="true"><LoaderCircle size={14} /></span>}
      <button
        className="action-feedback-dismiss"
        type="button"
        aria-label="Dismiss notification"
        onClick={() => window.dispatchEvent(new CustomEvent(actionFeedbackEvents.dismiss, { detail: { id: item.id } }))}
      >
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  );
}

function iconFor(kind: ActionFeedbackKind) {
  if (kind === "success") return Check;
  if (kind === "error") return AlertCircle;
  return Info;
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Check, CircleAlert } from "lucide-react";
import { apiRequest } from "../../lib/api";
import { PageShell } from "../PageShell";

interface PlatformAnnouncement {
  id: string;
  title: string;
  body: string;
  audience: "ALL" | "FREE" | "PRO" | "BUSINESS";
  readAt: string | null;
  createdAt: string;
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

export function NotificationsPage() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["platform-announcements"],
    queryFn: () => apiRequest<PlatformAnnouncement[]>("/announcements"),
  });
  const announcementsKey = ["platform-announcements"] as const;
  const markRead = useMutation({
    mutationFn: (id: string) => apiRequest(`/announcements/${encodeURIComponent(id)}/read`, { method: "POST" }),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: announcementsKey });
      const previous = queryClient.getQueryData<PlatformAnnouncement[]>(announcementsKey);
      const readAt = new Date().toISOString();
      if (previous) {
        queryClient.setQueryData<PlatformAnnouncement[]>(
          announcementsKey,
          previous.map((announcement) => announcement.id === id ? { ...announcement, readAt } : announcement),
        );
      }
      return { previous, readAt };
    },
    onError: (_error, id, context) => {
      const current = queryClient.getQueryData<PlatformAnnouncement[]>(announcementsKey);
      const previous = context?.previous?.find((announcement) => announcement.id === id);
      if (current && previous && context && current.some((announcement) => announcement.id === id && announcement.readAt === context.readAt)) {
        queryClient.setQueryData<PlatformAnnouncement[]>(
          announcementsKey,
          current.map((announcement) => announcement.id === id ? { ...announcement, readAt: previous.readAt } : announcement),
        );
      }
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: announcementsKey });
    },
  });
  const announcements = query.data ?? [];
  const unreadCount = announcements.filter((announcement) => !announcement.readAt).length;

  return (
    <PageShell
      eyebrow="Notifications"
      title="Platform announcements"
      description="Product updates and service notices shared by the IMARA team."
    >
      <div className="announcement-center">
        <section className="announcement-center-hero">
          <div className="announcement-center-copy">
            <span className="announcement-center-kicker"><Bell size={13} /> THE IMARA DISPATCH</span>
            <h2>What’s new in your workspace.</h2>
            <p>Product news and service notes, collected in one calm place.</p>
          </div>
          <div className="announcement-center-count" aria-label={`${unreadCount} unread announcements`}>
            <strong>{unreadCount}</strong><span>{unreadCount === 1 ? "unread update" : "unread updates"}</span>
          </div>
        </section>
        <div className="announcement-center-heading">
          <div><h2>Latest updates</h2><p>Newest messages from the IMARA team.</p></div>
          <span>{announcements.length} total</span>
        </div>
        {query.isPending ? <div className="full-state"><span className="loader" />Loading announcements…</div>
          : query.isError ? <section className="state-card" role="alert">
            <CircleAlert size={20} /><h2>Announcements could not load</h2>
            <p>{query.error instanceof Error ? query.error.message : "The request could not be completed."}</p>
            <button className="button button-dark" type="button" onClick={() => void query.refetch()}>Try again</button>
          </section>
            : <section className="announcement-list" aria-label="Platform announcements">
              {announcements.map((announcement) => <article className={`announcement-card${announcement.readAt ? "" : " is-unread"}`} key={announcement.id}>
                <div className="announcement-card-icon"><Bell size={17} /></div>
                <div className="announcement-card-content">
                  <div className="announcement-card-meta"><span>{announcement.audience === "ALL" ? "Platform update" : `${announcement.audience} plan update`}</span><time dateTime={announcement.createdAt}>{formatDate(announcement.createdAt)}</time></div>
                  <h2>{announcement.title}</h2><p>{announcement.body}</p>
                </div>
                {!announcement.readAt
                  ? <button className="announcement-read-button" type="button" disabled={markRead.isPending} onClick={() => markRead.mutate(announcement.id)}><Check size={14} /> Mark read</button>
                  : <span className="announcement-read-label"><Check size={13} /> Read</span>}
              </article>)}
              {!announcements.length && <div className="announcement-empty"><Bell size={22} /><strong>You’re all caught up</strong><span>IMARA announcements will appear here.</span></div>}
              {markRead.isError && <p className="form-alert" role="alert">{markRead.error instanceof Error ? markRead.error.message : "Could not mark this announcement as read."}</p>}
            </section>}
      </div>
    </PageShell>
  );
}

export default NotificationsPage;

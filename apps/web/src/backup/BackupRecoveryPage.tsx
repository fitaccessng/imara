import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  CalendarDays,
  Check,
  Clock3,
  Download,
  File,
  FileClock,
  FileImage,
  FileText,
  Folder,
  HardDrive,
  History,
  LoaderCircle,
  LockKeyhole,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
  X,
} from "lucide-react";
import { apiBlob, apiRequest, downloadFile, type StoredFile } from "../lib/api";
import { DocxPagePreview } from "../document-tools/DocxPagePreview";
import "./backup-recovery.css";

type BackupMode = "manual" | "automatic";
type BackupFrequency = "daily" | "weekly" | "monthly";
type BackupStatus = "queued" | "running" | "completed" | "failed";
type BackupSection = "overview" | "history" | "versions" | "settings";

interface BackupSettings {
  mode: BackupMode;
  frequency: BackupFrequency;
  retentionDays: number;
  includeFileIds: string[];
  includeFileTypes: string[];
  includeFolderIds: string[];
  notificationsEnabled: boolean;
  nextBackupAt: string | null;
}

interface BackupSession {
  id: string;
  status: BackupStatus;
  createdAt: string;
  completedAt: string | null;
  fileCount: number;
  sizeBytes: string;
  error: string | null;
}

interface BackupDashboard {
  summary: {
    protectedFiles: number;
    storageUsedBytes: string;
    lastBackupAt: string | null;
    nextBackupAt: string | null;
    status: "never" | "running" | "failed" | "ready";
  };
  settings: BackupSettings;
  recentBackups: BackupSession[];
  encryptionStatus?: "encrypted" | "unencrypted" | "unknown";
}

interface BackupList {
  items: BackupSession[];
  limit: number;
}

interface BackupItem {
  id: string;
  sourceFileId: string;
  name: string;
  mimeType: string;
  sizeBytes: string;
  contentHash: string | null;
  createdAt: string;
}

interface BackupDetail extends BackupSession {
  files: BackupItem[];
}

interface BackupRestoreResponse {
  status: "completed" | "partial" | "failed" | "completed_with_warnings";
  files: StoredFile[];
  restoredFiles: Array<{ backupItemId: string; file: StoredFile }>;
  failedFileIds: string[];
  failures: Array<{ backupItemId: string; code: "INTEGRITY_CHECK_FAILED" | "RESTORE_FAILED" }>;
  cleanupWarnings: Array<{ backupItemId: string; code: "TEMP_CLEANUP_FAILED" }>;
}

interface BackupSelection {
  files: StoredFile[];
  folders: BackupFolder[];
  pagination: {
    limit: number;
    hasMoreFiles: boolean;
    nextFileCursor: string | null;
    hasMoreFolders: boolean;
    nextFolderCursor: string | null;
  };
}

interface BackupFolder {
  id: string;
  name: string;
  parentFolderId: string | null;
  createdAt: string;
}

interface FileVersion {
  id: string;
  mimeType: string;
  sizeBytes: string;
  createdAt: string;
}

type RestoreConfirmation =
  | {
      kind: "backup";
      backupId: string;
      fileIds: string[];
      destinationFolderId: string;
    }
  | {
      kind: "version";
      fileId: string;
      versionId: string;
      fileName: string;
    };

interface PreviewContent {
  name: string;
  mimeType: string;
  blob: Blob;
  url: string;
}

const FILE_TYPE_GROUPS = [
  { label: "PDF", values: [".pdf"] },
  { label: "Office", values: [".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx"] },
  { label: "Images", values: ["image/*"] },
  { label: "Video", values: ["video/*"] },
  { label: "Audio", values: ["audio/*"] },
  { label: "Text", values: ["text/*"] },
];
const RESTORE_BATCH_LIMIT = 25;

const FREQUENCIES: Array<{ value: BackupFrequency; label: string; detail: string }> = [
  { value: "daily", label: "Daily", detail: "Every day" },
  { value: "weekly", label: "Weekly", detail: "Every 7 days" },
  { value: "monthly", label: "Monthly", detail: "Each month" },
];

function formatBytes(raw: string | number) {
  const bytes = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)) - 1, units.length - 1);
  const amount = bytes / 1024 ** (index + 1);
  return `${amount >= 10 ? Math.round(amount) : amount.toFixed(1)} ${units[index]}`;
}

function formatDate(value: string | null | undefined, empty = "Not yet") {
  if (!value) return empty;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function formatStatus(status: BackupStatus) {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function getStatusCopy(status: BackupDashboard["summary"]["status"]) {
  if (status === "running") return { title: "Your backup is in progress", detail: "Files are being copied into a separate recovery archive.", label: "In progress" };
  if (status === "failed") return { title: "The last backup needs attention", detail: "Your existing recovery points are still available. Run another backup or review the latest session.", label: "Needs attention" };
  if (status === "never") return { title: "Your files are ready to protect", detail: "Create your first recovery point. Backups are stored separately from your working files.", label: "Not backed up" };
  return { title: "Your selected files are protected", detail: "A completed backup is available to recover independently of your current files.", label: "Protection active" };
}

function getFileIcon(mimeType: string) {
  if (mimeType.startsWith("image/")) return FileImage;
  if (mimeType.startsWith("text/")) return FileText;
  return File;
}

function isPreviewSupported(mimeType: string) {
  return mimeType === "application/pdf"
    || mimeType.startsWith("image/")
    || mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
}

function folderLabel(folder: BackupFolder) {
  return folder.name;
}

export function BackupRecoveryPage() {
  const queryClient = useQueryClient();
  const [section, setSection] = useState<BackupSection>("overview");
  const [settingsDraft, setSettingsDraft] = useState<BackupSettings | null>(null);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState("");
  const [pageNotice, setPageNotice] = useState("");
  const [pageError, setPageError] = useState("");
  const [selectedBackupId, setSelectedBackupId] = useState("");
  const [selectedBackupFiles, setSelectedBackupFiles] = useState<string[]>([]);
  const [destinationFolderId, setDestinationFolderId] = useState("");
  const [restoreConfirmation, setRestoreConfirmation] = useState<RestoreConfirmation | null>(null);
  const [selectedFileId, setSelectedFileId] = useState("");
  const [selectionSearch, setSelectionSearch] = useState("");
  const [previewContent, setPreviewContent] = useState<PreviewContent | null>(null);
  const [selectionLoadingMore, setSelectionLoadingMore] = useState(false);
  const [selectionLoadError, setSelectionLoadError] = useState("");

  const dashboardQuery = useQuery({
    queryKey: ["personal-backup-dashboard"],
    queryFn: () => apiRequest<BackupDashboard>("/files/backups/dashboard"),
    staleTime: 60_000,
    refetchInterval: (query) => query.state.data?.summary.status === "running" ? 3_000 : false,
  });
  const historyQuery = useQuery({
    queryKey: ["personal-backups"],
    queryFn: () => apiRequest<BackupList>("/files/backups"),
    enabled: section === "history" || section === "overview",
    refetchInterval: (query) => query.state.data?.items.some((item) => item.status === "running" || item.status === "queued") ? 3_000 : false,
  });
  const selectionQuery = useQuery({
    queryKey: ["personal-backup-selection"],
    queryFn: () => apiRequest<BackupSelection>("/files/backups/selection?limit=100"),
    enabled: section === "settings" || section === "versions" || Boolean(selectedBackupId),
  });
  const detailQuery = useQuery({
    queryKey: ["personal-backup-detail", selectedBackupId],
    queryFn: () => apiRequest<BackupDetail>(`/files/backups/${encodeURIComponent(selectedBackupId)}`),
    enabled: Boolean(selectedBackupId),
  });
  const versionsQuery = useQuery({
    queryKey: ["personal-file-versions", selectedFileId],
    queryFn: () => apiRequest<FileVersion[]>(`/files/${encodeURIComponent(selectedFileId)}/versions`),
    enabled: Boolean(selectedFileId) && section === "versions",
  });

  useEffect(() => {
    if (dashboardQuery.data?.settings && !settingsDirty) {
      setSettingsDraft(dashboardQuery.data.settings);
    }
  }, [dashboardQuery.data?.settings, settingsDirty]);

  useEffect(() => {
    if (!selectedFileId && selectionQuery.data?.files.length) {
      setSelectedFileId(selectionQuery.data.files[0]?.id ?? "");
    }
  }, [selectionQuery.data, selectedFileId]);

  useEffect(() => {
    return () => {
      if (previewContent?.url) URL.revokeObjectURL(previewContent.url);
    };
  }, [previewContent]);

  const backupMutation = useMutation({
    mutationFn: () => apiRequest<BackupSession>("/files/backups", {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
    }),
    onSuccess: async (backup) => {
      setPageError("");
      setPageNotice(backup.status === "failed"
        ? "The backup did not complete. Review the session details and try again."
        : backup.status === "completed"
          ? "Backup completed. Your recovery point is ready."
          : "Backup started. This page will refresh as the archive is prepared.");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["personal-backup-dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["personal-backups"] }),
      ]);
    },
    onError: (error) => {
      setPageNotice("");
      setPageError(error instanceof Error ? error.message : "The backup could not be started.");
    },
  });

  const saveSettingsMutation = useMutation({
    mutationFn: (settings: BackupSettings) => apiRequest<BackupSettings>("/files/backups/settings", {
      method: "PATCH",
      body: JSON.stringify({
        mode: settings.mode,
        frequency: settings.frequency,
        retentionDays: settings.retentionDays,
        includeFileIds: settings.includeFileIds,
        includeFileTypes: settings.includeFileTypes,
        includeFolderIds: settings.includeFolderIds,
        notificationsEnabled: settings.notificationsEnabled,
      }),
    }),
    onSuccess: async (settings) => {
      setSettingsDraft(settings);
      setSettingsDirty(false);
      setSettingsNotice("Your backup settings are saved.");
      setPageError("");
      await queryClient.invalidateQueries({ queryKey: ["personal-backup-dashboard"] });
    },
    onError: (error) => {
      setSettingsNotice("");
      setPageError(error instanceof Error ? error.message : "Your backup settings could not be saved.");
    },
  });

  const restoreMutation = useMutation({
    mutationFn: async (request: RestoreConfirmation) => {
      if (request.kind === "version") {
        await apiRequest<{ id: string; name: string; mimeType: string; sizeBytes: string }>(
          `/files/${encodeURIComponent(request.fileId)}/versions/${encodeURIComponent(request.versionId)}/restore`,
          { method: "POST" },
        );
        return { kind: "version" as const, failedFileIds: [] as string[] };
      }
      const response = await apiRequest<BackupRestoreResponse>(
        `/files/backups/${encodeURIComponent(request.backupId)}/restore`,
        {
          method: "POST",
          body: JSON.stringify({
            fileIds: request.fileIds,
            ...(request.destinationFolderId ? { destinationFolderId: request.destinationFolderId } : {}),
          }),
        },
      );
      return {
        kind: "backup" as const,
        restoredCount: response.restoredFiles.length,
        failedFileIds: response.failedFileIds,
        failures: response.failures,
        cleanupWarnings: response.cleanupWarnings,
        status: response.status,
      };
    },
    onSuccess: async (result) => {
      setRestoreConfirmation(null);
      if (result.kind === "backup") {
        setSelectedBackupId("");
        setSelectedBackupFiles([]);
      }
      setPageError("");
      if (result.kind === "version") {
        setPageNotice("The selected file version has been restored.");
      } else {
        const failures = result.failures.map(({ backupItemId, code }) => {
          const name = selectedBackup?.files.find((file) => file.id === backupItemId)?.name ?? backupItemId;
          const reason = code === "INTEGRITY_CHECK_FAILED" ? "failed its integrity check" : "could not be restored";
          return `${name} ${reason}`;
        });
        const restoredCopy = `${result.restoredCount} file${result.restoredCount === 1 ? "" : "s"} restored. Existing files were not overwritten.`;
        const failureCopy = failures.length ? ` ${failures.length} could not be restored: ${failures.join("; ")}.` : "";
        const cleanupCopy = result.cleanupWarnings.length
          ? " Some temporary recovery data could not be cleaned up; please contact support if this persists."
          : "";
        setPageNotice(`${restoredCopy}${failureCopy}${cleanupCopy}`);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["personal-backup-dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["personal-backups"] }),
        queryClient.invalidateQueries({ queryKey: ["personal-backup-detail"] }),
        queryClient.invalidateQueries({ queryKey: ["storage-files"] }),
        queryClient.invalidateQueries({ queryKey: ["personal-file-versions"] }),
      ]);
    },
    onError: (error) => {
      setPageNotice("");
      setPageError(error instanceof Error ? error.message : "Recovery could not be completed.");
    },
  });

  const previewMutation = useMutation({
    mutationFn: async (request: { path: string; name: string; mimeType: string }) => {
      const blob = await apiBlob(request.path);
      return {
        name: request.name,
        mimeType: request.mimeType,
        blob,
        url: URL.createObjectURL(blob),
      };
    },
    onSuccess: (preview) => setPreviewContent(preview),
    onError: (error) => {
      setPageNotice("");
      setPageError(error instanceof Error ? error.message : "This file could not be previewed.");
    },
  });

  const selectedFolderIds = settingsDraft?.includeFolderIds ?? [];
  const selectedFileIds = settingsDraft?.includeFileIds ?? [];
  const selectedFileTypes = settingsDraft?.includeFileTypes ?? [];
  const matchingFiles = useMemo(() => {
    const files = selectionQuery.data?.files ?? [];
    const term = selectionSearch.trim().toLowerCase();
    return term ? files.filter((file) => file.name.toLowerCase().includes(term)) : files;
  }, [selectionQuery.data?.files, selectionSearch]);
  const sortedFolders = useMemo(
    () => [...(selectionQuery.data?.folders ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [selectionQuery.data?.folders],
  );
  const selectedBackup = detailQuery.data;
  const dashboard = dashboardQuery.data;
  const statusCopy = dashboard ? getStatusCopy(dashboard.summary.status) : null;
  const selectedFileName = selectionQuery.data?.files.find((file) => file.id === selectedFileId)?.name ?? "File version";

  function updateSettings(update: Partial<BackupSettings>) {
    setSettingsDraft((current) => current ? { ...current, ...update } : current);
    setSettingsDirty(true);
    setSettingsNotice("");
    setPageError("");
  }

  function toggleListValue(key: "includeFileIds" | "includeFolderIds" | "includeFileTypes", value: string) {
    const current = settingsDraft?.[key] ?? [];
    if (!current.includes(value) && key !== "includeFileTypes" && current.length >= 100) return;
    const next = current.includes(value) ? current.filter((entry) => entry !== value) : [...current, value];
    updateSettings({ [key]: next });
  }

  async function loadMoreSelection() {
    const current = selectionQuery.data;
    if (!current || selectionLoadingMore) return;
    const { pagination } = current;
    if (!pagination.hasMoreFiles && !pagination.hasMoreFolders) return;
    if ((pagination.hasMoreFiles && !pagination.nextFileCursor) || (pagination.hasMoreFolders && !pagination.nextFolderCursor)) {
      setSelectionLoadError("The file and folder list could not continue because a pagination cursor was missing.");
      return;
    }

    const params = new URLSearchParams({ limit: "100" });
    if (pagination.nextFileCursor) params.set("fileCursor", pagination.nextFileCursor);
    if (pagination.nextFolderCursor) params.set("folderCursor", pagination.nextFolderCursor);
    setSelectionLoadingMore(true);
    setSelectionLoadError("");
    try {
      const nextPage = await apiRequest<BackupSelection>(`/files/backups/selection?${params.toString()}`);
      queryClient.setQueryData<BackupSelection>(["personal-backup-selection"], (previous) => previous
        ? {
            files: [...previous.files, ...nextPage.files],
            folders: [...previous.folders, ...nextPage.folders],
            pagination: nextPage.pagination,
          }
        : nextPage);
    } catch (error) {
      setSelectionLoadError(error instanceof Error ? error.message : "More files and folders could not be loaded.");
    } finally {
      setSelectionLoadingMore(false);
    }
  }

  function toggleBackupItem(id: string) {
    if (selectedBackupFiles.includes(id)) {
      setSelectedBackupFiles((current) => current.filter((item) => item !== id));
      setPageError("");
      return;
    }
    if (selectedBackupFiles.length >= RESTORE_BATCH_LIMIT) {
      setPageError(`Restore up to ${RESTORE_BATCH_LIMIT} files at a time.`);
      return;
    }
    setSelectedBackupFiles((current) => current.includes(id) ? current : [...current, id]);
    setPageError("");
  }

  async function handleDownload(path: string, name: string) {
    setPageError("");
    try {
      await downloadFile(path, name);
    } catch (error) {
      setPageNotice("");
      setPageError(error instanceof Error ? error.message : "The file could not be downloaded.");
    }
  }

  function handleSettingsSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (settingsDraft) saveSettingsMutation.mutate(settingsDraft);
  }

  function openBackupDetails(id: string) {
    setSelectedBackupId(id);
    setSelectedBackupFiles([]);
    setDestinationFolderId("");
    setPageError("");
  }

  function closeBackupDetails() {
    setSelectedBackupId("");
    setSelectedBackupFiles([]);
    queryClient.removeQueries({ queryKey: ["personal-backup-detail", selectedBackupId] });
  }

  function askRestoreFromBackup() {
    if (!selectedBackup || !selectedBackupFiles.length) return;
    if (selectedBackupFiles.length > RESTORE_BATCH_LIMIT) {
      setPageError(`Restore up to ${RESTORE_BATCH_LIMIT} files at a time.`);
      return;
    }
    setRestoreConfirmation({
      kind: "backup",
      backupId: selectedBackup.id,
      fileIds: selectedBackupFiles,
      destinationFolderId,
    });
  }

  function toggleAllBackupFiles() {
    if (!selectedBackup) return;
    if (selectedBackupFiles.length === selectedBackup.files.length) {
      setSelectedBackupFiles([]);
      setPageError("");
      return;
    }
    if (selectedBackup.files.length > RESTORE_BATCH_LIMIT) {
      setPageError(`Restore up to ${RESTORE_BATCH_LIMIT} files at a time. Select individual files to stay within the limit.`);
      return;
    }
    setSelectedBackupFiles(selectedBackup.files.map((file) => file.id));
    setPageError("");
  }

  function submitRestoreConfirmation() {
    if (!restoreConfirmation) return;
    void restoreMutation.mutateAsync(restoreConfirmation).catch(() => undefined);
  }

  async function openPreview(path: string, name: string, mimeType: string) {
    setPageError("");
    previewMutation.mutate({ path, name, mimeType });
  }

  const tabs: Array<{ id: BackupSection; label: string; icon: typeof Archive }> = [
    { id: "overview", label: "Overview", icon: ShieldCheck },
    { id: "history", label: "Backup history", icon: History },
    { id: "versions", label: "File versions", icon: FileClock },
    { id: "settings", label: "Settings", icon: CalendarDays },
  ];

  return (
    <div className="backup-page">
      <header className="backup-heading">
        <div className="backup-heading-copy">
          <span className="backup-kicker">Your recovery space</span>
          <h1>Backup &amp; Recovery</h1>
          <p>Keep an independent copy of the files you rely on, and restore them when you need them.</p>
        </div>
        <div className="backup-heading-actions">
          <button
            type="button"
            className="backup-primary-button"
            onClick={() => backupMutation.mutate()}
            disabled={backupMutation.isPending || dashboard?.summary.status === "running"}
          >
            {backupMutation.isPending || dashboard?.summary.status === "running"
              ? <LoaderCircle aria-hidden="true" className="backup-spin" />
              : <Archive aria-hidden="true" />}
            {backupMutation.isPending || dashboard?.summary.status === "running" ? "Backing up…" : "Back Up Now"}
          </button>
        </div>
      </header>

      {pageError && <p className="backup-inline-alert" role="alert">{pageError}</p>}
      {pageNotice && <p className="backup-inline-notice" role="status">{pageNotice}</p>}

      {dashboardQuery.isLoading ? (
        <div className="backup-panel backup-loading-state" role="status"><LoaderCircle className="backup-spin" size={18} /> Loading backup status…</div>
      ) : dashboardQuery.isError ? (
        <div className="backup-panel backup-error-state" role="alert">
          <strong>Backup information couldn’t load.</strong>
          <p>{dashboardQuery.error instanceof Error ? dashboardQuery.error.message : "Please try again."}</p>
          <button className="backup-secondary-button" type="button" onClick={() => void dashboardQuery.refetch()}><RefreshCw size={14} /> Try again</button>
        </div>
      ) : dashboard && statusCopy ? (
        <>
          <section className="backup-status-banner" data-status={dashboard.summary.status} aria-label="Backup protection status">
            <span className="backup-status-icon">
              {dashboard.summary.status === "failed" ? <TriangleAlert /> : dashboard.summary.status === "running" ? <LoaderCircle className="backup-spin" /> : <ShieldCheck />}
            </span>
            <div className="backup-status-copy">
              <strong>{statusCopy.title}</strong>
              <p>{statusCopy.detail}</p>
            </div>
            <span className="backup-status-meta"><span className="backup-status-dot" />{statusCopy.label}</span>
          </section>

          <section className="backup-metrics" aria-label="Backup summary">
            <article className="backup-metric">
              <span className="backup-metric-label"><FileText /> Protected files</span>
              <strong>{dashboard.summary.protectedFiles.toLocaleString()}</strong>
              <small>in the latest completed backup</small>
            </article>
            <article className="backup-metric">
              <span className="backup-metric-label"><HardDrive /> Recovery storage</span>
              <strong>{formatBytes(dashboard.summary.storageUsedBytes)}</strong>
              <small>independent backup data</small>
            </article>
            <article className="backup-metric">
              <span className="backup-metric-label"><Clock3 /> Last backup</span>
              <strong className="backup-metric-date">{dashboard.summary.lastBackupAt ? formatDate(dashboard.summary.lastBackupAt) : "Not yet"}</strong>
              <small>{dashboard.summary.nextBackupAt ? `Next: ${formatDate(dashboard.summary.nextBackupAt)}` : "No automatic backup scheduled"}</small>
            </article>
          </section>
        </>
      ) : null}

      <nav className="backup-tabs" aria-label="Backup and recovery sections" role="tablist">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            className="backup-tab"
            type="button"
            role="tab"
            aria-selected={section === id}
            onClick={() => {
              setSection(id);
              setPageError("");
              setPageNotice("");
            }}
          >
            <Icon aria-hidden="true" />{label}
          </button>
        ))}
      </nav>

      <div role="tabpanel" aria-label={`${section} section`}>
        {section === "overview" && dashboard && (
          <section className="backup-content-grid">
            <p className="backup-coverage-note"><TriangleAlert size={15} /> Encrypted files are excluded from server-managed backups. The backup storage provider does not expose a verifiable at-rest encryption status.</p>
            <div className="backup-panel">
              <div className="backup-panel-heading">
                <div><h2>Recent backup activity</h2><p>Your latest recovery points, stored separately from live files.</p></div>
                <button className="backup-secondary-button" type="button" onClick={() => setSection("history")}>All history <History size={14} /></button>
              </div>
              {historyQuery.isLoading ? <div className="backup-loading-state"><LoaderCircle className="backup-spin" size={16} /> Loading history…</div>
                : historyQuery.isError ? <div className="backup-error-state">Backup history couldn’t load. <button className="backup-text-button" type="button" onClick={() => void historyQuery.refetch()}>Try again</button></div>
                  : historyQuery.data?.items.length ? (
                    <div className="backup-history-list">
                      {historyQuery.data.items.slice(0, 5).map((backup) => (
                        <BackupHistoryRow key={backup.id} backup={backup} onOpen={() => openBackupDetails(backup.id)} />
                      ))}
                    </div>
                  ) : <div className="backup-empty-state"><strong>No backups yet</strong>Your first backup will appear here when it finishes.</div>}
            </div>
            <div className="backup-panel">
              <div className="backup-panel-heading">
                <div><h2>Backup schedule</h2><p>Choose when your next recovery point should be created.</p></div>
              </div>
              <div className="backup-panel-body">
                <div className="backup-setting-line">
                  <div><strong>Automatic backups</strong><small>{dashboard.settings.mode === "automatic" ? `Runs ${dashboard.settings.frequency}` : "Currently set to manual"}</small></div>
                  <span className="backup-status-pill" data-status={dashboard.settings.mode === "automatic" ? "completed" : "manual"}>
                    {dashboard.settings.mode === "automatic" ? "On" : "Off"}
                  </span>
                </div>
                <div className="backup-setting-line">
                  <div><strong>Next scheduled backup</strong><small>{formatDate(dashboard.settings.nextBackupAt, "Not scheduled")}</small></div>
                  <CalendarDays size={16} aria-hidden="true" />
                </div>
                <div className="backup-security-note">
                  <LockKeyhole size={15} aria-hidden="true" />
                  <span><strong>Separate recovery copies</strong><small>Backup files are stored independently from your working library.</small></span>
                </div>
                <button className="backup-settings-link" type="button" onClick={() => setSection("settings")}>Manage backup settings <span aria-hidden="true">→</span></button>
              </div>
            </div>
          </section>
        )}

        {section === "history" && (
          <section className="backup-panel">
            <div className="backup-panel-heading">
              <div><h2>Backup history</h2><p>Open a recovery point to preview, download or restore its files.</p></div>
              <button className="backup-icon-button" type="button" aria-label="Refresh backup history" onClick={() => void historyQuery.refetch()}><RefreshCw /></button>
            </div>
            {historyQuery.isLoading ? <div className="backup-loading-state"><LoaderCircle className="backup-spin" size={16} /> Loading history…</div>
              : historyQuery.isError ? <div className="backup-error-state" role="alert">Backup history couldn’t load. <button className="backup-text-button" type="button" onClick={() => void historyQuery.refetch()}>Try again</button></div>
                : historyQuery.data?.items.length ? (
                  <>
                    <div className="backup-history-table-head"><span>Recovery point</span><span>Files</span><span>Archive size</span><span>Status</span><span /></div>
                    <div className="backup-history-list">
                      {historyQuery.data.items.map((backup) => (
                        <BackupHistoryRow key={backup.id} backup={backup} onOpen={() => openBackupDetails(backup.id)} />
                      ))}
                    </div>
                  </>
                ) : <div className="backup-empty-state"><strong>Nothing to recover yet</strong>When you create a backup, it will be listed here with its file count and status.</div>}
          </section>
        )}

        {section === "versions" && (
          <section className="backup-panel">
            <div className="backup-panel-heading">
              <div><h2>File version history</h2><p>Preview, download or restore an earlier version of a file in your library.</p></div>
            </div>
            <div className="backup-panel-body">
              {selectionQuery.isLoading ? <div className="backup-loading-state"><LoaderCircle className="backup-spin" size={16} /> Loading files…</div>
                : selectionQuery.isError ? <div className="backup-error-state" role="alert">Files couldn’t load. <button className="backup-text-button" type="button" onClick={() => void selectionQuery.refetch()}>Try again</button></div>
                  : !(selectionQuery.data?.files.length) ? <div className="backup-empty-state"><strong>No files available</strong>Upload a file to start keeping recoverable versions.</div>
                    : (
                      <>
                        <label className="backup-field-label" htmlFor="backup-version-file">Choose a file</label>
                        <select id="backup-version-file" className="backup-field backup-version-select" value={selectedFileId} onChange={(event) => setSelectedFileId(event.target.value)}>
                          {selectionQuery.data.files.map((file) => <option key={file.id} value={file.id}>{file.name}</option>)}
                        </select>
                        {selectionQuery.data.pagination.hasMoreFiles && <button className="backup-secondary-button backup-load-more" type="button" disabled={selectionLoadingMore} onClick={() => void loadMoreSelection()}>
                          {selectionLoadingMore ? <LoaderCircle className="backup-spin" /> : <RefreshCw />} Load more files
                        </button>}
                        {selectionLoadError && <p className="backup-inline-alert" role="alert">{selectionLoadError}</p>}
                        {versionsQuery.isLoading ? <div className="backup-loading-state"><LoaderCircle className="backup-spin" size={16} /> Loading versions…</div>
                          : versionsQuery.isError ? <div className="backup-error-state" role="alert">Versions couldn’t load. <button className="backup-text-button" type="button" onClick={() => void versionsQuery.refetch()}>Try again</button></div>
                            : versionsQuery.data?.length ? (
                              <div className="backup-table-wrap backup-versions-table">
                                <table className="backup-table">
                                  <thead><tr><th>Previous version</th><th>Size</th><th>Saved</th><th>Actions</th></tr></thead>
                                  <tbody>
                                    {versionsQuery.data.map((version) => (
                                      <tr key={version.id}>
                                        <td><span className="backup-file-cell"><FileClock />{selectedFileName}</span></td>
                                        <td>{formatBytes(version.sizeBytes)}</td>
                                        <td>{formatDate(version.createdAt)}</td>
                                        <td>
                                          <div className="backup-table-actions">
                                            {isPreviewSupported(version.mimeType) && <button className="backup-icon-button" type="button" aria-label={`Preview version ${version.id}`} onClick={() => void openPreview(`/files/${encodeURIComponent(selectedFileId)}/versions/${encodeURIComponent(version.id)}/preview`, selectedFileName, version.mimeType)}><FileText /></button>}
                                            <button className="backup-icon-button" type="button" aria-label={`Download version ${version.id}`} onClick={() => {
                                              const downloadName = selectedFileName.replace(/(\.[^.]+)?$/, `.version-${version.id}$1`);
                                              void handleDownload(`/files/${encodeURIComponent(selectedFileId)}/versions/${encodeURIComponent(version.id)}/download`, downloadName);
                                            }}><Download /></button>
                                            <button className="backup-icon-button" type="button" aria-label={`Restore version ${version.id}`} onClick={() => setRestoreConfirmation({
                                              kind: "version",
                                              fileId: selectedFileId,
                                              versionId: version.id,
                                              fileName: selectionQuery.data?.files.find((file) => file.id === selectedFileId)?.name ?? "this file",
                                            })}><RotateCcw /></button>
                                          </div>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            ) : <div className="backup-empty-state"><strong>No previous versions</strong>Versions will appear after the file has been updated.</div>}
                      </>
                    )}
            </div>
          </section>
        )}

        {section === "settings" && (
          <form className="backup-panel backup-settings-panel" onSubmit={(event) => void handleSettingsSubmit(event)}>
            <div className="backup-panel-heading">
              <div><h2>Backup settings</h2><p>Choose a schedule, retention window and what should be protected.</p></div>
              <span className="backup-encryption-badge">
                <LockKeyhole size={14} />Encryption {dashboard?.encryptionStatus === "encrypted" ? "on" : dashboard?.encryptionStatus === "unencrypted" ? "off" : "status unavailable"}
              </span>
            </div>
            {!settingsDraft ? <div className="backup-loading-state"><LoaderCircle className="backup-spin" size={16} /> Loading settings…</div> : (
              <>
                <div className="backup-settings-layout">
                  <div className="backup-settings-main">
                    <section className="backup-settings-section">
                      <span className="backup-section-label">Schedule</span>
                      <div className="backup-setting-line backup-setting-line-top">
                        <div><strong>Automatic backups</strong><small>Manual backups remain available at any time.</small></div>
                        <button
                          className="backup-switch"
                          type="button"
                          role="switch"
                          aria-label="Automatic backups"
                          aria-checked={settingsDraft.mode === "automatic"}
                          onClick={() => updateSettings({ mode: settingsDraft.mode === "automatic" ? "manual" : "automatic" })}
                        />
                      </div>
                      <div className={`backup-schedule-options ${settingsDraft.mode !== "automatic" ? "backup-schedule-disabled" : ""}`} aria-label="Backup frequency">
                        {FREQUENCIES.map((frequency) => (
                          <button
                            key={frequency.value}
                            type="button"
                            className="backup-schedule-option"
                            aria-pressed={settingsDraft.frequency === frequency.value}
                            disabled={settingsDraft.mode !== "automatic"}
                            onClick={() => updateSettings({ frequency: frequency.value })}
                          >
                            <strong>{frequency.label}</strong><small>{frequency.detail}</small>
                          </button>
                        ))}
                      </div>
                    </section>

                    <section className="backup-settings-section">
                      <div className="backup-section-heading">
                        <div><span className="backup-section-label">Files and folders</span><p>Choose up to 100 files and folders. Empty selections mean all matching content is included.</p></div>
                        {selectionQuery.data && <span className="backup-selection-count">
                          {selectedFileIds.length ? `${selectedFileIds.length} selected files` : "All files"}
                          {" · "}
                          {selectedFolderIds.length ? `${selectedFolderIds.length} folders` : "All folders"}
                        </span>}
                      </div>
                      <p className="backup-coverage-note"><TriangleAlert size={14} /> Encrypted files are not included in server-managed backups or this selector.</p>
                      {selectionQuery.isLoading ? <div className="backup-loading-state"><LoaderCircle className="backup-spin" size={16} /> Loading your library…</div>
                        : selectionQuery.isError ? <div className="backup-error-state" role="alert">Your library could not be loaded. <button className="backup-text-button" type="button" onClick={() => void selectionQuery.refetch()}>Try again</button></div>
                          : (
                            <>
                              <div className="backup-selection-toolbar">
                                <label className="backup-search-label">
                                  <span className="sr-only">Search files</span>
                                  <input className="backup-field" value={selectionSearch} onChange={(event) => setSelectionSearch(event.target.value)} placeholder="Find a file…" />
                                </label>
                                <button className="backup-text-button" type="button" onClick={() => updateSettings({ includeFileIds: [], includeFolderIds: [], includeFileTypes: [] })}>Clear all selections</button>
                              </div>
                              <div className="backup-selector-columns">
                                <div className="backup-selector-section">
                                  <div className="backup-selector-heading"><Folder size={14} /><strong>Folders</strong></div>
                                  <div className="backup-selector-list">
                                    {sortedFolders.length ? sortedFolders.map((folder) => (
                                      <label key={folder.id} className="backup-selection-row">
                                        <input className="backup-checkbox" type="checkbox" checked={selectedFolderIds.includes(folder.id)} disabled={!selectedFolderIds.includes(folder.id) && selectedFolderIds.length >= 100} onChange={() => toggleListValue("includeFolderIds", folder.id)} />
                                        <span>{folderLabel(folder)}</span>
                                      </label>
                                    )) : <p className="backup-selector-empty">No folders in your library.</p>}
                                  </div>
                                </div>
                                <div className="backup-selector-section">
                                  <div className="backup-selector-heading"><FileText size={14} /><strong>Specific files</strong></div>
                                  <div className="backup-selector-list">
                                    {matchingFiles.length ? matchingFiles.map((file) => (
                                      <label key={file.id} className="backup-selection-row">
                                        <input className="backup-checkbox" type="checkbox" checked={selectedFileIds.includes(file.id)} disabled={!selectedFileIds.includes(file.id) && selectedFileIds.length >= 100} onChange={() => toggleListValue("includeFileIds", file.id)} />
                                        <span>{file.name}</span><small>{formatBytes(file.sizeBytes)}</small>
                                      </label>
                                    )) : <p className="backup-selector-empty">{selectionQuery.data?.files.length ? "No files match your search." : "No files in your library."}</p>}
                                  </div>
                                </div>
                              </div>
                              {(selectionQuery.data?.pagination.hasMoreFiles || selectionQuery.data?.pagination.hasMoreFolders) && (
                                <button className="backup-secondary-button backup-load-more" type="button" disabled={selectionLoadingMore} onClick={() => void loadMoreSelection()}>
                                  {selectionLoadingMore ? <LoaderCircle className="backup-spin" /> : <RefreshCw />} Load more files &amp; folders
                                </button>
                              )}
                              {selectionLoadError && <p className="backup-inline-alert" role="alert">{selectionLoadError}</p>}
                              <div className="backup-file-types">
                                <div className="backup-selector-heading"><File size={14} /><strong>File types</strong></div>
                                <div className="backup-type-chips">
                                  {FILE_TYPE_GROUPS.map((group) => {
                                    const active = group.values.every((value) => selectedFileTypes.includes(value));
                                    return <button key={group.label} type="button" className="backup-type-chip" aria-pressed={active} onClick={() => {
                                      const next = new Set(selectedFileTypes);
                                      if (active) group.values.forEach((value) => next.delete(value));
                                      else group.values.forEach((value) => next.add(value));
                                      updateSettings({ includeFileTypes: [...next] });
                                    }}>{active && <Check />} {group.label}</button>;
                                  })}
                                </div>
                              </div>
                              <p className="backup-selection-limit">Each recovery point can contain up to 100 files or 2 GiB. Narrow the selection if it exceeds either limit.</p>
                            </>
                          )}
                    </section>
                  </div>

                  <aside className="backup-settings-aside">
                    <section className="backup-settings-section">
                      <span className="backup-section-label">Retention</span>
                      <label className="backup-field-label" htmlFor="backup-retention">Keep recovery points for</label>
                      <select id="backup-retention" className="backup-field" value={settingsDraft.retentionDays} onChange={(event) => updateSettings({ retentionDays: Number(event.target.value) })}>
                        {[7, 30, 60, 90, 180, 365].map((days) => <option key={days} value={days}>{days} days</option>)}
                      </select>
                      <p className="backup-field-help">Older backups are removed automatically after this period.</p>
                    </section>
                    <section className="backup-settings-section">
                      <span className="backup-section-label">Notifications</span>
                      <div className="backup-setting-line">
                        <div><strong>Backup updates</strong><small>Receive a notice when a backup succeeds or fails.</small></div>
                        <button
                          className="backup-switch"
                          type="button"
                          role="switch"
                          aria-label="Backup notifications"
                          aria-checked={settingsDraft.notificationsEnabled}
                          onClick={() => updateSettings({ notificationsEnabled: !settingsDraft.notificationsEnabled })}
                        />
                      </div>
                    </section>
                    <section className="backup-settings-section backup-security-note-large">
                      <span className="backup-section-label">Storage protection</span>
                      <div className="backup-security-note">
                        <LockKeyhole size={15} />
                        <span><strong>{dashboard?.encryptionStatus === "encrypted" ? "Encrypted at rest" : dashboard?.encryptionStatus === "unencrypted" ? "Not encrypted at rest" : "Encryption status unavailable"}</strong><small>IMARA does not currently expose an at-rest encryption status for this backup provider.</small></span>
                      </div>
                    </section>
                  </aside>
                </div>
                <div className="backup-settings-footer">
                  <p>{settingsDirty ? "You have unsaved changes." : settingsNotice || "Your current settings are saved."}</p>
                  <button type="submit" className="backup-primary-button" disabled={!settingsDirty || saveSettingsMutation.isPending || selectionQuery.isLoading}>
                    {saveSettingsMutation.isPending ? <LoaderCircle className="backup-spin" /> : <Check />}
                    {saveSettingsMutation.isPending ? "Saving…" : "Save settings"}
                  </button>
                </div>
              </>
            )}
          </form>
        )}
      </div>

      {selectedBackupId && (
        <div className="backup-dialog-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !restoreMutation.isPending) closeBackupDetails();
        }}>
          <section className="backup-dialog backup-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="backup-detail-title">
            <div className="backup-dialog-heading">
              <div><span className="backup-kicker">Recovery point</span><h2 id="backup-detail-title">{selectedBackup ? formatDate(selectedBackup.completedAt ?? selectedBackup.createdAt) : "Backup details"}</h2></div>
              <button className="backup-icon-button" type="button" aria-label="Close backup details" onClick={closeBackupDetails}><X /></button>
            </div>
            {detailQuery.isLoading ? <div className="backup-loading-state"><LoaderCircle className="backup-spin" size={16} /> Loading backup contents…</div>
              : detailQuery.isError ? <div className="backup-error-state" role="alert">Backup details couldn’t load. <button className="backup-text-button" type="button" onClick={() => void detailQuery.refetch()}>Try again</button></div>
                : selectedBackup ? (
                  <>
                    <div className="backup-detail-summary">
                      <span className="backup-status-pill" data-status={selectedBackup.status}>{formatStatus(selectedBackup.status)}</span>
                      <span>{selectedBackup.fileCount} files</span><span>{formatBytes(selectedBackup.sizeBytes)}</span>
                    </div>
                    {selectedBackup.error && <p className="backup-inline-alert" role="alert">{selectedBackup.error}</p>}
                    {selectedBackup.files.length ? (
                      <>
                        <div className="backup-detail-toolbar">
                          <label><input className="backup-checkbox" type="checkbox" checked={selectedBackupFiles.length === selectedBackup.files.length} onChange={toggleAllBackupFiles} /> Select all files</label>
                          <span>{selectedBackupFiles.length} selected · max {RESTORE_BATCH_LIMIT} per recovery</span>
                        </div>
                        <div className="backup-detail-file-list">
                          {selectedBackup.files.map((file) => {
                            const Icon = getFileIcon(file.mimeType);
                            const basePath = `/files/backups/${encodeURIComponent(selectedBackup.id)}/files/${encodeURIComponent(file.id)}`;
                            return (
                              <div key={file.id} className="backup-detail-file-row">
                                <input className="backup-checkbox" type="checkbox" aria-label={`Select ${file.name}`} checked={selectedBackupFiles.includes(file.id)} onChange={() => toggleBackupItem(file.id)} />
                                <Icon size={16} aria-hidden="true" />
                                <div className="backup-detail-file-name"><strong>{file.name}</strong><small>{formatBytes(file.sizeBytes)} · {file.mimeType}</small></div>
                                <div className="backup-row-actions">
                                  {isPreviewSupported(file.mimeType) && <button className="backup-icon-button" type="button" aria-label={`Preview ${file.name}`} onClick={() => void openPreview(`${basePath}/preview`, file.name, file.mimeType)}><FileText /></button>}
                                  <button className="backup-icon-button" type="button" aria-label={`Download ${file.name}`} onClick={() => void handleDownload(`${basePath}/download`, file.name)}><Download /></button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        <label className="backup-field-label backup-destination-label" htmlFor="backup-destination">Restore location</label>
                        <select id="backup-destination" className="backup-field" value={destinationFolderId} onChange={(event) => setDestinationFolderId(event.target.value)}>
                          <option value="">My files (root)</option>
                          {(selectionQuery.data?.folders ?? []).map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                        </select>
                        {selectionQuery.data?.pagination.hasMoreFolders && <button className="backup-secondary-button backup-load-more" type="button" disabled={selectionLoadingMore} onClick={() => void loadMoreSelection()}>
                          {selectionLoadingMore ? <LoaderCircle className="backup-spin" /> : <RefreshCw />} Load more destinations
                        </button>}
                        {selectionLoadError && <p className="backup-inline-alert" role="alert">{selectionLoadError}</p>}
                        <div className="backup-dialog-actions">
                          <button type="button" className="backup-secondary-button" onClick={closeBackupDetails}>Close</button>
                          <button type="button" className="backup-primary-button" disabled={!selectedBackupFiles.length || restoreMutation.isPending} onClick={askRestoreFromBackup}><RotateCcw /> Restore selected</button>
                        </div>
                      </>
                    ) : <div className="backup-empty-state"><strong>No completed files in this backup</strong>There are no files available to restore from this recovery point.</div>}
                  </>
                ) : null}
          </section>
        </div>
      )}

      {restoreConfirmation && (
        <div className="backup-dialog-backdrop backup-confirm-backdrop">
          <section className="backup-dialog" role="dialog" aria-modal="true" aria-labelledby="backup-confirm-title">
            <span className="backup-confirm-icon"><RotateCcw /></span>
            <h2 id="backup-confirm-title">Confirm recovery</h2>
            {restoreConfirmation.kind === "version" ? (
              <p>Restore the selected earlier version of <strong>{restoreConfirmation.fileName}</strong>? This will replace the file’s current contents.</p>
            ) : (
              <p>Restore {restoreConfirmation.fileIds.length} selected file{restoreConfirmation.fileIds.length === 1 ? "" : "s"} to your chosen location? Existing files will <strong>never be overwritten</strong>; name conflicts are restored as separate copies.</p>
            )}
            <div className="backup-dialog-actions">
              <button type="button" className="backup-secondary-button" disabled={restoreMutation.isPending} onClick={() => setRestoreConfirmation(null)}>Cancel</button>
              <button type="button" className="backup-primary-button" disabled={restoreMutation.isPending} onClick={submitRestoreConfirmation}>
                {restoreMutation.isPending ? <LoaderCircle className="backup-spin" /> : <RotateCcw />}
                {restoreMutation.isPending ? "Restoring…" : "Confirm restore"}
              </button>
            </div>
          </section>
        </div>
      )}

      {previewContent && (
        <div className="backup-dialog-backdrop backup-preview-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setPreviewContent(null);
        }}>
          <section className="backup-dialog backup-preview-dialog" role="dialog" aria-modal="true" aria-label={`Preview ${previewContent.name}`}>
            <div className="backup-preview-heading">
              <div><strong>{previewContent.name}</strong><small>{previewContent.mimeType}</small></div>
              <button className="backup-icon-button" type="button" aria-label="Close preview" onClick={() => setPreviewContent(null)}><X /></button>
            </div>
            <div className="backup-preview-canvas">
              {previewContent.mimeType.startsWith("image/")
                ? <img src={previewContent.url} alt={previewContent.name} decoding="async" />
                : previewContent.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  ? <DocxPagePreview blob={previewContent.blob} />
                  : <iframe title={`Preview of ${previewContent.name}`} src={previewContent.url} referrerPolicy="no-referrer" />}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function BackupHistoryRow({ backup, onOpen }: { backup: BackupSession; onOpen: () => void }) {
  return (
    <article className="backup-history-row">
      <div className="backup-history-main">
        <span className="backup-history-icon"><Archive /></span>
        <span><strong>{formatDate(backup.completedAt ?? backup.createdAt)}</strong><small>{backup.completedAt ? "Recovery point" : "Started"} · {formatDate(backup.createdAt)}</small></span>
      </div>
      <span className="backup-history-cell"><strong>{backup.fileCount.toLocaleString()}</strong>files</span>
      <span className="backup-history-cell"><strong>{formatBytes(backup.sizeBytes)}</strong>archive size</span>
      <span className="backup-status-pill" data-status={backup.status}>{formatStatus(backup.status)}</span>
      <button className="backup-icon-button" type="button" aria-label="Open backup details" onClick={onOpen}><RotateCcw /></button>
    </article>
  );
}

export default BackupRecoveryPage;
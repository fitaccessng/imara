import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Camera, ChevronRight, Download, Eye, FileText, Folder, FolderPlus, MailPlus, MoreHorizontal, Move, Pencil, Share2, Star, Trash2, X } from "lucide-react";
import { useState, type FormEvent, type MouseEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { apiRequest, downloadFile, type StoredFile, type UserFolder } from "../lib/api";
import { FileViewerModal } from "../components/FileViewerModal";
import { PlanLimitMessage } from "../components/PlanLimitMessage";
import { ActionModal, type ActionModalRequest } from "../components/ActionModal";
import { FolderZipTools } from "../components/FolderZipTools";
import { BatchUploadControls } from "../components/BatchUploadControls";
import { CreateDocumentButton } from "../components/CreateDocumentButton";
import { FileShareDialog } from "../components/FileShareDialog";
import { useFileActionMenus } from "../components/useFileActionMenus";
import { notifyAction } from "../lib/action-feedback";

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1) return "0 bytes";
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const amount = bytes / 1024 ** index;
  return `${amount >= 10 || index === 0 ? Math.round(amount) : amount.toFixed(1)} ${units[index]}`;
}

function closeActionMenu(event: MouseEvent<HTMLButtonElement>) {
  const menu = event.currentTarget.closest("details");
  if (menu) menu.open = false;
}

interface FolderContents {
  folderId: string | null;
  folders: UserFolder[];
  files: StoredFile[];
}

export function FilesPage() {
  useFileActionMenus();
  const [searchParams, setSearchParams] = useSearchParams();
  const folderId = searchParams.get("folder") || undefined;
  const createFolderOpen = searchParams.get("createFolder") === "1";
  const queryClient = useQueryClient();
  const [newFolderName, setNewFolderName] = useState("");
  const [actionError, setActionError] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const [batchUploadBusy, setBatchUploadBusy] = useState(false);
  const [movingFolder, setMovingFolder] = useState<UserFolder | null>(null);
  const [destinationFolderId, setDestinationFolderId] = useState("");
  const [viewingFile, setViewingFile] = useState<StoredFile | null>(null);
  const [sharingFile, setSharingFile] = useState<StoredFile | null>(null);
  const [actionModal, setActionModal] = useState<ActionModalRequest | null>(null);

  function setCreateFolderOpen(open: boolean) {
    const next = new URLSearchParams(searchParams);
    if (open) next.set("createFolder", "1");
    else next.delete("createFolder");
    setSearchParams(next);
  }

  const contentsKey = ["storage-files", folderId ?? null] as const;
  const contentsQuery = useQuery({
    queryKey: contentsKey,
    queryFn: () => apiRequest<FolderContents>(`/files${folderId ? `?folderId=${encodeURIComponent(folderId)}` : ""}`),
  });
  const uploadPolicyQuery = useQuery({
    queryKey: ["subscription"],
    queryFn: () => apiRequest<{
      storage: { maxUploadBytes: string };
      entitlements: { canEditDocuments: boolean };
    }>("/subscription"),
  });
  const currentFolderQuery = useQuery({
    queryKey: ["storage-folder", folderId],
    queryFn: () => apiRequest<UserFolder>(`/folders/${folderId}`),
    enabled: Boolean(folderId),
  });
  const folderTreeQuery = useQuery({
    queryKey: ["personal-folder-tree"],
    queryFn: () => apiRequest<UserFolder[]>("/folders/tree"),
    enabled: Boolean(movingFolder),
  });

  const refreshLibrary = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["storage-files"] }),
      queryClient.invalidateQueries({ queryKey: ["storage-favorites"] }),
      queryClient.invalidateQueries({ queryKey: ["storage-trash"] }),
      queryClient.invalidateQueries({ queryKey: ["dashboard-summary"] }),
    ]);
  };
  const createFolder = useMutation({
    mutationFn: (name: string) => apiRequest<UserFolder>("/folders", {
      method: "POST",
      body: JSON.stringify({ name, ...(folderId ? { parentFolderId: folderId } : {}) }),
    }),
    onSuccess: async () => {
      setNewFolderName("");
      setActionError("");
      setCreateFolderOpen(false);
      notifyAction("Folder created.");
      await refreshLibrary();
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : "Unable to create the folder.";
      setActionError(message);
      notifyAction(message, "error");
    },
  });
  const uploadFile = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append("file", file);
      if (folderId) body.append("folderId", folderId);
      return apiRequest<StoredFile>("/files/editor-drafts", { method: "POST", body });
    },
    onSuccess: async () => {
      setActionError("");
      notifyAction("File uploaded.");
      await refreshLibrary();
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : "Unable to upload this file.";
      setActionError(message);
      notifyAction(message, "error");
    },
  });
  const deleteFile = useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/files/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      notifyAction("File moved to Recycle Bin.");
      await refreshLibrary();
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : "Unable to delete this file.";
      setActionError(message);
      notifyAction(message, "error");
    },
  });
  const setFavorite = useMutation({
    mutationFn: ({ id, isFavorite }: { id: string; isFavorite: boolean }) =>
      apiRequest<{ id: string; isFavorite: boolean }>(`/files/${id}/favorite`, {
        method: "PATCH",
        body: JSON.stringify({ isFavorite }),
      }),
    onMutate: async ({ id, isFavorite }) => {
      await queryClient.cancelQueries({ queryKey: contentsKey });
      const previous = queryClient.getQueryData<FolderContents>(contentsKey);
      const previousFile = previous?.files.find((file) => file.id === id);
      if (previous) {
        queryClient.setQueryData<FolderContents>(contentsKey, {
          ...previous,
          files: previous.files.map((file) => file.id === id ? { ...file, isFavorite } : file),
        });
      }
      return { id, previousFile };
    },
    onSuccess: async (result) => {
      notifyAction(result.isFavorite ? "File added to Favourites." : "File removed from Favourites.");
      await refreshLibrary();
    },
    onError: (error, variables, context) => {
      if (context?.previousFile) {
        queryClient.setQueryData<FolderContents>(contentsKey, (current) => {
          if (!current) return current;
          const currentFile = current.files.find((file) => file.id === context.id);
          if (!currentFile || currentFile.isFavorite !== variables.isFavorite) return current;
          return {
          ...current,
          files: current.files.map((file) => {
            if (file.id !== context.id) return file;
            const restored = { ...file };
            if (context.previousFile?.isFavorite === undefined) delete restored.isFavorite;
            else restored.isFavorite = context.previousFile.isFavorite;
            return restored;
          }),
          };
        });
      }
      const message = error instanceof Error ? error.message : "Unable to update this favourite.";
      setActionError(message);
      notifyAction(message, "error");
    },
  });
  const setFolderFavorite = useMutation({
    mutationFn: ({ id, isFavorite }: { id: string; isFavorite: boolean }) =>
      apiRequest<{ id: string; isFavorite: boolean }>(`/folders/${id}/favorite`, {
        method: "PATCH",
        body: JSON.stringify({ isFavorite }),
      }),
    onMutate: async ({ id, isFavorite }) => {
      await queryClient.cancelQueries({ queryKey: contentsKey });
      const previous = queryClient.getQueryData<FolderContents>(contentsKey);
      const previousFolder = previous?.folders.find((folder) => folder.id === id);
      if (previous) {
        queryClient.setQueryData<FolderContents>(contentsKey, {
          ...previous,
          folders: previous.folders.map((folder) => folder.id === id ? { ...folder, isFavorite } : folder),
        });
      }
      return { id, previousFolder };
    },
    onSuccess: async (result) => {
      notifyAction(result.isFavorite ? "Folder added to Favourites." : "Folder removed from Favourites.");
      await refreshLibrary();
    },
    onError: (error, variables, context) => {
      if (context?.previousFolder) {
        queryClient.setQueryData<FolderContents>(contentsKey, (current) => {
          if (!current) return current;
          const currentFolder = current.folders.find((folder) => folder.id === context.id);
          if (!currentFolder || currentFolder.isFavorite !== variables.isFavorite) return current;
          return {
            ...current,
            folders: current.folders.map((folder) => folder.id === context.id
              ? { ...folder, isFavorite: context.previousFolder?.isFavorite ?? folder.isFavorite }
              : folder),
          };
        });
      }
      const message = error instanceof Error ? error.message : "Unable to update this folder favourite.";
      setActionError(message);
      notifyAction(message, "error");
    },
  });
  const deleteFolder = useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/folders/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      notifyAction("Folder deleted.");
      await refreshLibrary();
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : "Unable to delete this folder.";
      setActionError(message);
      notifyAction(message, "error");
    },
  });
  const moveFolder = useMutation({
    mutationFn: ({ folderId, parentFolderId }: { folderId: string; parentFolderId: string | null }) =>
      apiRequest<UserFolder>(`/folders/${folderId}/move`, {
        method: "POST",
        body: JSON.stringify({ parentFolderId }),
      }),
    onSuccess: async () => {
      setMovingFolder(null);
      setDestinationFolderId("");
      setActionError("");
      notifyAction("Folder moved.");
      await refreshLibrary();
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : "Unable to move this folder.";
      setActionError(message);
      notifyAction(message, "error");
    },
  });

  async function handleCreateFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newFolderName.trim();
    if (!name) return;
    await createFolder.mutateAsync(name).catch(() => undefined);
  }

  async function handleMoveFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!movingFolder) return;
    await moveFolder.mutateAsync({
      folderId: movingFolder.id,
      parentFolderId: destinationFolderId || null,
    }).catch(() => undefined);
  }

  async function handleRename(folder: UserFolder) {
    setActionModal({
      title: "Rename folder",
      description: `Choose a new name for “${folder.name}”.`,
      inputLabel: "Folder name",
      initialValue: folder.name,
      confirmLabel: "Save name",
      onConfirm: async (name) => {
        try {
          await apiRequest(`/folders/${folder.id}`, { method: "PATCH", body: JSON.stringify({ name }) });
          setActionModal(null);
          setActionError("");
          notifyAction("Folder renamed.");
          await refreshLibrary();
          if (folder.id === folderId) await queryClient.invalidateQueries({ queryKey: ["storage-folder", folderId] });
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unable to rename this folder.";
          notifyAction(message, "error");
          throw error;
        }
      },
    });
  }

  async function handleDeleteFolder(folder: UserFolder) {
    setActionError("");
    try {
      const contents = await apiRequest<FolderContents>(`/files?folderId=${encodeURIComponent(folder.id)}`);
      if (contents.folders.length || contents.files.length) {
        const contentSummary = [
          contents.folders.length ? `${contents.folders.length} subfolder${contents.folders.length === 1 ? "" : "s"}` : "",
          contents.files.length ? `${contents.files.length} file${contents.files.length === 1 ? "" : "s"}` : "",
        ].filter(Boolean).join(" and ");
        setActionModal({
          title: "Folder isn’t empty",
          description: `“${folder.name}” still contains ${contentSummary}. Move or delete its contents before deleting the folder. Files deleted from your library remain in the Recycle Bin.`,
          confirmLabel: "Close",
          onConfirm: async () => setActionModal(null),
        });
        return;
      }

      setActionModal({
        title: "Delete empty folder",
        description: `“${folder.name}” is empty. Are you sure you want to delete it?`,
        confirmLabel: "Delete folder",
        danger: true,
        onConfirm: async () => {
          await deleteFolder.mutateAsync(folder.id);
          setActionModal(null);
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to check this folder's contents.";
      setActionError(message);
      notifyAction(message, "error");
    }
  }

  async function handleDownload(file: StoredFile) {
    setDownloadError("");
    try {
      await downloadFile(`/files/${file.id}/download`, file.name);
      notifyAction(`${file.name} downloaded.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to download this file.";
      setDownloadError(message);
      notifyAction(message, "error");
    }
  }

  const contents = contentsQuery.data;
  const folders = contents?.folders ?? [];
  const files = contents?.files ?? [];
  const currentFolderName = folderId
    ? currentFolderQuery.data?.name ?? (currentFolderQuery.isLoading ? "Loading folder…" : "Folder")
    : "Your files";
  const folderTree = folderTreeQuery.data ?? [];
  const excludedMoveTargets = new Set<string>();
  if (movingFolder) {
    excludedMoveTargets.add(movingFolder.id);
    let foundDescendant = true;
    while (foundDescendant) {
      foundDescendant = false;
      for (const folder of folderTree) {
        if (folder.parentFolderId && excludedMoveTargets.has(folder.parentFolderId) && !excludedMoveTargets.has(folder.id)) {
          excludedMoveTargets.add(folder.id);
          foundDescendant = true;
        }
      }
    }
  }
  const moveTargets = folderTree.filter((folder) => !excludedMoveTargets.has(folder.id));
  const uploadLimitBytes = Number(uploadPolicyQuery.data?.storage.maxUploadBytes);
  const uploadPolicyReady = Number.isSafeInteger(uploadLimitBytes) && uploadLimitBytes > 0;
  const busy = createFolder.isPending || uploadFile.isPending || batchUploadBusy || deleteFile.isPending || setFavorite.isPending || deleteFolder.isPending || moveFolder.isPending;

  return (
    <div className="files-page">
      <div className="page-heading files-heading">
        <div>
          <span className="eyebrow">YOUR LIBRARY</span>
          <h1>{currentFolderName}<span className="heading-period">.</span></h1>
          <p className="page-subtitle">A private home for the documents you want to keep.</p>
        </div>
        <div className="files-heading-actions">
          <details className="file-action-menu files-page-actions-menu">
            <summary aria-label="File library actions" title="File library actions">
              <MoreHorizontal size={18} /><span>Actions</span>
            </summary>
            <div className="file-action-popover files-page-action-popover">
              <Link className="button button-outline" to="/file-requests">
                <MailPlus size={15} /> Request files
              </Link>
              <Link className="button button-outline files-scan-button" to={folderId ? `/scanner?folder=${encodeURIComponent(folderId)}` : "/scanner"}>
                <Camera size={15} /> Scan a document
              </Link>
              <button className="button button-outline" type="button" onClick={() => setCreateFolderOpen(true)}>
                <FolderPlus size={15} /> New folder
              </button>
              <CreateDocumentButton<StoredFile>
                disabled={busy || !uploadPolicyReady}
                onCreate={uploadFile.mutateAsync}
                onCreated={setViewingFile}
              />
              <div className="files-page-import-zip-grid">
                <BatchUploadControls
                  disabled={busy || !uploadPolicyReady}
                  canCreateFolders
                  rootFolderId={folderId}
                  maxFileSizeBytes={uploadLimitBytes}
                  getFolders={async (parentFolderId, signal) => (await apiRequest<FolderContents>(`/files${parentFolderId ? `?folderId=${encodeURIComponent(parentFolderId)}` : ""}`, { signal })).folders}
                  createFolder={(name, parentFolderId, signal) => apiRequest<UserFolder>("/folders", {
                    method: "POST",
                    body: JSON.stringify({ name, ...(parentFolderId ? { parentFolderId } : {}) }),
                    signal,
                  })}
                  uploadFile={(file, parentFolderId, signal) => {
                    const form = new FormData();
                    form.append("file", file);
                    if (parentFolderId) form.append("folderId", parentFolderId);
                    return apiRequest<StoredFile>("/files", { method: "POST", body: form, signal });
                  }}
                  onComplete={refreshLibrary}
                  onBusyChange={setBatchUploadBusy}
                />
                <FolderZipTools
                  folderId={folderId}
                  folderName={currentFolderName}
                  canDownload
                  canExtract={uploadPolicyReady}
                  canCreateFolders
                  maxUploadBytes={uploadLimitBytes}
                  onComplete={refreshLibrary}
                />
              </div>
            </div>
          </details>
        </div>
      </div>
      {uploadPolicyQuery.isError && <p className="inline-error" role="alert">Your upload limit could not be checked. Refresh the page before uploading.</p>}

      <div className="files-toolbar">
        <div className="files-breadcrumb">
          {folderId ? (
            <>
              <button className="subtle-link" onClick={() => setSearchParams({})}><ArrowLeft size={14} /> All files</button>
              <ChevronRight size={14} />
              <span>{currentFolderName}</span>
            </>
          ) : <span>All files</span>}
        </div>
      </div>

      {actionError && <p className="form-alert files-alert" role="alert"><PlanLimitMessage message={actionError} /></p>}
      {downloadError && <p className="form-alert files-alert" role="alert">{downloadError}</p>}
      {contentsQuery.isError && <div className="inline-error" role="alert">
        <div><strong>Your library couldn’t load.</strong><p>{contentsQuery.error instanceof Error ? contentsQuery.error.message : "Please try again."}</p></div>
        <button className="button button-outline button-small" onClick={() => void contentsQuery.refetch()}>Try again</button>
      </div>}
      {currentFolderQuery.isError && <div className="inline-error" role="alert"><div><strong>Folder not found.</strong><p>This folder may have been removed or is no longer available.</p></div></div>}

      {contentsQuery.isLoading ? (
        <div className="page-loading"><span className="loader" />Loading your files…</div>
      ) : contents ? (
        <section className="file-list-card" aria-label="Files and folders">
          <div className="file-list-header"><span>Name</span><span>Details</span><span>Date added</span><span className="file-actions-heading">Actions</span></div>
          {folders.map((folder) => (
            <div className="file-list-row" key={folder.id}>
              <button className="file-name-button" type="button" onClick={() => setSearchParams({ folder: folder.id })}>
                <Folder size={17} className="folder-icon" aria-hidden="true" /><span className="file-folder-name" title={folder.name}>{folder.name}</span>
              </button>
              <span className="file-secondary file-list-detail"><span className="file-list-mobile-label">Type</span>Folder</span>
              <span className="file-secondary file-list-date"><span className="file-list-mobile-label">Added</span>{new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(folder.createdAt))}</span>
              <span className="file-row-actions">
                <details className="file-action-menu">
                  <summary aria-label={`More actions for ${folder.name}`} title="More actions"><MoreHorizontal size={18} /></summary>
                  <div className="file-action-popover">
                    <button className="file-action-item" aria-pressed={folder.isFavorite} disabled={setFolderFavorite.isPending} onClick={(event) => {
                      closeActionMenu(event);
                      setFolderFavorite.mutate({ id: folder.id, isFavorite: !folder.isFavorite });
                    }}>
                      <Star size={15} fill={folder.isFavorite ? "currentColor" : "none"} />{folder.isFavorite ? "Remove favourite" : "Add to favourites"}
                    </button>
                    <button className="file-action-item" onClick={(event) => {
                      closeActionMenu(event);
                      setActionError("");
                      setDestinationFolderId("");
                      setMovingFolder(folder);
                    }}><Move size={15} />Move folder</button>
                    <button className="file-action-item" onClick={(event) => {
                      closeActionMenu(event);
                      void handleRename(folder);
                    }}><Pencil size={15} />Rename folder</button>
                    <button className="file-action-item file-action-danger" onClick={(event) => {
                      closeActionMenu(event);
                      void handleDeleteFolder(folder);
                    }}><Trash2 size={15} />Delete folder</button>
                  </div>
                </details>
              </span>
            </div>
          ))}
          {files.map((file) => (
            <div className="file-list-row" key={file.id}>
              <button className="file-name-button" type="button" aria-label={`Open ${file.name}`} onClick={() => setViewingFile(file)}>
                <FileText size={17} aria-hidden="true" /><span title={file.name}>{file.name}</span>
              </button>
              <span className="file-secondary file-list-detail"><span className="file-list-mobile-label">Size</span>{formatBytes(Number(file.sizeBytes))}</span>
              <span className="file-secondary file-list-date"><span className="file-list-mobile-label">Added</span>{new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(file.createdAt))}</span>
              <div className="file-row-actions">
                <details className="file-action-menu">
                  <summary aria-label={`More actions for ${file.name}`} title="More actions"><MoreHorizontal size={18} /></summary>
                  <div className="file-action-popover">
                    <button className="file-action-item" onClick={(event) => {
                      closeActionMenu(event);
                      setViewingFile(file);
                    }}><Eye size={15} />Preview and print</button>
                    <button className="file-action-item" onClick={(event) => {
                      closeActionMenu(event);
                      void handleDownload(file);
                    }}><Download size={15} />Download file</button>
                    <button className="file-action-item" onClick={(event) => {
                      closeActionMenu(event);
                      setSharingFile(file);
                    }}><Share2 size={15} />Create share link</button>
                    <button className="file-action-item" aria-pressed={Boolean(file.isFavorite)} disabled={setFavorite.isPending} onClick={(event) => {
                      closeActionMenu(event);
                      setFavorite.mutate({ id: file.id, isFavorite: !file.isFavorite });
                    }}>
                      <Star size={15} fill={file.isFavorite ? "currentColor" : "none"} />{file.isFavorite ? "Remove favourite" : "Add to favourites"}
                    </button>
                    <FolderZipTools
                      variant="file"
                      file={file}
                      folderId={folderId}
                      folderName={currentFolderName}
                      canDownload
                      canExtract={uploadPolicyReady}
                      canCreateFolders
                      maxUploadBytes={uploadLimitBytes}
                      onComplete={refreshLibrary}
                    />
                    <button className="file-action-item file-action-danger" onClick={(event) => {
                      closeActionMenu(event);
                      setActionModal({
                        title: "Move to Recycle Bin",
                        description: `“${file.name}” will be moved to the Recycle Bin. You can restore it or permanently delete it later.`,
                        confirmLabel: "Move to Recycle Bin",
                        danger: true,
                        onConfirm: async () => {
                          await deleteFile.mutateAsync(file.id);
                          setActionModal(null);
                        },
                      });
                    }}><Trash2 size={15} />Move to Recycle Bin</button>
                  </div>
                </details>
              </div>
            </div>
          ))}
          {folders.length === 0 && files.length === 0 && (
            <div className="files-empty">
              <div className="empty-illustration"><div className="empty-paper"><i /><i /><i /></div></div>
              <h2>This folder is ready for its first file.</h2>
              <p>Upload a document or create a folder to get started.</p>
            </div>
          )}
        </section>
      ) : null}
      {createFolderOpen && (
        <div className="folder-move-backdrop">
          <section className="folder-move-dialog" role="dialog" aria-modal="true" aria-labelledby="create-folder-title">
            <div className="folder-move-heading">
              <div><span className="eyebrow">YOUR LIBRARY</span><h2 id="create-folder-title">Create a folder</h2></div>
              <button className="icon-button" aria-label="Close create folder dialog" onClick={() => setCreateFolderOpen(false)}><X size={18} /></button>
            </div>
            <p>{folderId ? "This folder will be created inside the folder you are viewing." : "Give your new folder a name."}</p>
            <form onSubmit={(event) => void handleCreateFolder(event)}>
              <label className="field" htmlFor="new-folder-name">Folder name</label>
              <input
                id="new-folder-name"
                className="folder-dialog-input"
                autoFocus
                maxLength={120}
                value={newFolderName}
                onChange={(event) => setNewFolderName(event.target.value)}
                placeholder="e.g. Travel documents"
              />
              <div className="folder-move-actions">
                <button className="button button-outline" type="button" onClick={() => setCreateFolderOpen(false)}>Cancel</button>
                <button className="button button-green" type="submit" disabled={busy || !newFolderName.trim()}>
                  {createFolder.isPending ? "Creating…" : "Create folder"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {movingFolder && (
        <div className="folder-move-backdrop">
          <section className="folder-move-dialog" role="dialog" aria-modal="true" aria-labelledby="folder-move-title">
            <div className="folder-move-heading">
              <div><span className="eyebrow">ORGANISE</span><h2 id="folder-move-title">Move folder</h2></div>
              <button className="icon-button" aria-label="Close move folder dialog" onClick={() => setMovingFolder(null)}><X size={18} /></button>
            </div>
            <p>Choose where to move <strong>{movingFolder.name}</strong>.</p>
            {folderTreeQuery.isError && <p className="form-alert" role="alert">{folderTreeQuery.error instanceof Error ? folderTreeQuery.error.message : "Could not load folders."}</p>}
            <form onSubmit={(event) => void handleMoveFolder(event)}>
              <label className="field" htmlFor="folder-destination">Destination</label>
              <select
                id="folder-destination"
                value={destinationFolderId}
                onChange={(event) => setDestinationFolderId(event.target.value)}
                disabled={folderTreeQuery.isLoading || moveFolder.isPending}
              >
                <option value="">My files</option>
                {moveTargets.map((folder) => {
                  const path: string[] = [folder.name];
                  const visited = new Set([folder.id]);
                  let parentId = folder.parentFolderId;
                  while (parentId && !visited.has(parentId)) {
                    visited.add(parentId);
                    const parent = folderTree.find((item) => item.id === parentId);
                    if (!parent) break;
                    path.unshift(parent.name);
                    parentId = parent.parentFolderId;
                  }
                  return <option key={folder.id} value={folder.id}>{path.join(" / ")}</option>;
                })}
              </select>
              {folderTreeQuery.isLoading && <span className="field-hint">Loading folders…</span>}
              <div className="folder-move-actions">
                <button className="button button-outline" type="button" onClick={() => setMovingFolder(null)}>Cancel</button>
                <button className="button button-green" type="submit" disabled={folderTreeQuery.isLoading || folderTreeQuery.isError || moveFolder.isPending}>
                  {moveFolder.isPending ? "Moving…" : "Move folder"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {viewingFile && <FileViewerModal
        file={viewingFile}
        readUrl={`/files/${viewingFile.id}/download`}
        saveUrl={`/files/${viewingFile.id}/content`}
        maxUploadBytes={uploadLimitBytes}
        offlineFolderId={viewingFile.folderId}
        canEdit={uploadPolicyQuery.data?.entitlements.canEditDocuments ?? false}
        canDownload
        onClose={() => setViewingFile(null)}
        onSaved={refreshLibrary}
        onDownload={() => void handleDownload(viewingFile)}
      />}
      {sharingFile && <FileShareDialog file={sharingFile} sharesUrl={`/files/${encodeURIComponent(sharingFile.id)}/shares`} onClose={() => setSharingFile(null)} />}
      {actionModal && <ActionModal request={actionModal} onClose={() => setActionModal(null)} />}
      <p className="storage-footnote">Files use your account’s storage quota. Per-file upload limits depend on your plan.</p>
    </div>
  );
}

const API_URL = (
  import.meta.env.PROD
    ? "https://api.useimara.space/api/v1"
    : import.meta.env.VITE_API_URL ?? "/api/v1"
).replace(/\/$/, "");

function apiUrl(path: string) {
  return `${API_URL}${path}`;
}

let sessionValidation: Promise<void> | null = null;
let successfulSessionUpdates = 0;

function reportExpiredSession(status: number) {
  if (status !== 401) return;
  if (typeof window === "undefined") return;
  if (sessionValidation) return;

  const sessionVersion = successfulSessionUpdates;
  sessionValidation = fetchApi("/auth/me")
    .then((response) => {
      if (response.status === 401 && sessionVersion === successfulSessionUpdates) {
        window.dispatchEvent(new Event("imara:session-expired"));
      }
    })
    .catch(() => undefined)
    .finally(() => {
      sessionValidation = null;
    });
}

function responseErrorMessage(payload: unknown, status: number, fallback: string): string {
  if (status === 503) {
    const message = (
      typeof payload === "object"
      && payload !== null
      && "message" in payload
      && typeof payload.message === "string"
    )
      ? payload.message
      : "";
    if (message.startsWith("Zoho Office Integrator is not configured.")) {
      return "Document editing is not configured yet. Ask an administrator to check the Zoho Office Integrator settings.";
    }
    if (
      message.startsWith("Zoho Office Integrator is temporarily unavailable.")
      || message.startsWith("Zoho Office Integrator rejected the configured credentials or account.")
      || message.startsWith("Zoho Office Integrator could not open this document.")
      || message.startsWith("ZOHO_OFFICE_INTEGRATOR_")
    ) {
      return message;
    }
    return "IMARA is temporarily unavailable. Please try again shortly.";
  }
  if (status >= 500) {
    return "IMARA couldn’t complete the request. Please try again shortly.";
  }

  if (typeof payload !== "object" || payload === null || !("message" in payload)) {
    return fallback;
  }

  const message = payload.message;
  const text = Array.isArray(message)
    ? message.filter((item): item is string => typeof item === "string").join(" ")
    : typeof message === "string"
      ? message
      : "";

  if (!text || text.length > 500 || /\b(?:Error|Exception):|^\s*at\s|\bat\s+\S+\s+\(/m.test(text)) {
    return fallback;
  }
  return text;
}

async function fetchApi(path: string, options: RequestInit = {}) {
  try {
    return await fetch(apiUrl(path), {
      ...options,
      credentials: "include",
      headers: {
        ...(options.body && !(typeof FormData !== "undefined" && options.body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
        ...options.headers,
      },
    });
  } catch (error) {
    if (error instanceof TypeError) {
      throw new ApiError(
        "We couldn’t connect to IMARA. Check your internet connection and try again.",
        0,
      );
    }
    throw error;
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetchApi(path, options);

  let payload: unknown = null;
  if (response.status !== 204) {
    const body = await response.text();
    if (body) {
      try {
        payload = JSON.parse(body) as unknown;
      } catch {
        if (response.ok) {
          throw new Error("The server returned an unreadable response.");
        }
        payload = body;
      }
    }
  }
  if (!response.ok) {
    reportExpiredSession(response.status);
    const message = responseErrorMessage(payload, response.status, "Something went wrong. Please try again.");
    throw new ApiError(message, response.status);
  }

  if (/^\/auth\/(?:login|verify-email(?:-code)?)$/.test(path)) {
    successfulSessionUpdates += 1;
  }
  return payload as T;
}

async function fetchApiBlob(path: string, headers?: HeadersInit): Promise<Response> {
  const response = await fetchApi(path, { headers });
  if (!response.ok) {
    reportExpiredSession(response.status);
    let payload: unknown;
    const body = await response.text();
    if (body) {
      try {
        payload = JSON.parse(body) as unknown;
      } catch {
        payload = null;
      }
    }
    const message = responseErrorMessage(payload, response.status, "Unable to load this file. Please try again.");
    throw new ApiError(message, response.status);
  }
  return response;
}

export async function apiBlob(path: string, headers?: HeadersInit): Promise<Blob> {
  return (await fetchApiBlob(path, headers)).blob();
}

export async function apiBlobWithEtag(path: string, headers?: HeadersInit): Promise<{ blob: Blob; etag: string }> {
  const response = await fetchApiBlob(path, headers);
  const etag = response.headers.get("ETag");
  if (!etag || !/^"[a-f0-9]{64}"$/.test(etag)) {
    throw new Error("The file version could not be verified. Refresh the file list and try again.");
  }
  return { blob: await response.blob(), etag };
}

export async function downloadFile(
  path: string,
  filename: string,
  headers?: HeadersInit,
): Promise<void> {
  const response = await fetchApi(path, { headers });
  if (!response.ok) {
    reportExpiredSession(response.status);
    let payload: unknown;
    try {
      payload = await response.json() as unknown;
    } catch {
      payload = null;
    }
    const message = responseErrorMessage(payload, response.status, "Unable to download this file. Please try again.");
    throw new ApiError(message, response.status);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export interface User {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  role?: "USER" | "ADMIN";
}

export interface StoredFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: string;
  folderId: string | null;
  createdAt: string;
  expiresAt?: string | null;
  initialContentDraft?: boolean;
  isFavorite?: boolean;
  deletedAt?: string | null;
  folderName?: string | null;
}

export interface UserFolder {
  id: string;
  name: string;
  parentFolderId: string | null;
  createdAt: string;
  isFavorite: boolean;
}

export interface DashboardSummary {
  user: Pick<User, "id" | "name" | "email" | "emailVerified">;
  subscription: {
    plan: string;
    storage: {
      usedBytes: string;
      reservedBytes: string;
      limitBytes: string;
      availableBytes: string;
    };
  };
  overview: {
    documentsCount: number;
    recentActivity: DashboardRecentItem[];
  };
}

export type DashboardRecentItem = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
} & (
  | {
      type: "file";
      mimeType: string;
      sizeBytes: string;
      folderId: string | null;
      folderName: string | null;
    }
  | {
      type: "folder";
      parentFolderId: string | null;
    }
);

export interface AuthSession {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  userAgent?: string | null;
}

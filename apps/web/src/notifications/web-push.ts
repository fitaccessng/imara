import { apiRequest } from "../lib/api";

export interface WebPushStatus {
  providerConfigured: boolean;
  deliveryEnabled: boolean;
  registrationEnabled: boolean;
  webPushRegistrationEnabled: boolean;
  webPushDeliveryEnabled: boolean;
  webPushLimitation: string | null;
  vapidPublicKey: string | null;
  provider: string | null;
  limitation: string | null;
}

export interface RegisteredPushDevice {
  id: string;
  platform: string;
  createdAt: string;
  updatedAt: string;
  deliveryEnabled?: boolean;
}

export function isBrowserPushSupported(): boolean {
  return typeof window !== "undefined"
    && window.isSecureContext
    && "serviceWorker" in navigator
    && "PushManager" in window
    && "Notification" in window;
}

export function decodeVapidPublicKey(value: string): Uint8Array {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}

export async function getRegisteredPushDevices(): Promise<RegisteredPushDevice[]> {
  return apiRequest<RegisteredPushDevice[]>("/notifications/push-devices");
}

export async function registerWebPushSubscription(
  subscription: PushSubscription,
): Promise<RegisteredPushDevice> {
  return apiRequest<RegisteredPushDevice>("/notifications/push-devices", {
    method: "POST",
    body: JSON.stringify({
      platform: "WEB",
      token: JSON.stringify(subscription.toJSON()),
    }),
  });
}

export async function unregisterWebPushDevice(deviceId: string): Promise<void> {
  await apiRequest<void>(`/notifications/push-devices/${encodeURIComponent(deviceId)}`, {
    method: "DELETE",
  });
}

import { useEffect, useState } from "react";
import { AlertCircle, BellRing, CheckCircle2, ShieldCheck } from "lucide-react";
import { useAuth } from "../../auth/AuthProvider";
import { apiRequest } from "../../lib/api";
import { PageShell } from "../PageShell";
import {
  decodeVapidPublicKey,
  getRegisteredPushDevices,
  isBrowserPushSupported,
  registerWebPushSubscription,
  unregisterWebPushDevice,
  type RegisteredPushDevice,
  type WebPushStatus,
} from "../../notifications/web-push";

function storageKey(userId: string): string {
  return `imara:web-push-device:${userId}`;
}

interface SavedPushDevice {
  id: string;
  endpoint: string;
}

function readSavedDevice(userId: string): SavedPushDevice | null {
  try {
    const saved = window.localStorage.getItem(storageKey(userId));
    if (!saved) return null;
    const parsed: unknown = JSON.parse(saved);
    if (
      typeof parsed !== "object"
      || parsed === null
      || !("id" in parsed)
      || typeof parsed.id !== "string"
      || !("endpoint" in parsed)
      || typeof parsed.endpoint !== "string"
    ) return null;
    return { id: parsed.id, endpoint: parsed.endpoint };
  } catch {
    return null;
  }
}

function rememberDevice(userId: string, device: SavedPushDevice | null): void {
  try {
    if (device) window.localStorage.setItem(storageKey(userId), JSON.stringify(device));
    else window.localStorage.removeItem(storageKey(userId));
  } catch {
    // The device registration still works for this page when browser storage is unavailable.
  }
}

export function NotificationPreferencesPage() {
  const { user } = useAuth();
  const [status, setStatus] = useState<WebPushStatus | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadSettings() {
      setLoading(true);
      setError(null);
      try {
        const [pushStatus, devices] = await Promise.all([
          apiRequest<WebPushStatus>("/notifications/push-status"),
          getRegisteredPushDevices(),
        ]);
        if (!active) return;

        setStatus(pushStatus);
        const savedDevice = user ? readSavedDevice(user.id) : null;
        const matchingDevice = devices.find(
          (device: RegisteredPushDevice) => device.id === savedDevice?.id && device.platform === "web",
        );
        const registration = isBrowserPushSupported()
          ? await navigator.serviceWorker.getRegistration()
          : undefined;
        const subscription = registration ? await registration.pushManager.getSubscription() : null;
        if (!active) return;

        if (matchingDevice && subscription && subscription.endpoint === savedDevice?.endpoint) {
          setDeviceId(matchingDevice.id);
          setEnabled(true);
        } else {
          setDeviceId(null);
          setEnabled(false);
          if (savedDevice && !matchingDevice && user) rememberDevice(user.id, null);
        }
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : "Push notification settings could not load.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadSettings();
    return () => {
      active = false;
    };
  }, [user]);

  async function enablePush() {
    if (!user || !status?.vapidPublicKey || !status.webPushRegistrationEnabled) {
      setError("Web push is not configured for this app yet.");
      return;
    }
    if (!isBrowserPushSupported()) {
      setError("This browser cannot receive web push notifications. Use a supported browser over HTTPS.");
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (Notification.permission !== "granted") {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") throw new Error("Allow notifications in your browser to enable web push.");
      }

      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error("The IMARA service worker is not available. Reload the page and try again.");
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeVapidPublicKey(status.vapidPublicKey),
        });
      }

      const device = await registerWebPushSubscription(subscription);
      setDeviceId(device.id);
      setEnabled(true);
      rememberDevice(user.id, { id: device.id, endpoint: subscription.endpoint });
      setMessage(device.deliveryEnabled
        ? "This browser is ready to receive IMARA push notifications."
        : "This browser is registered. Web push delivery is waiting for the API VAPID private key.");
    } catch (enableError) {
      setError(enableError instanceof Error ? enableError.message : "Web push could not be enabled.");
    } finally {
      setBusy(false);
    }
  }

  async function disablePush() {
    if (!user) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (deviceId) await unregisterWebPushDevice(deviceId);
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = registration ? await registration.pushManager.getSubscription() : null;
      if (subscription) await subscription.unsubscribe();
      setDeviceId(null);
      setEnabled(false);
      rememberDevice(user.id, null);
      setMessage("Push notifications are turned off for this browser.");
    } catch (disableError) {
      setError(disableError instanceof Error ? disableError.message : "Web push could not be disabled.");
    } finally {
      setBusy(false);
    }
  }

  const supported = isBrowserPushSupported();
  const buttonDisabled = loading || busy || (!enabled && !status?.webPushRegistrationEnabled);

  return (
    <PageShell
      eyebrow="Account · Notifications"
      title="Notification Preferences"
      description="Choose whether this browser can show IMARA notifications when you are away."
    >
      <div className="web-push-settings">
        <section className="web-push-card" aria-labelledby="web-push-heading">
          <div className="web-push-card-heading">
            <span className="web-push-icon"><BellRing size={21} /></span>
            <div>
              <span className="web-push-kicker">THIS BROWSER</span>
              <h2 id="web-push-heading">Web push notifications</h2>
              <p>Receive announcements even when IMARA is not open in a tab.</p>
            </div>
            <span className={`web-push-state${enabled ? " is-enabled" : ""}`}>
              {enabled ? <><CheckCircle2 size={14} /> Enabled</> : "Off"}
            </span>
          </div>

          <div className="web-push-card-body">
            <p>
              Notifications are linked to your signed-in account on this browser. You can turn them
              off here at any time; browser permission is managed in your device settings.
            </p>
            {!supported && (
              <div className="web-push-notice" role="status">
                <AlertCircle size={17} />
                <span>Web push requires a supported browser and a secure HTTPS connection.</span>
              </div>
            )}
            {status?.webPushRegistrationEnabled && !status.webPushDeliveryEnabled && (
              <div className="web-push-notice" role="status">
                <AlertCircle size={17} />
                <span>{status.webPushLimitation ?? "Web push delivery is not configured on the API."}</span>
              </div>
            )}
            {!status?.webPushRegistrationEnabled && status && (
              <div className="web-push-notice" role="status">
                <AlertCircle size={17} />
                <span>Web push is not configured for this browser yet. Add the VAPID public key to the API configuration.</span>
              </div>
            )}

            {error && (
              <div className="web-push-feedback is-error" role="alert">
                <AlertCircle size={16} />
                <span>{error}</span>
              </div>
            )}
            {message && (
              <div className="web-push-feedback" role="status">
                <CheckCircle2 size={16} />
                <span>{message}</span>
              </div>
            )}

            <div className="web-push-card-footer">
              <span><ShieldCheck size={15} /> Only this browser’s subscription is changed.</span>
              {enabled ? (
                <button className="button button-outline button-small" type="button" disabled={busy} onClick={() => void disablePush()}>
                  {busy ? "Updating…" : "Turn off"}
                </button>
              ) : (
                <button className="button button-green button-small" type="button" disabled={buttonDisabled || !supported} onClick={() => void enablePush()}>
                  {loading ? "Checking…" : busy ? "Enabling…" : "Enable on this browser"}
                </button>
              )}
            </div>
          </div>
        </section>
      </div>
    </PageShell>
  );
}

export default NotificationPreferencesPage;

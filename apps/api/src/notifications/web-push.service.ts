import { Injectable } from '@nestjs/common';
import * as webpush from 'web-push';

export interface WebPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

const ALLOWED_PUSH_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
];

function isAllowedEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return url.protocol === 'https:'
    && !url.port
    && !url.username
    && !url.password
    && (
      ALLOWED_PUSH_HOSTS.includes(url.hostname)
      || url.hostname.endsWith('.notify.windows.com')
    );
}

@Injectable()
export class WebPushService {
  get publicKey(): string | null {
    return process.env.VAPID_PUBLIC_KEY?.trim() || null;
  }

  isConfigured(): boolean {
    return Boolean(this.publicKey && process.env.VAPID_PRIVATE_KEY?.trim());
  }

  status() {
    const configured = this.isConfigured();
    const publicKey = this.publicKey;
    return {
      providerConfigured: configured,
      deliveryEnabled: configured,
      registrationEnabled: Boolean(publicKey),
      publicKey,
      provider: configured ? 'Web Push (VAPID)' : null,
      limitation: configured
        ? null
        : publicKey
          ? 'Web Push subscriptions can be registered, but delivery is unavailable until VAPID_PRIVATE_KEY is configured on the API.'
          : 'Web Push is unavailable until VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are configured on the API.',
    };
  }

  async send(token: string, title: string, body: string): Promise<void> {
    if (!this.isConfigured()) throw new Error('WEB_PUSH_NOT_CONFIGURED');
    let subscription: unknown;
    try {
      subscription = JSON.parse(token) as unknown;
    } catch {
      throw new Error('Invalid web push subscription');
    }
    if (
      typeof subscription !== 'object'
      || subscription === null
      || !('endpoint' in subscription)
      || typeof subscription.endpoint !== 'string'
      || !isAllowedEndpoint(subscription.endpoint)
      || !('keys' in subscription)
      || typeof subscription.keys !== 'object'
      || subscription.keys === null
      || !('p256dh' in subscription.keys)
      || typeof subscription.keys.p256dh !== 'string'
      || !('auth' in subscription.keys)
      || typeof subscription.keys.auth !== 'string'
    ) {
      throw new Error('Invalid web push subscription');
    }
    const validSubscription: WebPushSubscription = {
      endpoint: subscription.endpoint,
      keys: {
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
      },
    };

    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT?.trim() || 'mailto:support@useimara.space',
      this.publicKey!,
      process.env.VAPID_PRIVATE_KEY!.trim(),
    );

    await webpush.sendNotification(validSubscription, JSON.stringify({
      title,
      body,
      icon: '/images/imara-symbol.png',
      badge: '/images/imara-symbol.png',
      url: '/notifications',
    }), { TTL: 60 * 60, urgency: 'normal' });
  }
}

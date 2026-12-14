import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { applicationDefault, cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getMessaging, type Messaging } from 'firebase-admin/messaging';

@Injectable()
export class FirebasePushService {
  private readonly logger = new Logger(FirebasePushService.name);
  private messaging?: Messaging;

  constructor(private readonly config: ConfigService) {
    this.initialize();
  }

  get configured(): boolean {
    return Boolean(this.messaging);
  }

  private initialize(): void {
    const serviceAccountJson = this.config.get<string>('FIREBASE_SERVICE_ACCOUNT_JSON')?.trim();
    const applicationCredentials = this.config.get<string>('GOOGLE_APPLICATION_CREDENTIALS')?.trim();
    if (!serviceAccountJson && !applicationCredentials) return;

    try {
      if (!getApps().length) {
        if (serviceAccountJson) {
          const credential = JSON.parse(serviceAccountJson) as ServiceAccount;
          initializeApp({ credential: cert(credential) });
        } else {
          initializeApp({ credential: applicationDefault() });
        }
      }
      this.messaging = getMessaging();
      this.logger.log('Firebase Cloud Messaging configured');
    } catch (error) {
      this.logger.error(`Firebase Cloud Messaging configuration failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }

  async sendToToken(token: string, title: string, body: string, data: Record<string, string> = {}) {
    if (!this.messaging) throw new Error('FIREBASE_PUSH_NOT_CONFIGURED');
    return this.messaging.send({
      token,
      notification: { title, body },
      data,
      android: { priority: 'high', notification: { channelId: 'imara_activity', clickAction: 'OPEN_ACTIVITY' } },
    });
  }

  async sendToTokens(tokens: string[], title: string, body: string, data: Record<string, string> = {}) {
    if (!this.messaging) throw new Error('FIREBASE_PUSH_NOT_CONFIGURED');
    if (!tokens.length) return { successCount: 0, failureCount: 0, responses: [] };
    return this.messaging.sendEachForMulticast({
      tokens,
      notification: { title, body },
      data,
      android: { priority: 'high', notification: { channelId: 'imara_activity', clickAction: 'OPEN_ACTIVITY' } },
    });
  }
}

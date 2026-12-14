jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: unknown) => target,
}));
jest.mock('web-push', () => ({
  sendNotification: jest.fn().mockResolvedValue(undefined),
  setVapidDetails: jest.fn(),
}));

import * as webpush from 'web-push';
import { WebPushService } from './web-push.service';

describe('WebPushService', () => {
  const originalPublicKey = process.env.VAPID_PUBLIC_KEY;
  const originalPrivateKey = process.env.VAPID_PRIVATE_KEY;
  const originalSubject = process.env.VAPID_SUBJECT;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.VAPID_PUBLIC_KEY = 'public-key';
    process.env.VAPID_PRIVATE_KEY = 'private-key';
    delete process.env.VAPID_SUBJECT;
  });

  afterAll(() => {
    if (originalPublicKey === undefined) delete process.env.VAPID_PUBLIC_KEY;
    else process.env.VAPID_PUBLIC_KEY = originalPublicKey;
    if (originalPrivateKey === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = originalPrivateKey;
    if (originalSubject === undefined) delete process.env.VAPID_SUBJECT;
    else process.env.VAPID_SUBJECT = originalSubject;
  });

  it('sends only to approved HTTPS push-service endpoints', async () => {
    const service = new WebPushService();
    const subscription = JSON.stringify({
      endpoint: 'https://fcm.googleapis.com/fcm/send/subscription-id',
      keys: { p256dh: 'public-encryption-key', auth: 'auth-secret' },
    });

    await service.send(subscription, 'Update', 'Announcement body');

    expect(webpush.setVapidDetails).toHaveBeenCalledWith(
      'mailto:support@useimara.space',
      'public-key',
      'private-key',
    );
    expect(webpush.sendNotification).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'https://fcm.googleapis.com/fcm/send/subscription-id' }),
      expect.stringContaining('"title":"Update"'),
      { TTL: 60 * 60, urgency: 'normal' },
    );
  });

  it('rejects untrusted subscription endpoints before making an outbound request', async () => {
    const service = new WebPushService();
    const subscription = JSON.stringify({
      endpoint: 'https://127.0.0.1/admin',
      keys: { p256dh: 'key', auth: 'secret' },
    });

    await expect(service.send(subscription, 'Update', 'Announcement body'))
      .rejects.toThrow('Invalid web push subscription');
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });
});

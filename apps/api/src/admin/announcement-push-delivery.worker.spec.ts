jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: unknown) => target,
  Logger: class Logger {
    error = jest.fn();
    warn = jest.fn();
  },
  Optional: () => () => undefined,
}));
jest.mock('../notifications/firebase-push.service', () => ({ FirebasePushService: class FirebasePushService {} }));
jest.mock('../notifications/web-push.service', () => ({ WebPushService: class WebPushService {} }));

import { PrismaService } from '../prisma/prisma.service';
import { FirebasePushService } from '../notifications/firebase-push.service';
import { WebPushService } from '../notifications/web-push.service';
import { AnnouncementPushDeliveryWorker } from './announcement-push-delivery.worker';

describe('AnnouncementPushDeliveryWorker', () => {
  const prisma = {
    platformAnnouncementDelivery: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    devicePushToken: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  };
  const firebasePush = {
    configured: false as boolean,
    sendToToken: jest.fn(),
  };
  const webPush = {
    isConfigured: jest.fn(),
    send: jest.fn(),
  };
  let worker: AnnouncementPushDeliveryWorker;

  beforeEach(() => {
    jest.clearAllMocks();
    worker = new AnnouncementPushDeliveryWorker(
      prisma as unknown as PrismaService,
      firebasePush as unknown as FirebasePushService,
      webPush as unknown as WebPushService,
    );
    prisma.platformAnnouncementDelivery.findMany.mockResolvedValue([{
      id: 'delivery-id',
      userId: 'user-id',
      announcement: { title: 'Update', body: 'A new feature is available' },
    }]);
    prisma.platformAnnouncementDelivery.updateMany.mockResolvedValue({ count: 1 });
    prisma.devicePushToken.findMany.mockResolvedValue([{
      id: 'device-id',
      platform: 'web',
      token: '{"endpoint":"https://fcm.googleapis.com/send/test","keys":{"p256dh":"key","auth":"secret"}}',
    }]);
    prisma.platformAnnouncementDelivery.update.mockResolvedValue({});
    prisma.devicePushToken.deleteMany.mockResolvedValue({ count: 1 });
    webPush.isConfigured.mockReturnValue(true);
    webPush.send.mockResolvedValue(undefined);
  });

  it('sends web push and marks the owned delivery as sent', async () => {
    await worker.processPending();

    expect(webPush.send).toHaveBeenCalledWith(
      expect.stringContaining('"endpoint":"https://fcm.googleapis.com/send/test"'),
      'Update',
      'A new feature is available',
    );
    expect(prisma.platformAnnouncementDelivery.update).toHaveBeenCalledWith({
      where: { id: 'delivery-id' },
      data: {
        pushStatus: 'SENT',
        pushSentAt: expect.any(Date),
        pushLastError: null,
      },
    });
  });

  it('continues delivering native device tokens through Firebase', async () => {
    firebasePush.configured = true;
    prisma.devicePushToken.findMany.mockResolvedValue([{
      id: 'device-id',
      platform: 'android',
      token: 'firebase-device-token',
    }]);
    firebasePush.sendToToken.mockResolvedValue('message-id');

    await worker.processPending();

    expect(firebasePush.sendToToken).toHaveBeenCalledWith(
      'firebase-device-token',
      'Update',
      'A new feature is available',
    );
    expect(prisma.platformAnnouncementDelivery.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ pushStatus: 'SENT' }),
    }));
  });

  it('marks a delivery as failed when there are no registered devices', async () => {
    prisma.devicePushToken.findMany.mockResolvedValue([]);

    await worker.processPending();

    expect(prisma.platformAnnouncementDelivery.update).toHaveBeenCalledWith({
      where: { id: 'delivery-id' },
      data: {
        pushStatus: 'FAILED',
        pushLastError: 'No push subscriptions are registered',
      },
    });
  });

  it('removes expired web subscriptions after the push service rejects them', async () => {
    webPush.send.mockRejectedValue({ statusCode: 410 });

    await worker.processPending();

    expect(prisma.devicePushToken.deleteMany).toHaveBeenCalledWith({ where: { id: 'device-id' } });
    expect(prisma.platformAnnouncementDelivery.update).toHaveBeenCalledWith({
      where: { id: 'delivery-id' },
      data: {
        pushStatus: 'FAILED',
        pushLastError: 'Push delivery failed',
      },
    });
  });
});

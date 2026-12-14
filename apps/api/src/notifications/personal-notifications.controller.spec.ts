jest.mock('@nestjs/common', () => {
  class NotFoundException extends Error {}
  class ConflictException extends Error {}
  const classDecorator = () => (target: unknown) => target;
  const methodDecorator = () => () => undefined;
  const parameterDecorator = () => () => undefined;
  return {
    Body: parameterDecorator,
    ConflictException,
    Controller: classDecorator,
    Delete: methodDecorator,
    Get: methodDecorator,
    HttpCode: methodDecorator,
    HttpStatus: { OK: 200, NO_CONTENT: 204 },
    Injectable: () => (target: unknown) => target,
    NotFoundException,
    Param: parameterDecorator,
    ParseUUIDPipe: class {},
    Post: methodDecorator,
    Req: parameterDecorator,
    UseGuards: classDecorator,
  };
});
jest.mock('../auth/session.guard', () => ({ SessionGuard: class SessionGuard {} }));
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class PrismaService {} }));
jest.mock('./firebase-push.service', () => ({ FirebasePushService: class FirebasePushService {} }));
jest.mock('./web-push.service', () => ({ WebPushService: class WebPushService {} }));

import { ConflictException, NotFoundException } from '@nestjs/common';
import { AuthenticatedRequest } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { AnnouncementsController } from './announcements.controller';
import { PushDevicePlatform } from './notifications.dto';
import { PersonalNotificationsController } from './personal-notifications.controller';

const request = (userId = 'user-id') => ({
  auth: { userId, sessionId: 'session-id', tokenHash: 'token-hash' },
}) as AuthenticatedRequest;

describe('PersonalNotificationsController', () => {
  const prisma = {
    notification: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
      findFirst: jest.fn(),
    },
    platformAnnouncementDelivery: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
      findFirst: jest.fn(),
    },
    devicePushToken: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      deleteMany: jest.fn(),
    },
  };
  let controller: PersonalNotificationsController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new PersonalNotificationsController(
      prisma as unknown as PrismaService,
      { configured: false } as never,
      {
        status: () => ({
          providerConfigured: false,
          deliveryEnabled: false,
          registrationEnabled: false,
          publicKey: null,
          provider: null,
          limitation: 'VAPID is not configured',
        }),
        isConfigured: () => false,
      } as never,
    );
  });

  describe('AnnouncementsController', () => {
    const prisma = {
      platformAnnouncementDelivery: {
        findMany: jest.fn(),
        updateMany: jest.fn(),
        findFirst: jest.fn(),
      },
    };
    let controller: AnnouncementsController;

    beforeEach(() => {
      jest.clearAllMocks();
      controller = new AnnouncementsController(prisma as unknown as PrismaService);
    });

    it('lists only announcements delivered to the signed-in user and includes their read state', async () => {
      const createdAt = new Date();
      const readAt = new Date(createdAt.getTime() + 1000);
      prisma.platformAnnouncementDelivery.findMany.mockResolvedValue([{
        id: 'delivery-id',
        announcementId: 'announcement-id',
        inAppReadAt: readAt,
        dismissedAt: null,
        createdAt,
        announcement: {
          title: 'Release update',
          body: 'A new release is available',
          audience: 'PRO',
          target: 'AUDIENCE',
          signupWindowMinutes: null,
        },
      }]);

      await expect(controller.list(request())).resolves.toEqual([{
        id: 'delivery-id',
        announcementId: 'announcement-id',
        title: 'Release update',
        body: 'A new release is available',
        audience: 'PRO',
        target: 'AUDIENCE',
        signupWindowMinutes: null,
        createdAt,
        readAt,
        dismissedAt: null,
      }]);
      expect(prisma.platformAnnouncementDelivery.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: {
          userId: 'user-id',
          dismissedAt: null,
          announcement: { archivedAt: null },
        },
      }));
    });

    it('tracks read state only on the current user’s announcement delivery', async () => {
      prisma.platformAnnouncementDelivery.updateMany.mockResolvedValue({ count: 1 });

      await expect(controller.markRead(request(), 'delivery-id')).resolves.toEqual({
        id: 'delivery-id',
        read: true,
      });
      expect(prisma.platformAnnouncementDelivery.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'delivery-id', userId: 'user-id', inAppReadAt: null },
        data: { inAppReadAt: expect.any(Date) },
      }));
    });
  });

  it('combines personal notifications with active admin announcements in the feed', async () => {
    const now = new Date();
    prisma.notification.findMany.mockResolvedValue([{
      id: 'notice-id',
      type: 'SYSTEM',
      message: 'A personal update',
      createdAt: new Date(now.getTime() - 1000),
    }]);
    prisma.platformAnnouncementDelivery.findMany.mockResolvedValue([{
      id: 'delivery-id',
      announcementId: 'announcement-id',
      inAppReadAt: null,
      dismissedAt: null,
      createdAt: now,
      announcement: { title: 'Update', body: 'Announcement body', audience: 'ALL' },
    }]);

    await expect(controller.list(request())).resolves.toEqual([
      expect.objectContaining({
        id: 'delivery-id',
        type: 'PLATFORM_ANNOUNCEMENT',
        title: 'Update',
        message: 'Announcement body',
        readAt: null,
      }),
      expect.objectContaining({ id: 'notice-id', type: 'SYSTEM' }),
    ]);
    expect(prisma.platformAnnouncementDelivery.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 'user-id', dismissedAt: null, announcement: { archivedAt: null } },
    }));
  });

  it('marks an owned platform announcement as read', async () => {
    prisma.notification.updateMany.mockResolvedValue({ count: 0 });
    prisma.platformAnnouncementDelivery.updateMany.mockResolvedValue({ count: 1 });

    await expect(controller.markRead(request(), 'delivery-id')).resolves.toEqual({
      id: 'delivery-id',
      read: true,
    });
    expect(prisma.platformAnnouncementDelivery.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'delivery-id', userId: 'user-id', inAppReadAt: null },
      data: { inAppReadAt: expect.any(Date) },
    }));
  });

  it('does not disclose or dismiss another user’s notification', async () => {
    prisma.notification.updateMany.mockResolvedValue({ count: 0 });
    prisma.platformAnnouncementDelivery.updateMany.mockResolvedValue({ count: 0 });
    prisma.notification.findFirst.mockResolvedValue(null);
    prisma.platformAnnouncementDelivery.findFirst.mockResolvedValue(null);

    await expect(controller.dismiss(request('user-id'), 'private-id')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.platformAnnouncementDelivery.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'private-id', userId: 'user-id', dismissedAt: null },
    }));
  });

  it('registers a device token without returning the token itself', async () => {
    const createdAt = new Date();
    prisma.devicePushToken.findUnique.mockResolvedValue(null);
    prisma.devicePushToken.create.mockResolvedValue({
      id: 'device-id',
      platform: 'ios',
      createdAt,
      updatedAt: createdAt,
    });

    const response = await controller.registerPushDevice(request(), {
      platform: PushDevicePlatform.IOS,
      token: 'push-token-value',
    });
    expect(response).toEqual({
      id: 'device-id',
      platform: 'ios',
      createdAt,
      updatedAt: createdAt,
      deliveryEnabled: false,
    });
    expect(response).not.toHaveProperty('token');
    expect(prisma.devicePushToken.create).toHaveBeenCalledWith({
      data: { userId: 'user-id', platform: 'ios', token: 'push-token-value' },
      select: { id: true, platform: true, createdAt: true, updatedAt: true },
    });
  });

  it('prevents a token registered to another account from being claimed', async () => {
    prisma.devicePushToken.findUnique.mockResolvedValue({ id: 'device-id', userId: 'another-user' });

    await expect(controller.registerPushDevice(request(), {
      platform: PushDevicePlatform.ANDROID,
      token: 'push-token-value',
    })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.devicePushToken.update).not.toHaveBeenCalled();
  });

  it('reports the missing push provider explicitly', () => {
    expect(controller.pushStatus()).toMatchObject({
      providerConfigured: false,
      deliveryEnabled: false,
      registrationEnabled: true,
      webPushRegistrationEnabled: false,
      vapidPublicKey: null,
    });
  });

  it('lists only the signed-in user’s push devices without exposing their tokens', async () => {
    prisma.devicePushToken.findMany.mockResolvedValue([{
      id: 'device-id',
      platform: 'web',
      createdAt: new Date(),
      updatedAt: new Date(),
    }]);

    await controller.listPushDevices(request());
    expect(prisma.devicePushToken.findMany).toHaveBeenCalledWith({
      where: { userId: 'user-id' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, platform: true, createdAt: true, updatedAt: true },
    });
  });

  it('unregisters only a token owned by the authenticated user', async () => {
    prisma.devicePushToken.deleteMany.mockResolvedValue({ count: 0 });
    await expect(controller.unregisterPushDevice(request(), 'device-id')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.devicePushToken.deleteMany).toHaveBeenCalledWith({
      where: { id: 'device-id', userId: 'user-id' },
    });
  });
});

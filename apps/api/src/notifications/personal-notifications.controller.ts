import {
  Body, ConflictException, Controller, Delete, Get, HttpCode, HttpStatus, NotFoundException, Param,
  ParseUUIDPipe, Post, Req, UseGuards,
} from '@nestjs/common';
import { AuthenticatedRequest } from '../auth/auth.types';
import { SessionGuard } from '../auth/session.guard';
import { PrismaService } from '../prisma/prisma.service';
import { RegisterPushDeviceDto } from './notifications.dto';
import { FirebasePushService } from './firebase-push.service';
import { WebPushService } from './web-push.service';

@Controller('notifications')
@UseGuards(SessionGuard)
export class PersonalNotificationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly firebasePush: FirebasePushService,
    private readonly webPush: WebPushService,
  ) {}

  @Get()
  async list(@Req() req: AuthenticatedRequest) {
    const userId = req.auth.userId;
    const [notifications, announcementDeliveries] = await Promise.all([
      this.prisma.notification.findMany({
        where: { userId, workspaceId: null, dismissedAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
      }),
      this.prisma.platformAnnouncementDelivery.findMany({
        where: {
          userId,
          dismissedAt: null,
          announcement: { archivedAt: null },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
        select: {
          id: true,
          announcementId: true,
          inAppReadAt: true,
          dismissedAt: true,
          createdAt: true,
          announcement: {
            select: { title: true, body: true, audience: true },
          },
        },
      }),
    ]);

    const feed = [
      ...notifications,
      ...announcementDeliveries.map((delivery) => ({
        id: delivery.id,
        workspaceId: null,
        userId,
        type: 'PLATFORM_ANNOUNCEMENT',
        title: delivery.announcement.title,
        message: delivery.announcement.body,
        metadata: {
          announcementId: delivery.announcementId,
          audience: delivery.announcement.audience,
        },
        sourceKey: `platform-announcement:${delivery.announcementId}:${userId}`,
        readAt: delivery.inAppReadAt,
        dismissedAt: delivery.dismissedAt,
        createdAt: delivery.createdAt,
      })),
    ];

    return feed
      .sort((left, right) => (
        right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id)
      ))
      .slice(0, 100);
  }

  @Post(':notificationId/read')
  @HttpCode(HttpStatus.OK)
  async markRead(
    @Req() req: AuthenticatedRequest,
    @Param('notificationId', ParseUUIDPipe) notificationId: string,
  ) {
    const userId = req.auth.userId;
    const readAt = new Date();
    const [notification, announcement] = await Promise.all([
      this.prisma.notification.updateMany({
        where: { id: notificationId, userId, workspaceId: null, readAt: null },
        data: { readAt },
      }),
      this.prisma.platformAnnouncementDelivery.updateMany({
        where: { id: notificationId, userId, inAppReadAt: null },
        data: { inAppReadAt: readAt },
      }),
    ]);
    if (!notification.count && !announcement.count) {
      const [notificationExists, announcementExists] = await Promise.all([
        this.prisma.notification.findFirst({
          where: { id: notificationId, userId, workspaceId: null },
          select: { id: true },
        }),
        this.prisma.platformAnnouncementDelivery.findFirst({
          where: { id: notificationId, userId },
          select: { id: true },
        }),
      ]);
      if (!notificationExists && !announcementExists) throw new NotFoundException('Notification not found');
    }
    return { id: notificationId, read: true };
  }

  @Post(':notificationId/dismiss')
  @HttpCode(HttpStatus.OK)
  async dismiss(
    @Req() req: AuthenticatedRequest,
    @Param('notificationId', ParseUUIDPipe) notificationId: string,
  ) {
    const userId = req.auth.userId;
    const dismissedAt = new Date();
    const [notification, announcement] = await Promise.all([
      this.prisma.notification.updateMany({
        where: { id: notificationId, userId, workspaceId: null, dismissedAt: null },
        data: { dismissedAt },
      }),
      this.prisma.platformAnnouncementDelivery.updateMany({
        where: { id: notificationId, userId, dismissedAt: null },
        data: { dismissedAt },
      }),
    ]);
    if (!notification.count && !announcement.count) {
      const [notificationExists, announcementExists] = await Promise.all([
        this.prisma.notification.findFirst({
          where: { id: notificationId, userId, workspaceId: null },
          select: { id: true },
        }),
        this.prisma.platformAnnouncementDelivery.findFirst({
          where: { id: notificationId, userId },
          select: { id: true },
        }),
      ]);
      if (!notificationExists && !announcementExists) throw new NotFoundException('Notification not found');
    }
    return { id: notificationId, dismissed: true };
  }

  @Get('push-status')
  pushStatus() {
    const webPushStatus = this.webPush.status();
    const providers = [
      this.firebasePush.configured ? 'Firebase Cloud Messaging' : null,
      webPushStatus.providerConfigured ? webPushStatus.provider : null,
    ].filter((provider): provider is string => provider !== null);
    const providerConfigured = providers.length > 0;
    return {
      providerConfigured,
      deliveryEnabled: providerConfigured,
      registrationEnabled: true,
      webPushRegistrationEnabled: webPushStatus.registrationEnabled,
      webPushDeliveryEnabled: webPushStatus.deliveryEnabled,
      webPushLimitation: webPushStatus.limitation,
      vapidPublicKey: webPushStatus.publicKey,
      provider: providers.length ? providers.join(' + ') : null,
      limitation: providerConfigured
        ? null
        : webPushStatus.limitation,
    };
  }

  @Get('push-devices')
  async listPushDevices(@Req() req: AuthenticatedRequest) {
    return this.prisma.devicePushToken.findMany({
      where: { userId: req.auth.userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, platform: true, createdAt: true, updatedAt: true },
    });
  }

  @Post('push-devices')
  async registerPushDevice(
    @Req() req: AuthenticatedRequest,
    @Body() dto: RegisterPushDeviceDto,
  ) {
    const userId = req.auth.userId;
    const existing = await this.prisma.devicePushToken.findUnique({
      where: { token: dto.token },
      select: { id: true, userId: true },
    });

    if (existing && existing.userId !== userId) {
      throw new ConflictException('This device token is already registered to another account');
    }

    if (existing) {
      const device = await this.prisma.devicePushToken.update({
        where: { id: existing.id },
        data: { platform: dto.platform.toLowerCase() },
        select: { id: true, platform: true, createdAt: true, updatedAt: true },
      });
      return { ...device, deliveryEnabled: this.isPlatformDeliveryEnabled(dto.platform) };
    }

    try {
      const device = await this.prisma.devicePushToken.create({
        data: { userId, platform: dto.platform.toLowerCase(), token: dto.token },
        select: { id: true, platform: true, createdAt: true, updatedAt: true },
      });
      return { ...device, deliveryEnabled: this.isPlatformDeliveryEnabled(dto.platform) };
    } catch (error) {
      if (
        typeof error !== 'object'
        || error === null
        || !('code' in error)
        || error.code !== 'P2002'
      ) {
        throw error;
      }

      const racedDevice = await this.prisma.devicePushToken.findUnique({
        where: { token: dto.token },
        select: { id: true, userId: true },
      });
      if (!racedDevice || racedDevice.userId !== userId) {
        throw new ConflictException('This device token is already registered to another account');
      }
      const device = await this.prisma.devicePushToken.update({
        where: { id: racedDevice.id },
        data: { platform: dto.platform.toLowerCase() },
        select: { id: true, platform: true, createdAt: true, updatedAt: true },
      });
      return { ...device, deliveryEnabled: this.isPlatformDeliveryEnabled(dto.platform) };
    }
  }

  @Delete('push-devices/:deviceId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unregisterPushDevice(
    @Req() req: AuthenticatedRequest,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
  ): Promise<void> {
    const result = await this.prisma.devicePushToken.deleteMany({
      where: { id: deviceId, userId: req.auth.userId },
    });
    if (!result.count) throw new NotFoundException('Push device not found');
  }

  private isPlatformDeliveryEnabled(platform: RegisterPushDeviceDto['platform']): boolean {
    return platform === 'WEB' ? this.webPush.isConfigured() : this.firebasePush.configured;
  }
}

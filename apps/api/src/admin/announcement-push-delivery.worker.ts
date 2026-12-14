import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { PlatformAnnouncementPushStatus } from '@prisma/client';
import { FirebasePushService } from '../notifications/firebase-push.service';
import { WebPushService } from '../notifications/web-push.service';
import { PrismaService } from '../prisma/prisma.service';

const BATCH_SIZE = 25;
const STALE_DELIVERY_MS = 15 * 60 * 1000;

interface PushDevice {
  id: string;
  platform: string;
  token: string;
}

@Injectable()
export class AnnouncementPushDeliveryWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AnnouncementPushDeliveryWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly firebasePush?: FirebasePushService,
    @Optional() private readonly webPush?: WebPushService,
  ) {}

  onModuleInit(): void {
    const intervalMs = Number(process.env.ANNOUNCEMENT_DELIVERY_INTERVAL_MS ?? 5000);
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000) {
      throw new Error('ANNOUNCEMENT_DELIVERY_INTERVAL_MS must be an integer of at least 1000');
    }
    this.timer = setInterval(() => {
      void this.processPending().catch((error: unknown) => {
        this.logger.error(
          `Announcement push delivery batch failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      });
    }, intervalMs);
    this.timer.unref();
    void this.processPending().catch((error: unknown) => {
      this.logger.error(
        `Announcement push delivery batch failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    });
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async processPending(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.requeueStaleDeliveries();
      const deliveries = await this.prisma.platformAnnouncementDelivery.findMany({
        where: { pushStatus: PlatformAnnouncementPushStatus.PENDING },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: BATCH_SIZE,
        select: {
          id: true,
          userId: true,
          announcement: { select: { title: true, body: true } },
        },
      });

      for (const delivery of deliveries) {
        const claimed = await this.prisma.platformAnnouncementDelivery.updateMany({
          where: {
            id: delivery.id,
            pushStatus: PlatformAnnouncementPushStatus.PENDING,
          },
          data: {
            pushStatus: PlatformAnnouncementPushStatus.SENDING,
            pushAttempts: { increment: 1 },
          },
        });
        if (!claimed.count) continue;

        try {
          const devices = await this.prisma.devicePushToken.findMany({
            where: { userId: delivery.userId, platform: { in: ['web', 'ios', 'android'] } },
            select: { id: true, platform: true, token: true },
          });
          if (!devices.length) throw new Error('NO_PUSH_SUBSCRIPTIONS');

          const results = await Promise.allSettled(
            devices.map((device: PushDevice) => this.sendToDevice(
              device,
              delivery.announcement.title,
              delivery.announcement.body,
            )),
          );
          const successCount = results.filter((result) => result.status === 'fulfilled').length;
          const failures = results.filter(
            (result): result is PromiseRejectedResult => result.status === 'rejected',
          );

          for (const [index, result] of results.entries()) {
            if (result.status === 'rejected' && this.isExpiredToken(devices[index].platform, result.reason)) {
              await this.prisma.devicePushToken.deleteMany({ where: { id: devices[index].id } });
            }
          }

          if (!successCount) throw new Error('PUSH_DELIVERY_FAILED');
          await this.prisma.platformAnnouncementDelivery.update({
            where: { id: delivery.id },
            data: {
              pushStatus: PlatformAnnouncementPushStatus.SENT,
              pushSentAt: new Date(),
              pushLastError: failures.length ? `Delivery failed for ${failures.length} device(s)` : null,
            },
          });
        } catch (error) {
          const errorMessage = error instanceof Error && error.message === 'NO_PUSH_SUBSCRIPTIONS'
            ? 'No push subscriptions are registered'
            : 'Push delivery failed';
          await this.prisma.platformAnnouncementDelivery.update({
            where: { id: delivery.id },
            data: {
              pushStatus: PlatformAnnouncementPushStatus.FAILED,
              pushLastError: errorMessage,
            },
          });
          this.logger.warn(`Announcement push delivery failed for record ${delivery.id}`);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async sendToDevice(device: PushDevice, title: string, body: string): Promise<void> {
    if (device.platform === 'web') {
      if (!this.webPush?.isConfigured()) throw new Error('WEB_PUSH_NOT_CONFIGURED');
      await this.webPush.send(device.token, title, body);
      return;
    }
    if (!this.firebasePush?.configured) throw new Error('FIREBASE_PUSH_NOT_CONFIGURED');
    await this.firebasePush.sendToToken(device.token, title, body);
  }

  private isExpiredToken(platform: string, error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false;
    if (platform === 'web' && 'statusCode' in error) {
      return error.statusCode === 404 || error.statusCode === 410;
    }
    if ('code' in error) {
      return error.code === 'messaging/registration-token-not-registered'
        || error.code === 'messaging/invalid-registration-token';
    }
    return false;
  }

  private async requeueStaleDeliveries(): Promise<void> {
    const staleBefore = new Date(Date.now() - STALE_DELIVERY_MS);
    await this.prisma.platformAnnouncementDelivery.updateMany({
      where: {
        pushStatus: PlatformAnnouncementPushStatus.SENDING,
        updatedAt: { lt: staleBefore },
      },
      data: {
        pushStatus: PlatformAnnouncementPushStatus.PENDING,
        pushLastError: 'A prior delivery attempt did not finish',
      },
    });
  }
}

import {
  Controller, Get, HttpCode, HttpStatus, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards,
} from '@nestjs/common';
import { AuthenticatedRequest } from '../auth/auth.types';
import { SessionGuard } from '../auth/session.guard';
import { PrismaService } from '../prisma/prisma.service';

@Controller('announcements')
@UseGuards(SessionGuard)
export class AnnouncementsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Req() req: AuthenticatedRequest) {
    const deliveries = await this.prisma.platformAnnouncementDelivery.findMany({
      where: {
        userId: req.auth.userId,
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
          select: {
            title: true,
            body: true,
            audience: true,
            target: true,
            signupWindowMinutes: true,
          },
        },
      },
    });

    return deliveries.map((delivery) => ({
      id: delivery.id,
      announcementId: delivery.announcementId,
      title: delivery.announcement.title,
      body: delivery.announcement.body,
      audience: delivery.announcement.audience,
      target: delivery.announcement.target,
      signupWindowMinutes: delivery.announcement.signupWindowMinutes,
      createdAt: delivery.createdAt,
      readAt: delivery.inAppReadAt,
      dismissedAt: delivery.dismissedAt,
    }));
  }

  @Post(':deliveryId/read')
  @HttpCode(HttpStatus.OK)
  async markRead(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId', ParseUUIDPipe) deliveryId: string,
  ) {
    const readAt = new Date();
    const updated = await this.prisma.platformAnnouncementDelivery.updateMany({
      where: { id: deliveryId, userId: req.auth.userId, inAppReadAt: null },
      data: { inAppReadAt: readAt },
    });
    if (!updated.count) {
      const exists = await this.prisma.platformAnnouncementDelivery.findFirst({
        where: { id: deliveryId, userId: req.auth.userId },
        select: { id: true },
      });
      if (!exists) throw new NotFoundException('Announcement not found');
    }
    return { id: deliveryId, read: true };
  }

  @Post(':deliveryId/dismiss')
  @HttpCode(HttpStatus.OK)
  async dismiss(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId', ParseUUIDPipe) deliveryId: string,
  ) {
    const dismissedAt = new Date();
    const updated = await this.prisma.platformAnnouncementDelivery.updateMany({
      where: { id: deliveryId, userId: req.auth.userId, dismissedAt: null },
      data: { dismissedAt },
    });
    if (!updated.count) {
      const exists = await this.prisma.platformAnnouncementDelivery.findFirst({
        where: { id: deliveryId, userId: req.auth.userId },
        select: { id: true },
      });
      if (!exists) throw new NotFoundException('Announcement not found');
    }
    return { id: deliveryId, dismissed: true };
  }
}

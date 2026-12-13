import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  ApprovalRequestStatus,
  PersonalTaskStatus,
  PlatformAnnouncementEmailStatus,
  Prisma,
  ReminderDeliveryStatus,
  ReminderRecurrence,
  SignatureRequestStatus,
  SignatureSignerStatus,
  TaskEmailReminderStatus,
  WorkspaceTaskStatus,
} from '@prisma/client';
import { MailerService } from '../auth/mailer.service';
import { PrismaService } from '../prisma/prisma.service';

const BATCH_SIZE = 25;
const STALE_DELIVERY_MS = 15 * 60 * 1000;
const TASK_EMAIL_REMINDER_LEAD_MS = 15 * 60 * 1000;
const TASK_EMAIL_REMINDER_RETRY_MS = 30 * 1000;
const TASK_EMAIL_REMINDER_MAX_ATTEMPTS = 5;
const OPEN_APPROVAL_STATUSES = [
  ApprovalRequestStatus.IN_PROGRESS,
  ApprovalRequestStatus.CHANGES_REQUESTED,
];

type ReminderLinkState = {
  approvalRequestId: string | null;
  signatureSignerId: string | null;
};

function eligibleReminderLinks(reminder: ReminderLinkState): Prisma.ReminderWhereInput {
  return {
    ...(reminder.approvalRequestId
      ? { approvalRequest: { is: { status: { in: OPEN_APPROVAL_STATUSES } } } }
      : {}),
    ...(reminder.signatureSignerId
      ? {
        signatureSigner: {
          is: {
            status: SignatureSignerStatus.PENDING,
            request: { is: { status: SignatureRequestStatus.PENDING } },
          },
        },
      }
      : {}),
  };
}

function invalidReminderLinks(reminder: ReminderLinkState): Prisma.ReminderWhereInput[] {
  return [
    ...(reminder.approvalRequestId
      ? [{ approvalRequest: { isNot: { status: { in: OPEN_APPROVAL_STATUSES } } } }]
      : []),
    ...(reminder.signatureSignerId
      ? [{
        signatureSigner: {
          isNot: {
            status: SignatureSignerStatus.PENDING,
            request: { is: { status: SignatureRequestStatus.PENDING } },
          },
        },
      }]
      : []),
  ];
}

function nextOccurrence(date: Date, recurrence: ReminderRecurrence, from: Date): Date | null {
  if (recurrence === ReminderRecurrence.ONCE) return null;
  const next = new Date(date);
  if (recurrence === ReminderRecurrence.DAILY) next.setUTCDate(next.getUTCDate() + 1);
  if (recurrence === ReminderRecurrence.WEEKLY) next.setUTCDate(next.getUTCDate() + 7);
  if (recurrence === ReminderRecurrence.MONTHLY) {
    const day = next.getUTCDate();
    next.setUTCDate(1);
    next.setUTCMonth(next.getUTCMonth() + 1);
    next.setUTCDate(Math.min(day, new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate()));
  }
  while (next <= from) {
    if (recurrence === ReminderRecurrence.DAILY) next.setUTCDate(next.getUTCDate() + 1);
    if (recurrence === ReminderRecurrence.WEEKLY) next.setUTCDate(next.getUTCDate() + 7);
    if (recurrence === ReminderRecurrence.MONTHLY) {
      const day = next.getUTCDate();
      next.setUTCDate(1);
      next.setUTCMonth(next.getUTCMonth() + 1);
      next.setUTCDate(Math.min(day, new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate()));
    }
  }
  return next;
}

@Injectable()
export class ReminderDeliveryWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReminderDeliveryWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
  ) {}

  onModuleInit(): void {
    const intervalMs = Number(process.env.REMINDER_DELIVERY_INTERVAL_MS ?? 30000);
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000) {
      throw new Error('REMINDER_DELIVERY_INTERVAL_MS must be an integer of at least 1000');
    }
    this.timer = setInterval(() => {
      void this.processPending().catch((error: unknown) => {
        this.logger.error(`Reminder delivery batch failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      });
    }, intervalMs);
    this.timer.unref();
    void this.processPending().catch((error: unknown) => {
      this.logger.error(`Reminder delivery batch failed: ${error instanceof Error ? error.message : 'unknown error'}`);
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
      await this.queueDueReminders();
      await this.queueUpcomingTaskEmailReminders();
      await this.deliverInApp();
      await this.deliverEmails();
      await this.deliverTaskEmails();
    } finally {
      this.running = false;
    }
  }

  private async queueDueReminders(): Promise<void> {
    const now = new Date();
    const reminders = await this.prisma.reminder.findMany({
      where: { nextDueAt: { lte: now }, completedAt: null, cancelledAt: null },
      orderBy: [{ nextDueAt: 'asc' }, { id: 'asc' }],
      take: BATCH_SIZE,
    });

    for (const reminder of reminders) {
      const scheduledFor = reminder.nextDueAt;
      if (!scheduledFor) continue;
      const nextDueAt = nextOccurrence(scheduledFor, reminder.recurrence, now);
      await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.reminder.updateMany({
          where: {
            id: reminder.id,
            nextDueAt: scheduledFor,
            completedAt: null,
            cancelledAt: null,
            ...eligibleReminderLinks(reminder),
          },
          data: { nextDueAt },
        });
        if (!claimed.count) {
          const invalidLinks = invalidReminderLinks(reminder);
          if (invalidLinks.length) {
            await tx.reminder.updateMany({
              where: {
                id: reminder.id,
                nextDueAt: scheduledFor,
                completedAt: null,
                cancelledAt: null,
                OR: invalidLinks,
              },
              data: { nextDueAt: null, cancelledAt: new Date() },
            });
          }
          return;
        }
        await tx.reminderDelivery.createMany({
          data: [{
            reminderId: reminder.id,
            scheduledFor,
            emailStatus: reminder.emailEnabled
              ? PlatformAnnouncementEmailStatus.PENDING
              : PlatformAnnouncementEmailStatus.NOT_REQUESTED,
          }],
          skipDuplicates: true,
        });
      });
    }
  }

  private async deliverInApp(): Promise<void> {
    const deliveries = await this.prisma.reminderDelivery.findMany({
      where: { status: ReminderDeliveryStatus.PENDING },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: BATCH_SIZE,
      include: { reminder: true },
    });

    for (const delivery of deliveries) {
      const claimed = await this.prisma.reminderDelivery.updateMany({
        where: { id: delivery.id, status: ReminderDeliveryStatus.PENDING },
        data: { status: ReminderDeliveryStatus.SENDING, attempts: { increment: 1 } },
      });
      if (!claimed.count) continue;

      try {
        await this.prisma.$transaction(async (tx) => {
          const eligible = await tx.reminderDelivery.updateMany({
            where: {
              id: delivery.id,
              status: ReminderDeliveryStatus.SENDING,
              reminder: { is: eligibleReminderLinks(delivery.reminder) },
            },
            data: { status: ReminderDeliveryStatus.SENDING },
          });
          if (!eligible.count) {
            const invalidLinks = invalidReminderLinks(delivery.reminder);
            if (!invalidLinks.length) return;
            const cancelled = await tx.reminderDelivery.updateMany({
              where: {
                id: delivery.id,
                status: ReminderDeliveryStatus.SENDING,
                reminder: { is: { OR: invalidLinks } },
              },
              data: {
                status: ReminderDeliveryStatus.SENT,
                emailStatus: PlatformAnnouncementEmailStatus.NOT_REQUESTED,
                sentAt: new Date(),
                lastError: null,
              },
            });
            if (!cancelled.count) return;
            await tx.reminder.updateMany({
              where: { id: delivery.reminderId },
              data: { nextDueAt: null, cancelledAt: new Date() },
            });
            return;
          }
          await tx.notification.create({
            data: {
              workspaceId: delivery.reminder.workspaceId,
              userId: delivery.reminder.assignedToId,
              type: 'REMINDER_DUE',
              message: `Reminder due: ${delivery.reminder.title}`,
              metadata: { reminderId: delivery.reminderId, deliveryId: delivery.id },
            },
          });
          await tx.reminderDelivery.update({
            where: { id: delivery.id },
            data: { status: ReminderDeliveryStatus.SENT, sentAt: new Date(), lastError: null },
          });
        });
      } catch (error) {
        await this.prisma.reminderDelivery.update({
          where: { id: delivery.id },
          data: {
            status: ReminderDeliveryStatus.FAILED,
            lastError: error instanceof Error ? error.message.slice(0, 255) : 'Notification delivery failed',
          },
        });
        this.logger.warn(`In-app reminder delivery failed for record ${delivery.id}`);
      }
    }
  }

  private async deliverEmails(): Promise<void> {
    const deliveries = await this.prisma.reminderDelivery.findMany({
      where: { emailStatus: PlatformAnnouncementEmailStatus.PENDING, status: ReminderDeliveryStatus.SENT },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: BATCH_SIZE,
      include: {
        reminder: {
          include: {
            assignee: { select: { email: true } },
          },
        },
      },
    });

    for (const delivery of deliveries) {
      const claimed = await this.prisma.reminderDelivery.updateMany({
        where: { id: delivery.id, emailStatus: PlatformAnnouncementEmailStatus.PENDING },
        data: { emailStatus: PlatformAnnouncementEmailStatus.SENDING },
      });
      if (!claimed.count) continue;
      try {
        if (!this.mailer.isConfigured()) throw new Error('SMTP is not configured');
        const url = new URL('/workspace/reminders', process.env.FRONTEND_URL ?? 'http://localhost:5173');
        url.searchParams.set('workspace', delivery.reminder.workspaceId);
        await this.mailer.sendReminderEmail(
          delivery.reminder.assignee.email,
          delivery.reminder.title,
          delivery.reminder.description ?? '',
          url,
        );
        await this.prisma.reminderDelivery.update({
          where: { id: delivery.id },
          data: { emailStatus: PlatformAnnouncementEmailStatus.SENT, lastError: null },
        });
      } catch (error) {
        await this.prisma.reminderDelivery.update({
          where: { id: delivery.id },
          data: {
            emailStatus: PlatformAnnouncementEmailStatus.FAILED,
            lastError: error instanceof Error ? error.message.slice(0, 255) : 'Email delivery failed',
          },
        });
        this.logger.warn(`Reminder email delivery failed for record ${delivery.id}`);
      }
    }
  }

  private async queueUpcomingTaskEmailReminders(): Promise<void> {
    const now = new Date();
    const dueBefore = new Date(now.getTime() + TASK_EMAIL_REMINDER_LEAD_MS);
    let personalCursor: { id: string } | undefined;
    while (true) {
      const personalTasks = await this.prisma.personalTask.findMany({
        where: {
          dueAt: { gt: now, lte: dueBefore },
          emailReminderEnabled: true,
          status: { not: PersonalTaskStatus.DONE },
        },
        select: { id: true, dueAt: true },
        take: BATCH_SIZE,
        orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
        ...(personalCursor ? { cursor: personalCursor, skip: 1 } : {}),
      });
      const deliveries = personalTasks.flatMap((task) =>
        task.dueAt ? [{ taskId: task.id, scheduledFor: task.dueAt }] : [],
      );
      if (deliveries.length) {
        await this.prisma.personalTaskEmailReminderDelivery.createMany({
          data: deliveries,
          skipDuplicates: true,
        });
      }
      if (personalTasks.length < BATCH_SIZE) break;
      personalCursor = { id: personalTasks[personalTasks.length - 1].id };
    }

    let workspaceCursor: { id: string } | undefined;
    while (true) {
      const workspaceTasks = await this.prisma.workspaceTask.findMany({
        where: {
          dueAt: { gt: now, lte: dueBefore },
          emailReminderEnabled: true,
          status: { not: WorkspaceTaskStatus.DONE },
        },
        select: { id: true, dueAt: true },
        take: BATCH_SIZE,
        orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
        ...(workspaceCursor ? { cursor: workspaceCursor, skip: 1 } : {}),
      });
      const deliveries = workspaceTasks.flatMap((task) =>
        task.dueAt ? [{ taskId: task.id, scheduledFor: task.dueAt }] : [],
      );
      if (deliveries.length) {
        await this.prisma.workspaceTaskEmailReminderDelivery.createMany({
          data: deliveries,
          skipDuplicates: true,
        });
      }
      if (workspaceTasks.length < BATCH_SIZE) break;
      workspaceCursor = { id: workspaceTasks[workspaceTasks.length - 1].id };
    }
  }

  private async deliverTaskEmails(): Promise<void> {
    await Promise.all([
      this.deliverPersonalTaskEmails(),
      this.deliverWorkspaceTaskEmails(),
    ]);
  }

  private async deliverPersonalTaskEmails(): Promise<void> {
    const deliveries = await this.prisma.personalTaskEmailReminderDelivery.findMany({
      where: { status: TaskEmailReminderStatus.PENDING },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: BATCH_SIZE,
      include: {
        task: {
          include: {
            user: { select: { email: true } },
          },
        },
      },
    });

    for (const delivery of deliveries) {
      const claimed = await this.prisma.personalTaskEmailReminderDelivery.updateMany({
        where: {
          id: delivery.id,
          status: TaskEmailReminderStatus.PENDING,
          task: {
            is: {
              dueAt: delivery.scheduledFor,
              emailReminderEnabled: true,
              status: { not: PersonalTaskStatus.DONE },
            },
          },
        },
        data: { status: TaskEmailReminderStatus.SENDING, attempts: { increment: 1 } },
      });
      if (!claimed.count) {
        await this.prisma.personalTaskEmailReminderDelivery.updateMany({
          where: { id: delivery.id, status: TaskEmailReminderStatus.PENDING },
          data: {
            status: TaskEmailReminderStatus.CANCELLED,
            lastError: 'Task is no longer eligible for an email reminder',
          },
        });
        continue;
      }

      try {
        if (!this.mailer.isSmtpConfigured()) throw new Error('SMTP is not configured');
        const taskUrl = new URL('/tasks', process.env.FRONTEND_URL ?? 'http://localhost:5173');
        await this.mailer.sendTaskDueReminder(
          delivery.task.user.email,
          delivery.task.title,
          delivery.task.description ?? '',
          delivery.scheduledFor,
          taskUrl,
        );
        await this.prisma.personalTaskEmailReminderDelivery.update({
          where: { id: delivery.id },
          data: { status: TaskEmailReminderStatus.SENT, sentAt: new Date(), lastError: null },
        });
      } catch (error) {
        await this.prisma.personalTaskEmailReminderDelivery.update({
          where: { id: delivery.id },
          data: {
            status: TaskEmailReminderStatus.FAILED,
            lastError: error instanceof Error ? error.message.slice(0, 255) : 'Task email delivery failed',
          },
        });
        this.logger.warn(`Personal task email reminder failed for record ${delivery.id}`);
      }
    }
  }

  private async deliverWorkspaceTaskEmails(): Promise<void> {
    const deliveries = await this.prisma.workspaceTaskEmailReminderDelivery.findMany({
      where: { status: TaskEmailReminderStatus.PENDING },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: BATCH_SIZE,
      include: {
        task: {
          include: {
            assignee: { select: { user: { select: { email: true } } } },
            creator: { select: { email: true } },
          },
        },
      },
    });

    for (const delivery of deliveries) {
      const claimed = await this.prisma.workspaceTaskEmailReminderDelivery.updateMany({
        where: {
          id: delivery.id,
          status: TaskEmailReminderStatus.PENDING,
          task: {
            is: {
              dueAt: delivery.scheduledFor,
              emailReminderEnabled: true,
              status: { not: WorkspaceTaskStatus.DONE },
            },
          },
        },
        data: { status: TaskEmailReminderStatus.SENDING, attempts: { increment: 1 } },
      });
      if (!claimed.count) {
        await this.prisma.workspaceTaskEmailReminderDelivery.updateMany({
          where: { id: delivery.id, status: TaskEmailReminderStatus.PENDING },
          data: {
            status: TaskEmailReminderStatus.CANCELLED,
            lastError: 'Task is no longer eligible for an email reminder',
          },
        });
        continue;
      }

      try {
        if (!this.mailer.isSmtpConfigured()) throw new Error('SMTP is not configured');
        const recipient = delivery.task.assignee?.user.email ?? delivery.task.creator.email;
        const taskUrl = new URL('/workspace/tasks', process.env.FRONTEND_URL ?? 'http://localhost:5173');
        taskUrl.searchParams.set('workspace', delivery.task.workspaceId);
        await this.mailer.sendTaskDueReminder(
          recipient,
          delivery.task.title,
          delivery.task.description ?? '',
          delivery.scheduledFor,
          taskUrl,
        );
        await this.prisma.workspaceTaskEmailReminderDelivery.update({
          where: { id: delivery.id },
          data: { status: TaskEmailReminderStatus.SENT, sentAt: new Date(), lastError: null },
        });
      } catch (error) {
        await this.prisma.workspaceTaskEmailReminderDelivery.update({
          where: { id: delivery.id },
          data: {
            status: TaskEmailReminderStatus.FAILED,
            lastError: error instanceof Error ? error.message.slice(0, 255) : 'Task email delivery failed',
          },
        });
        this.logger.warn(`Workspace task email reminder failed for record ${delivery.id}`);
      }
    }
  }

  private async requeueStaleDeliveries(): Promise<void> {
    const staleBefore = new Date(Date.now() - STALE_DELIVERY_MS);
    await this.prisma.reminderDelivery.updateMany({
      where: { status: ReminderDeliveryStatus.SENDING, updatedAt: { lt: staleBefore } },
      data: { status: ReminderDeliveryStatus.PENDING, lastError: 'A prior notification attempt did not finish' },
    });
    await this.prisma.reminderDelivery.updateMany({
      where: { emailStatus: PlatformAnnouncementEmailStatus.SENDING, updatedAt: { lt: staleBefore } },
      data: { emailStatus: PlatformAnnouncementEmailStatus.PENDING, lastError: 'A prior email attempt did not finish' },
    });
    const retryBefore = new Date(Date.now() - TASK_EMAIL_REMINDER_RETRY_MS);
    await this.prisma.personalTaskEmailReminderDelivery.updateMany({
      where: {
        status: TaskEmailReminderStatus.SENDING,
        updatedAt: { lt: staleBefore },
      },
      data: {
        status: TaskEmailReminderStatus.PENDING,
        lastError: 'A prior task email attempt did not finish',
      },
    });
    await this.prisma.personalTaskEmailReminderDelivery.updateMany({
      where: {
        status: TaskEmailReminderStatus.FAILED,
        attempts: { lt: TASK_EMAIL_REMINDER_MAX_ATTEMPTS },
        updatedAt: { lt: retryBefore },
      },
      data: { status: TaskEmailReminderStatus.PENDING },
    });
    await this.prisma.workspaceTaskEmailReminderDelivery.updateMany({
      where: {
        status: TaskEmailReminderStatus.SENDING,
        updatedAt: { lt: staleBefore },
      },
      data: {
        status: TaskEmailReminderStatus.PENDING,
        lastError: 'A prior task email attempt did not finish',
      },
    });
    await this.prisma.workspaceTaskEmailReminderDelivery.updateMany({
      where: {
        status: TaskEmailReminderStatus.FAILED,
        attempts: { lt: TASK_EMAIL_REMINDER_MAX_ATTEMPTS },
        updatedAt: { lt: retryBefore },
      },
      data: { status: TaskEmailReminderStatus.PENDING },
    });
  }
}

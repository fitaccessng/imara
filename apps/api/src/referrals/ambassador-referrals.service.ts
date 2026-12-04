import { createHmac, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  AmbassadorCommissionStatus,
  AmbassadorCommissionType,
  AmbassadorApplicationStatus,
  AmbassadorPayoutStatus,
  AmbassadorStatus,
  Prisma,
} from '@prisma/client';
import type { PlatformAdminRequest } from '../admin/platform-admin.types';
import { MailerService } from '../auth/mailer.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AdminPageQueryDto } from '../admin/admin.dto';
import type {
  ConfirmAmbassadorPayoutDto,
  CreateAmbassadorAdjustmentDto,
  CreateAmbassadorDto,
  ReviewAmbassadorApplicationDto,
  ReviewAmbassadorReferralDto,
  SubmitAmbassadorApplicationDto,
  UpdateAmbassadorDto,
  UpdateAmbassadorProgramDto,
} from './ambassador-referrals.dto';

const RECENT_NETWORK_SIGNUP_WINDOW_MS = 24 * 60 * 60 * 1000;
const SUSPICIOUS_NETWORK_SIGNUP_THRESHOLD = 2;

type ReferralTransaction = Prisma.TransactionClient;

function hashRegistrationIp(ipAddress?: string): string | null {
  const secret = process.env.REFERRAL_IP_HASH_SECRET;
  if (!ipAddress?.trim()) return null;
  if (!secret && process.env.NODE_ENV === 'production') {
    throw new ServiceUnavailableException('Ambassador referral fraud checks are not configured');
  }
  if (!secret) return null;
  return createHmac('sha256', secret).update(ipAddress.trim()).digest('hex');
}

export async function createAmbassadorReferralAtSignup(
  tx: ReferralTransaction,
  input: {
    ambassadorId: string;
    referredUserId: string;
    referredUserEmail: string;
    registrationIp?: string;
  },
): Promise<void> {
  await tx.$queryRaw(
    Prisma.sql`SELECT "id" FROM "Ambassador" WHERE "id" = ${input.ambassadorId}::uuid FOR UPDATE`,
  );
  const ambassador = await tx.ambassador.findUnique({
    where: { id: input.ambassadorId },
    select: {
      id: true,
      email: true,
      referralCode: true,
      status: true,
      linkEnabled: true,
      registrationRateNaira: true,
      activationRateNaira: true,
    },
  });
  if (!ambassador || ambassador.status !== AmbassadorStatus.ACTIVE || !ambassador.linkEnabled) {
    throw new BadRequestException('Referral code is no longer active');
  }
  const program = await tx.ambassadorProgramConfig.upsert({
    where: { id: 'default' },
    create: { id: 'default' },
    update: {},
    select: { active: true },
  });
  if (!program.active) throw new BadRequestException('Referral code is no longer active');

  const ipHash = hashRegistrationIp(input.registrationIp);
  const recentReferrals = ipHash
    ? await tx.ambassadorReferral.findMany({
      where: {
        registrationIpHash: ipHash,
        createdAt: { gte: new Date(Date.now() - RECENT_NETWORK_SIGNUP_WINDOW_MS) },
      },
      select: { id: true, riskReasons: true },
    })
    : [];
  const riskReasons: string[] = [];
  if (input.referredUserEmail.trim().toLowerCase() === ambassador.email.toLowerCase()) {
    riskReasons.push('REFERRAL_EMAIL_MATCHES_AMBASSADOR');
  }
  if (recentReferrals.length >= SUSPICIOUS_NETWORK_SIGNUP_THRESHOLD) {
    riskReasons.push('MULTIPLE_REFERRALS_FROM_NETWORK');
    const newlyFlagged = recentReferrals.filter(
      ({ riskReasons }) => !riskReasons.includes('MULTIPLE_REFERRALS_FROM_NETWORK'),
    );
    if (newlyFlagged.length) {
      await tx.ambassadorReferral.updateMany({
        where: { id: { in: newlyFlagged.map(({ id }) => id) } },
        data: {
          suspicious: true,
          riskReasons: { push: 'MULTIPLE_REFERRALS_FROM_NETWORK' },
        },
      });
    }
  }

  const referral = await tx.ambassadorReferral.create({
    data: {
      ambassadorId: ambassador.id,
      referredUserId: input.referredUserId,
      referralCode: ambassador.referralCode,
      registrationRewardNaira: ambassador.registrationRateNaira,
      activationRewardNaira: ambassador.activationRateNaira,
      registrationIpHash: ipHash,
      suspicious: riskReasons.length > 0,
      riskReasons,
    },
  });
  await tx.ambassadorCommission.create({
    data: {
      ambassadorId: ambassador.id,
      referralId: referral.id,
      referredUserId: input.referredUserId,
      type: AmbassadorCommissionType.REGISTRATION,
      amountNaira: referral.registrationRewardNaira,
      status: AmbassadorCommissionStatus.PENDING,
    },
  });
}

export async function creditAmbassadorActivation(
  tx: ReferralTransaction,
  userId: string,
): Promise<void> {
  const referral = await tx.ambassadorReferral.findUnique({
    where: { referredUserId: userId },
    select: {
      id: true,
      ambassadorId: true,
      referredUserId: true,
      activationRewardNaira: true,
      activatedAt: true,
    },
  });
  if (!referral || referral.activatedAt) return;

  const activated = await tx.ambassadorReferral.updateMany({
    where: { id: referral.id, activatedAt: null },
    data: { activatedAt: new Date() },
  });
  if (!activated.count) return;

  await tx.ambassadorCommission.createMany({
    data: [{
      ambassadorId: referral.ambassadorId,
      referralId: referral.id,
      referredUserId: referral.referredUserId,
      type: AmbassadorCommissionType.ACTIVATION,
      amountNaira: referral.activationRewardNaira,
      status: AmbassadorCommissionStatus.PENDING,
    }],
    skipDuplicates: true,
  });
}

function adminAudit(
  tx: ReferralTransaction,
  request: PlatformAdminRequest,
  action: string,
  resourceType: string,
  resourceId: string | null,
  metadata: Prisma.InputJsonValue,
) {
  return tx.platformAdminAuditLog.create({
    data: {
      actorId: request.platformAdmin.id,
      action,
      resourceType,
      resourceId,
      metadata,
      ipAddress: request.ip,
      userAgent: request.get('user-agent') ?? undefined,
    },
  });
}

function amount(value: bigint | null | undefined): string {
  return (value ?? 0n).toString();
}

function ambassadorView<T extends {
  id: string;
  name: string;
  email: string;
  referralCode: string;
  status: AmbassadorStatus;
  linkEnabled: boolean;
  registrationRateNaira: bigint;
  activationRateNaira: bigint;
  createdAt: Date;
  updatedAt: Date;
}>(ambassador: T) {
  return {
    ...ambassador,
    registrationRateNaira: amount(ambassador.registrationRateNaira),
    activationRateNaira: amount(ambassador.activationRateNaira),
  };
}

@Injectable()
export class AmbassadorReferralsService {
  private readonly logger = new Logger(AmbassadorReferralsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
  ) {}

  private config() {
    return this.prisma.ambassadorProgramConfig.upsert({
      where: { id: 'default' },
      create: { id: 'default' },
      update: {},
    });
  }

  async getProgram() {
    const config = await this.config();
    return {
      active: config.active,
      registrationRateNaira: amount(config.registrationRateNaira),
      activationRateNaira: amount(config.activationRateNaira),
      linkTemplate: config.linkTemplate,
      updatedAt: config.updatedAt,
    };
  }

  async getPublicPromotion() {
    const config = await this.config();
    return { enabled: config.active, updatedAt: config.updatedAt };
  }

  async applicantStatus(userId: string) {
    const [application, ambassador, user] = await Promise.all([
      this.prisma.ambassadorApplication.findUnique({
        where: { applicantId: userId },
        select: {
          id: true,
          status: true,
          message: true,
          reviewNote: true,
          submittedAt: true,
          reviewedAt: true,
        },
      }),
      this.prisma.ambassador.findUnique({
        where: { userId },
        select: {
          id: true,
          name: true,
          referralCode: true,
          status: true,
          linkEnabled: true,
          registrationRateNaira: true,
          activationRateNaira: true,
        },
      }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { referralCode: true },
      }),
    ]);
    const config = await this.config();
    return {
      application,
      ambassador: ambassador
        ? {
          ...ambassador,
          registrationRateNaira: amount(ambassador.registrationRateNaira),
          activationRateNaira: amount(ambassador.activationRateNaira),
          referralLink: ambassador.linkEnabled
            ? config.linkTemplate.replaceAll('{code}', encodeURIComponent(ambassador.referralCode))
            : null,
        }
        : null,
      personalReferralCode: user?.referralCode ?? null,
    };
  }

  async submitApplication(
    userId: string,
    dto: SubmitAmbassadorApplicationDto,
    request: { ip?: string; get(name: string): string | undefined },
  ) {
    const cleanMessage = dto.message?.replace(/[\u0000-\u001f\u007f]/g, '').trim() || null;
    return this.prisma.$transaction(async (tx) => {
      const config = await tx.ambassadorProgramConfig.upsert({
        where: { id: 'default' },
        create: { id: 'default' },
        update: {},
        select: { active: true },
      });
      if (!config.active) throw new BadRequestException('Ambassador applications are currently closed');

      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, name: true, emailVerifiedAt: true },
      });
      if (!user || !user.emailVerifiedAt) {
        throw new BadRequestException('Verify your email before applying to become an ambassador');
      }

      const existingAmbassador = await tx.ambassador.findUnique({
        where: { userId },
        select: { id: true },
      });
      if (existingAmbassador) throw new ConflictException('This account is already an ambassador');

      const existing = await tx.ambassadorApplication.findUnique({
        where: { applicantId: userId },
      });
      if (existing?.status === AmbassadorApplicationStatus.PENDING) {
        return { application: existing, alreadyPending: true };
      }
      if (existing?.status === AmbassadorApplicationStatus.APPROVED) {
        return { application: existing, alreadyPending: false };
      }

      const application = existing
        ? await tx.ambassadorApplication.update({
          where: { applicantId: userId },
          data: {
            status: AmbassadorApplicationStatus.PENDING,
            message: cleanMessage,
            reviewNote: null,
            submittedAt: new Date(),
            reviewedAt: null,
            reviewedById: null,
          },
        })
        : await tx.ambassadorApplication.create({
          data: { applicantId: userId, message: cleanMessage },
        });
      await tx.platformAdminAuditLog.create({
        data: {
          actorId: userId,
          action: 'ambassador.application.submit',
          resourceType: 'ambassador-application',
          resourceId: application.id,
          metadata: {
            applicantName: user.name,
            applicantEmail: user.email,
            resubmitted: Boolean(existing),
          },
          ipAddress: request.ip,
          userAgent: request.get('user-agent') ?? undefined,
        },
      });
      return { application, alreadyPending: false };
    });
  }

  async listApplications(query: AdminPageQueryDto, request: PlatformAdminRequest) {
    const status = query.q?.toUpperCase();
    const where: Prisma.AmbassadorApplicationWhereInput = {
      ...(status === 'PENDING' || status === 'APPROVED' || status === 'REJECTED'
        ? { status: status as AmbassadorApplicationStatus }
        : {}),
      ...(query.q && !['PENDING', 'APPROVED', 'REJECTED'].includes(status ?? '')
        ? {
          applicant: {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { email: { contains: query.q, mode: 'insensitive' } },
            ],
          },
        }
        : {}),
    };
    const [items, totalItems] = await Promise.all([
      this.prisma.ambassadorApplication.findMany({
        where,
        orderBy: [{ status: 'asc' }, { submittedAt: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          applicant: { select: { id: true, name: true, email: true, emailVerifiedAt: true } },
          ambassador: { select: { id: true, referralCode: true, status: true } },
        },
      }),
      this.prisma.ambassadorApplication.count({ where }),
    ]);
    await this.prisma.platformAdminAuditLog.create({
      data: {
        actorId: request.platformAdmin.id,
        action: 'admin.ambassadors.applications.read',
        resourceType: 'ambassador-applications',
        ipAddress: request.ip,
        userAgent: request.get('user-agent') ?? undefined,
        metadata: { page: query.page, pageSize: query.pageSize, totalItems },
      },
    });
    return {
      items,
      page: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  async reviewApplication(
    id: string,
    dto: ReviewAmbassadorApplicationDto,
    request: PlatformAdminRequest,
  ) {
    const { application, approvalEmail } = await this.prisma.$transaction(async (tx) => {
      const current = await tx.ambassadorApplication.findUnique({
        where: { id },
        include: {
          applicant: { select: { id: true, name: true, email: true, emailVerifiedAt: true } },
        },
      });
      if (!current) throw new NotFoundException('Ambassador application not found');
      if (current.status !== AmbassadorApplicationStatus.PENDING) {
        throw new ConflictException('This ambassador application has already been reviewed');
      }
      if (!current.applicant.emailVerifiedAt) {
        throw new BadRequestException('Applicant must verify their email before approval');
      }

      let ambassadorId: string | null = null;
      let approvalEmail: {
        to: string;
        name: string;
        referralLink: string;
        registrationRewardNaira: string;
        activationRewardNaira: string;
      } | null = null;
      if (dto.decision === 'APPROVED') {
        const config = await tx.ambassadorProgramConfig.upsert({
          where: { id: 'default' },
          create: { id: 'default' },
          update: {},
          select: {
            linkTemplate: true,
            registrationRateNaira: true,
            activationRateNaira: true,
          },
        });
        const existingByEmail = await tx.ambassador.findUnique({
          where: { email: current.applicant.email },
          select: { id: true, userId: true },
        });
        if (existingByEmail?.userId && existingByEmail.userId !== current.applicantId) {
          throw new ConflictException('This email is already linked to another ambassador account');
        }
        let approvedAmbassador: {
          id: string;
          referralCode: string;
          registrationRateNaira: bigint;
          activationRateNaira: bigint;
        };
        if (existingByEmail) {
          approvedAmbassador = await tx.ambassador.update({
            where: { id: existingByEmail.id },
            data: { userId: current.applicantId, status: AmbassadorStatus.ACTIVE, linkEnabled: true },
            select: {
              id: true,
              referralCode: true,
              registrationRateNaira: true,
              activationRateNaira: true,
            },
          });
        } else {
          approvedAmbassador = await tx.ambassador.create({
            data: {
              userId: current.applicantId,
              name: current.applicant.name,
              email: current.applicant.email,
              referralCode: `AMB${randomBytes(6).toString('hex').toUpperCase()}`,
              registrationRateNaira: config.registrationRateNaira,
              activationRateNaira: config.activationRateNaira,
            },
            select: {
              id: true,
              referralCode: true,
              registrationRateNaira: true,
              activationRateNaira: true,
            },
          });
        }
        ambassadorId = approvedAmbassador.id;
        approvalEmail = {
          to: current.applicant.email,
          name: current.applicant.name,
          referralLink: config.linkTemplate.replaceAll(
            '{code}',
            encodeURIComponent(approvedAmbassador.referralCode),
          ),
          registrationRewardNaira: amount(approvedAmbassador.registrationRateNaira),
          activationRewardNaira: amount(approvedAmbassador.activationRateNaira),
        };
      }

      const updated = await tx.ambassadorApplication.updateMany({
        where: { id, status: AmbassadorApplicationStatus.PENDING },
        data: {
          status: dto.decision,
          reviewNote: dto.note?.trim() || null,
          reviewedAt: new Date(),
          reviewedById: request.platformAdmin.id,
          ...(ambassadorId && { ambassadorId }),
        },
      });
      if (!updated.count) throw new ConflictException('This ambassador application has already been reviewed');
      const application = await tx.ambassadorApplication.findUniqueOrThrow({
        where: { id },
        include: {
          applicant: { select: { id: true, name: true, email: true, emailVerifiedAt: true } },
          ambassador: { select: { id: true, referralCode: true, status: true } },
        },
      });
      await adminAudit(tx, request, `admin.ambassadors.application.${dto.decision.toLowerCase()}`, 'ambassador-application', id, {
        applicantId: current.applicantId,
        applicantEmail: current.applicant.email,
        ambassadorId,
        note: dto.note?.trim() || null,
      });
      return { application, approvalEmail };
    });
    if (!approvalEmail) return application;

    let notificationEmailSent = false;
    try {
      await this.mailer.sendAmbassadorApproval(
        approvalEmail.to,
        approvalEmail.name,
        approvalEmail.referralLink,
        approvalEmail.registrationRewardNaira,
        approvalEmail.activationRewardNaira,
      );
      notificationEmailSent = true;
    } catch {
      this.logger.error('Affiliate approval was recorded, but the congratulations email could not be sent.');
    }
    return { ...application, notificationEmailSent };
  }

  async resendApprovalEmailByAmbassador(ambassadorId: string, request: PlatformAdminRequest) {
    const ambassador = await this.prisma.ambassador.findUnique({
      where: { id: ambassadorId },
      select: {
        id: true,
        registrationRateNaira: true,
        activationRateNaira: true,
        applications: {
          where: { status: AmbassadorApplicationStatus.APPROVED },
          take: 1,
          select: { id: true, applicantId: true },
        },
      },
    });
    if (!ambassador) throw new NotFoundException('Ambassador not found');
    const application = ambassador.applications[0];
    if (!application) {
      throw new ConflictException('This ambassador has no approved application record');
    }

    const applicationRecord = await this.prisma.ambassadorApplication.findUnique({
      where: { id: application.id },
      include: {
        applicant: { select: { id: true, name: true, email: true, emailVerifiedAt: true } },
        ambassador: { select: { id: true, referralCode: true, status: true } },
      },
    });
    if (!applicationRecord) throw new NotFoundException('Ambassador application not found');
    if (applicationRecord.status !== AmbassadorApplicationStatus.APPROVED) {
      throw new BadRequestException('Approval email can only be sent for approved applications');
    }
    if (!applicationRecord.ambassador) {
      throw new ConflictException('This approved application has no ambassador profile');
    }

    const config = await this.config();

    await this.mailer.sendAmbassadorApproval(
      applicationRecord.applicant.email,
      applicationRecord.applicant.name,
      config.linkTemplate.replaceAll('{code}', encodeURIComponent(applicationRecord.ambassador.referralCode)),
      amount(ambassador.registrationRateNaira),
      amount(ambassador.activationRateNaira),
    );
    await this.prisma.platformAdminAuditLog.create({
      data: {
        actorId: request.platformAdmin.id,
        action: 'admin.ambassadors.application.approved-email.resend',
        resourceType: 'ambassador-application',
        resourceId: applicationRecord.id,
        metadata: {
          applicantId: applicationRecord.applicantId,
          applicantEmail: applicationRecord.applicant.email,
          ambassadorId: applicationRecord.ambassador.id,
        },
        ipAddress: request.ip,
        userAgent: request.get('user-agent') ?? undefined,
      },
    });
    return { notificationEmailSent: true };
  }

  async updateProgram(dto: UpdateAmbassadorProgramDto, request: PlatformAdminRequest) {
    if (dto.linkTemplate !== undefined) {
      try {
        const url = new URL(dto.linkTemplate.replaceAll('{code}', 'AMBASSADORCODE'));
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Unsupported protocol');
      } catch {
        throw new BadRequestException('Referral link template must be an absolute HTTP(S) URL');
      }
      if (!dto.linkTemplate.includes('{code}')) {
        throw new BadRequestException('The referral link template must contain {code}');
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const current = await tx.ambassadorProgramConfig.upsert({
        where: { id: 'default' },
        create: { id: 'default' },
        update: {},
      });
      const updated = await tx.ambassadorProgramConfig.update({
        where: { id: 'default' },
        data: {
          ...(dto.active !== undefined && { active: dto.active }),
          ...(dto.registrationRateNaira !== undefined
            && { registrationRateNaira: BigInt(dto.registrationRateNaira) }),
          ...(dto.activationRateNaira !== undefined
            && { activationRateNaira: BigInt(dto.activationRateNaira) }),
          ...(dto.linkTemplate !== undefined && { linkTemplate: dto.linkTemplate.trim() }),
        },
      });
      await adminAudit(tx, request, 'admin.ambassadors.program.update', 'ambassador-program', 'default', {
        before: {
          active: current.active,
          registrationRateNaira: current.registrationRateNaira.toString(),
          activationRateNaira: current.activationRateNaira.toString(),
          linkTemplate: current.linkTemplate,
        },
        after: {
          active: updated.active,
          registrationRateNaira: updated.registrationRateNaira.toString(),
          activationRateNaira: updated.activationRateNaira.toString(),
          linkTemplate: updated.linkTemplate,
        },
      });
      return {
        active: updated.active,
        registrationRateNaira: amount(updated.registrationRateNaira),
        activationRateNaira: amount(updated.activationRateNaira),
        linkTemplate: updated.linkTemplate,
        updatedAt: updated.updatedAt,
      };
    });
  }

  async summary(request: PlatformAdminRequest) {
    const [
      totalInfluencers,
      totalReferralRegistrations,
      activatedUsers,
      pendingCommissions,
      approvedCommissions,
      totalPayouts,
      payouts,
    ] = await Promise.all([
      this.prisma.ambassador.count(),
      this.prisma.ambassadorReferral.count(),
      this.prisma.ambassadorReferral.count({ where: { activatedAt: { not: null } } }),
      this.prisma.ambassadorCommission.aggregate({
        where: { status: AmbassadorCommissionStatus.PENDING },
        _sum: { amountNaira: true },
      }),
      this.prisma.ambassadorCommission.aggregate({
        where: { status: AmbassadorCommissionStatus.APPROVED },
        _sum: { amountNaira: true },
      }),
      this.prisma.ambassadorPayout.aggregate({
        where: { status: AmbassadorPayoutStatus.PAID },
        _sum: { amountNaira: true },
      }),
      this.prisma.ambassadorPayout.findMany({
        orderBy: { createdAt: 'desc' },
        take: 30,
        include: { ambassador: { select: { id: true, name: true, email: true, referralCode: true } } },
      }),
    ]);
    await this.prisma.platformAdminAuditLog.create({
      data: {
        actorId: request.platformAdmin.id,
        action: 'admin.ambassadors.dashboard.read',
        resourceType: 'ambassador-program',
        resourceId: 'default',
        ipAddress: request.ip,
        userAgent: request.get('user-agent') ?? undefined,
      },
    });

    return {
      totalInfluencers,
      totalReferralRegistrations,
      activatedUsers,
      pendingCommissionsNaira: amount(pendingCommissions._sum.amountNaira),
      approvedCommissionsNaira: amount(approvedCommissions._sum.amountNaira),
      totalPayoutsNaira: amount(totalPayouts._sum.amountNaira),
      conversionRate: totalReferralRegistrations
        ? Number(((activatedUsers / totalReferralRegistrations) * 100).toFixed(2))
        : 0,
      payouts: payouts.map((payout) => ({
        ...payout,
        amountNaira: amount(payout.amountNaira),
      })),
    };
  }

  async listAmbassadors(query: AdminPageQueryDto, request: PlatformAdminRequest) {
    const where: Prisma.AmbassadorWhereInput = query.q
      ? {
        OR: [
          { name: { contains: query.q, mode: 'insensitive' } },
          { email: { contains: query.q, mode: 'insensitive' } },
          { referralCode: { contains: query.q, mode: 'insensitive' } },
        ],
      }
      : {};
    const [records, totalItems] = await Promise.all([
      this.prisma.ambassador.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.ambassador.count({ where }),
    ]);
    const ids = records.map(({ id }) => id);
    const [referralCounts, activationCounts, commissionTotals] = ids.length
      ? await Promise.all([
        this.prisma.ambassadorReferral.groupBy({
          by: ['ambassadorId'],
          where: { ambassadorId: { in: ids } },
          _count: { _all: true },
        }),
        this.prisma.ambassadorReferral.groupBy({
          by: ['ambassadorId'],
          where: { ambassadorId: { in: ids }, activatedAt: { not: null } },
          _count: { _all: true },
        }),
        this.prisma.ambassadorCommission.groupBy({
          by: ['ambassadorId', 'status'],
          where: { ambassadorId: { in: ids } },
          _sum: { amountNaira: true },
        }),
      ])
      : [[], [], []];
    await this.prisma.platformAdminAuditLog.create({
      data: {
        actorId: request.platformAdmin.id,
        action: 'admin.ambassadors.list.read',
        resourceType: 'ambassador-directory',
        ipAddress: request.ip,
        userAgent: request.get('user-agent') ?? undefined,
        metadata: { page: query.page, pageSize: query.pageSize, totalItems },
      },
    });

    return {
      items: records.map((record) => {
        const totals = commissionTotals.filter((entry) => entry.ambassadorId === record.id);
        const sumFor = (status: AmbassadorCommissionStatus) =>
          totals.find((entry) => entry.status === status)?._sum.amountNaira ?? 0n;
        return {
          ...ambassadorView(record),
          registrations: referralCounts.find((entry) => entry.ambassadorId === record.id)?._count._all ?? 0,
          activatedUsers: activationCounts.find((entry) => entry.ambassadorId === record.id)?._count._all ?? 0,
          pendingCommissionNaira: amount(sumFor(AmbassadorCommissionStatus.PENDING)),
          approvedCommissionNaira: amount(sumFor(AmbassadorCommissionStatus.APPROVED)),
        };
      }),
      page: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  async createAmbassador(dto: CreateAmbassadorDto, request: PlatformAdminRequest) {
    const name = dto.name.trim();
    const email = dto.email.trim().toLowerCase();
    if (!name || !email) throw new BadRequestException('Influencer name and email are required');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const config = await tx.ambassadorProgramConfig.upsert({
          where: { id: 'default' },
          create: { id: 'default' },
          update: {},
        });
        const account = await tx.user.findUnique({
          where: { email },
          select: { id: true, ambassadorProfile: { select: { id: true } } },
        });
        if (account?.ambassadorProfile) {
          throw new ConflictException('This account is already linked to an ambassador profile');
        }
        const ambassador = await tx.ambassador.create({
          data: {
            ...(account && { userId: account.id }),
            name,
            email,
            referralCode: `AMB${randomBytes(6).toString('hex').toUpperCase()}`,
            registrationRateNaira: BigInt(dto.registrationRateNaira ?? Number(config.registrationRateNaira)),
            activationRateNaira: BigInt(dto.activationRateNaira ?? Number(config.activationRateNaira)),
          },
        });
        await adminAudit(tx, request, 'admin.ambassadors.create', 'ambassador', ambassador.id, {
          name: ambassador.name,
          email: ambassador.email,
          referralCode: ambassador.referralCode,
          registrationRateNaira: ambassador.registrationRateNaira.toString(),
          activationRateNaira: ambassador.activationRateNaira.toString(),
        });
        return ambassadorView(ambassador);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('An ambassador with this email already exists');
      }
      throw error;
    }
  }

  async updateAmbassador(id: string, dto: UpdateAmbassadorDto, request: PlatformAdminRequest) {
    if (dto.name !== undefined && !dto.name.trim()) {
      throw new BadRequestException('Influencer name is required');
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const current = await tx.ambassador.findUnique({ where: { id } });
        if (!current) throw new NotFoundException('Ambassador not found');
        const updated = await tx.ambassador.update({
          where: { id },
          data: {
            ...(dto.name !== undefined && { name: dto.name.trim() }),
            ...(dto.email !== undefined && { email: dto.email.trim().toLowerCase() }),
            ...(dto.status !== undefined && { status: dto.status }),
            ...(dto.linkEnabled !== undefined && { linkEnabled: dto.linkEnabled }),
            ...(dto.registrationRateNaira !== undefined
              && { registrationRateNaira: BigInt(dto.registrationRateNaira) }),
            ...(dto.activationRateNaira !== undefined
              && { activationRateNaira: BigInt(dto.activationRateNaira) }),
          },
        });
        await adminAudit(tx, request, 'admin.ambassadors.update', 'ambassador', id, {
          before: {
            name: current.name,
            email: current.email,
            status: current.status,
            linkEnabled: current.linkEnabled,
            registrationRateNaira: current.registrationRateNaira.toString(),
            activationRateNaira: current.activationRateNaira.toString(),
          },
          after: {
            name: updated.name,
            email: updated.email,
            status: updated.status,
            linkEnabled: updated.linkEnabled,
            registrationRateNaira: updated.registrationRateNaira.toString(),
            activationRateNaira: updated.activationRateNaira.toString(),
          },
        });
        return ambassadorView(updated);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('An ambassador with this email already exists');
      }
      throw error;
    }
  }

  async referralHistory(id: string, query: AdminPageQueryDto, request: PlatformAdminRequest) {
    const ambassador = await this.prisma.ambassador.findUnique({ where: { id }, select: { id: true } });
    if (!ambassador) throw new NotFoundException('Ambassador not found');
    const where: Prisma.AmbassadorReferralWhereInput = { ambassadorId: id };
    const [items, totalItems] = await Promise.all([
      this.prisma.ambassadorReferral.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          referredUser: {
            select: { id: true, name: true, email: true, emailVerifiedAt: true, createdAt: true },
          },
          commissions: { select: { type: true, amountNaira: true, status: true } },
        },
      }),
      this.prisma.ambassadorReferral.count({ where }),
    ]);
    await this.prisma.platformAdminAuditLog.create({
      data: {
        actorId: request.platformAdmin.id,
        action: 'admin.ambassadors.referrals.read',
        resourceType: 'ambassador',
        resourceId: id,
        ipAddress: request.ip,
        userAgent: request.get('user-agent') ?? undefined,
        metadata: { page: query.page, pageSize: query.pageSize, totalItems },
      },
    });
    return {
      items: items.map((item) => ({
        ...item,
        commissions: item.commissions.map((commission) => ({
          ...commission,
          amountNaira: amount(commission.amountNaira),
        })),
      })),
      page: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  async reviewReferral(id: string, dto: ReviewAmbassadorReferralDto, request: PlatformAdminRequest) {
    return this.prisma.$transaction(async (tx) => {
      const referral = await tx.ambassadorReferral.findUnique({ where: { id } });
      if (!referral) throw new NotFoundException('Referral not found');
      const updated = await tx.ambassadorReferral.update({
        where: { id },
        data: {
          riskReviewedAt: new Date(),
          riskReviewedById: request.platformAdmin.id,
          riskCleared: dto.riskCleared,
        },
      });
      await adminAudit(tx, request, 'admin.ambassadors.referral.review', 'ambassador-referral', id, {
        suspicious: referral.suspicious,
        riskReasons: referral.riskReasons,
        riskCleared: dto.riskCleared,
      });
      return updated;
    });
  }

  async createAdjustment(
    ambassadorId: string,
    dto: CreateAmbassadorAdjustmentDto,
    request: PlatformAdminRequest,
  ) {
    if (dto.amountNaira === 0) throw new BadRequestException('Adjustment amount cannot be zero');
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException('An adjustment reason is required');
    return this.prisma.$transaction(async (tx) => {
      const ambassador = await tx.ambassador.findUnique({ where: { id: ambassadorId } });
      if (!ambassador) throw new NotFoundException('Ambassador not found');
      const commission = await tx.ambassadorCommission.create({
        data: {
          ambassadorId,
          type: AmbassadorCommissionType.ADJUSTMENT,
          amountNaira: BigInt(dto.amountNaira),
          status: AmbassadorCommissionStatus.PENDING,
          reason,
          actorId: request.platformAdmin.id,
        },
      });
      await adminAudit(tx, request, 'admin.ambassadors.commission.adjust', 'ambassador-commission', commission.id, {
        ambassadorId,
        amountNaira: commission.amountNaira.toString(),
        reason: commission.reason,
      });
      return { ...commission, amountNaira: amount(commission.amountNaira) };
    });
  }

  async approveCommissions(ambassadorId: string, request: PlatformAdminRequest) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Ambassador" WHERE "id" = ${ambassadorId}::uuid FOR UPDATE`);
      const ambassador = await tx.ambassador.findUnique({ where: { id: ambassadorId }, select: { id: true } });
      if (!ambassador) throw new NotFoundException('Ambassador not found');
      const commissions = await tx.ambassadorCommission.findMany({
        where: {
          ambassadorId,
          status: AmbassadorCommissionStatus.PENDING,
          payoutId: null,
          OR: [
            { type: AmbassadorCommissionType.ADJUSTMENT, referralId: null },
            {
              type: { in: [AmbassadorCommissionType.REGISTRATION, AmbassadorCommissionType.ACTIVATION] },
              referral: {
                is: {
                  riskCleared: true,
                  referredUser: { is: { emailVerifiedAt: { not: null } } },
                },
              },
            },
            {
              type: { in: [AmbassadorCommissionType.REGISTRATION, AmbassadorCommissionType.ACTIVATION] },
              referral: {
                is: {
                  suspicious: false,
                  referredUser: { is: { emailVerifiedAt: { not: null } } },
                },
              },
            },
          ],
        },
        select: { id: true, amountNaira: true },
      });
      if (!commissions.length) {
        return { approvedCount: 0, approvedAmountNaira: '0' };
      }
      const ids = commissions.map(({ id }) => id);
      const approvedAt = new Date();
      await tx.ambassadorCommission.updateMany({
        where: { id: { in: ids }, status: AmbassadorCommissionStatus.PENDING },
        data: {
          status: AmbassadorCommissionStatus.APPROVED,
          approvedAt,
          approvedById: request.platformAdmin.id,
        },
      });
      const approvedAmount = commissions.reduce((sum, item) => sum + item.amountNaira, 0n);
      await adminAudit(tx, request, 'admin.ambassadors.commissions.approve', 'ambassador', ambassadorId, {
        commissionIds: ids,
        approvedCount: commissions.length,
        approvedAmountNaira: approvedAmount.toString(),
      });
      return { approvedCount: commissions.length, approvedAmountNaira: approvedAmount.toString() };
    });
  }

  async createPayout(ambassadorId: string, request: PlatformAdminRequest) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Ambassador" WHERE "id" = ${ambassadorId}::uuid FOR UPDATE`);
      const ambassador = await tx.ambassador.findUnique({ where: { id: ambassadorId }, select: { id: true } });
      if (!ambassador) throw new NotFoundException('Ambassador not found');
      const commissions = await tx.ambassadorCommission.findMany({
        where: {
          ambassadorId,
          status: AmbassadorCommissionStatus.APPROVED,
          payoutId: null,
        },
        select: { id: true, amountNaira: true },
      });
      const total = commissions.reduce((sum, item) => sum + item.amountNaira, 0n);
      if (!commissions.length || total <= 0n) {
        throw new BadRequestException('No positive approved commission balance is available for payout');
      }
      const payout = await tx.ambassadorPayout.create({
        data: {
          ambassadorId,
          amountNaira: total,
          status: AmbassadorPayoutStatus.PENDING,
        },
      });
      await tx.ambassadorCommission.updateMany({
        where: { id: { in: commissions.map(({ id }) => id) }, payoutId: null },
        data: { payoutId: payout.id },
      });
      await adminAudit(tx, request, 'admin.ambassadors.payout.create', 'ambassador-payout', payout.id, {
        ambassadorId,
        amountNaira: total.toString(),
        commissionIds: commissions.map(({ id }) => id),
      });
      return { ...payout, amountNaira: amount(payout.amountNaira) };
    });
  }

  async approvePayout(id: string, request: PlatformAdminRequest) {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.ambassadorPayout.updateMany({
        where: { id, status: AmbassadorPayoutStatus.PENDING },
        data: {
          status: AmbassadorPayoutStatus.APPROVED,
          approvedAt: new Date(),
          approvedById: request.platformAdmin.id,
        },
      });
      if (!updated.count) throw new ConflictException('Payout is not awaiting approval');
      const payout = await tx.ambassadorPayout.findUniqueOrThrow({ where: { id } });
      await adminAudit(tx, request, 'admin.ambassadors.payout.approve', 'ambassador-payout', id, {
        ambassadorId: payout.ambassadorId,
        amountNaira: payout.amountNaira.toString(),
      });
      return { ...payout, amountNaira: amount(payout.amountNaira) };
    });
  }

  async confirmPayout(id: string, dto: ConfirmAmbassadorPayoutDto, request: PlatformAdminRequest) {
    if (!dto.confirmed) throw new BadRequestException('Confirm the completed bank transfer before marking this payout paid');
    const transactionReference = dto.transactionReference.trim();
    if (!transactionReference) throw new BadRequestException('A transaction reference is required');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const updated = await tx.ambassadorPayout.updateMany({
          where: { id, status: AmbassadorPayoutStatus.APPROVED },
          data: {
            status: AmbassadorPayoutStatus.PAID,
            transactionReference,
            paidAt: new Date(),
            paidById: request.platformAdmin.id,
          },
        });
        if (!updated.count) throw new ConflictException('Payout must be approved before transfer confirmation');
        const payout = await tx.ambassadorPayout.findUniqueOrThrow({ where: { id } });
        await tx.ambassadorCommission.updateMany({
          where: { payoutId: id, status: AmbassadorCommissionStatus.APPROVED },
          data: {
            status: AmbassadorCommissionStatus.PAID,
            paidAt: payout.paidAt,
            paidById: request.platformAdmin.id,
          },
        });
        await adminAudit(tx, request, 'admin.ambassadors.payout.confirm', 'ambassador-payout', id, {
          ambassadorId: payout.ambassadorId,
          amountNaira: payout.amountNaira.toString(),
          transactionReference: payout.transactionReference,
          transferConfirmedByAdmin: dto.confirmed,
        });
        return { ...payout, amountNaira: amount(payout.amountNaira) };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('This transaction reference has already been used');
      }
      throw error;
    }
  }
}

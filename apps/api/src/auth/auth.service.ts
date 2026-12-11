import {
  ConflictException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes, randomInt, randomUUID } from 'crypto';
import { isEmail } from 'class-validator';
import {
  Plan,
  Prisma,
  StoredFileStatus,
  User,
  UserAccountStatus,
  WorkspaceMemberStatus,
  WorkspaceRole,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MailerService } from './mailer.service';
import { hashPassword, verifyPassword } from './password';
import { createOpaqueToken, hashToken } from './token';
import { getSessionConfig } from './session-config';
import { PlanCatalogueService } from '../subscriptions/plan-catalogue.service';
import { serializePlanEntitlements } from '../subscriptions/plan-entitlements';
import { creditVerifiedReferral } from '../referrals/referrals.service';
import { createAmbassadorReferralAtSignup } from '../referrals/ambassador-referrals.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { GoogleTokenVerifier } from './google-token-verifier';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
    private readonly plans: PlanCatalogueService,
    @Optional() private readonly workspaces?: WorkspacesService,
    @Optional() private readonly googleVerifier?: GoogleTokenVerifier,
  ) {}

  private requireMailer() {
    if (!this.mailer.isConfigured()) {
      throw new ServiceUnavailableException(
        'Email delivery is unavailable. Configure the SMTP environment variables before using this flow.',
      );
    }
  }

  private async createEmailToken(userId: string, type: 'verify' | 'reset', useLink = false) {
    const raw = type === 'verify' && useLink
      ? createOpaqueToken()
      : type === 'verify' || type === 'reset'
      ? randomInt(100_000, 1_000_000).toString()
      : createOpaqueToken();
    const expiresMinutes = Number(
      type === 'verify' || type === 'reset'
        ? process.env.EMAIL_OTP_TTL_MINUTES ?? 10
        : process.env.PASSWORD_RESET_TTL_MINUTES ?? 30,
    );
    const expiresAt = new Date(Date.now() + expiresMinutes * 60_000);
    const tokenHash = /^\d{6}$/.test(raw) ? hashToken(`${userId}:${raw}`) : hashToken(raw);
    if (type === 'verify') {
      await this.prisma.$transaction([
        this.prisma.verificationToken.deleteMany({ where: { userId } }),
        this.prisma.verificationToken.create({ data: { userId, tokenHash, expiresAt } }),
      ]);
    } else {
      await this.prisma.$transaction([
        this.prisma.passwordResetToken.deleteMany({ where: { userId } }),
        this.prisma.passwordResetToken.create({ data: { userId, tokenHash, expiresAt } }),
      ]);
    }
    return raw;
  }

  async register(input: {
    email: string; password: string; name: string; accountType?: 'PERSONAL' | 'BUSINESS';
    workspaceName?: string; referralCode?: string; registrationIp?: string;
  }) {
    this.requireMailer();
    const skipEmailVerification = this.mailer.isLocalConsoleMode();
    const email = input.email.trim().toLowerCase();
    const passwordHash = await hashPassword(input.password);
    let user;
    try {
      user = await this.prisma.$transaction(async (tx) => {
        const freePlan = await this.plans.getPlan(Plan.FREE, tx);
        const ambassador = input.referralCode
          ? await tx.ambassador.findUnique({
            where: { referralCode: input.referralCode.trim().toUpperCase() },
            select: { id: true },
          })
          : null;
        const inviter = input.referralCode && !ambassador
          ? await tx.user.findUnique({
            where: { referralCode: input.referralCode.trim().toUpperCase() },
            select: { id: true },
          })
          : null;
        if (input.referralCode && !inviter && !ambassador) {
          throw new BadRequestException('Referral code is invalid');
        }
        const created = await tx.user.create({
          data: {
            email,
            name: input.name.trim(),
            passwordHash,
            referralCode: randomUUID().replace(/-/g, '').toUpperCase(),
            ...(inviter ? { referredByUserId: inviter.id } : {}),
            ...(skipEmailVerification ? { emailVerifiedAt: new Date() } : {}),
            subscription: {
              create: {
                plan: Plan.FREE,
                storageLimitBytes: freePlan.storageLimitBytes,
                storageUsedBytes: 0n,
              },
            },
          },
        });
        if (skipEmailVerification && inviter) {
          await creditVerifiedReferral(tx, inviter.id);
        }
        if (ambassador) {
          await createAmbassadorReferralAtSignup(tx, {
            ambassadorId: ambassador.id,
            referredUserId: created.id,
            referredUserEmail: email,
            registrationIp: input.registrationIp,
          });
        }
        if (input.accountType === 'BUSINESS') {
          const workspaceName = input.workspaceName?.replace(/[\u0000-\u001f\u007f]/g, '').trim()
            || `${input.name.trim().replace(/[\u0000-\u001f\u007f]/g, '')}'s workspace`;
          const workspace = await tx.workspace.create({
            data: {
              name: workspaceName,
              ownerUserId: created.id,
              storageLimitBytes: freePlan.storageLimitBytes,
            },
          });
          await tx.workspaceMember.create({
            data: {
              workspaceId: workspace.id, userId: created.id,
              role: WorkspaceRole.OWNER, status: WorkspaceMemberStatus.ACTIVE,
            },
          });
          await tx.auditLog.create({
            data: { workspaceId: workspace.id, actorId: created.id, action: 'WORKSPACE_CREATED', targetType: 'Workspace', targetId: workspace.id },
          });
          return { user: created, workspaceId: workspace.id };
        }
        return { user: created, workspaceId: null };
      }, { maxWait: 10_000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('An account with this email already exists');
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2028') {
        throw new ServiceUnavailableException('Account creation is temporarily busy. Please try again in a moment.');
      }
      throw error;
    }
    if (!skipEmailVerification) {
      const code = await this.createEmailToken(user.user.id, 'verify');
      void this.mailer.sendVerificationCode(email, code).catch(() => {
        this.logger.error('Verification email delivery failed after account creation; retry from the verification page.');
      });
    }
    const acceptedInvitation = skipEmailVerification
      ? await this.tryAcceptInvitation(user.user.id)
      : null;
    const workspaceId = user.workspaceId ?? acceptedInvitation?.workspaceId;
    return {
      id: user.user.id, email: user.user.email, name: user.user.name, emailVerified: skipEmailVerification,
      ...(workspaceId ? { workspaceId } : {}),
    };
  }

  private async tryAcceptInvitation(userId: string) {
    if (!this.workspaces) return null;
    try {
      return await this.workspaces.acceptPendingInvitationForUser(userId);
    } catch {
      // Verification and account creation must still complete if workspace
      // capacity or invitation state changed; the invitation link remains usable.
      this.logger.error('Automatic workspace invitation acceptance failed; the invitation can still be accepted from its link.');
      return null;
    }
  }

  async resendVerification(emailInput: string): Promise<void> {
    this.requireMailer();
    const user = await this.prisma.user.findUnique({ where: { email: emailInput.trim().toLowerCase() } });
    // Keep unknown and already verified addresses indistinguishable.
    if (!user || user.emailVerifiedAt) return;
    await this.sendVerificationCode(user);
  }

  async resendVerificationLinkForUser(userId: string): Promise<boolean> {
    this.requireMailer();
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, emailVerifiedAt: true },
    });
    if (!user) throw new NotFoundException('Customer not found');
    if (user.emailVerifiedAt) return false;
    const token = await this.createEmailToken(user.id, 'verify', true);
    try {
      await this.mailer.sendVerification(user.email, token);
    } catch {
      throw new ServiceUnavailableException('Verification email could not be delivered.');
    }
    return true;
  }

  private async sendVerificationCode(user: { id: string; email: string }): Promise<void> {
    const code = await this.createEmailToken(user.id, 'verify');
    try {
      await this.mailer.sendVerificationCode(user.email, code);
    } catch {
      throw new ServiceUnavailableException('Verification email could not be delivered.');
    }
  }

  async verifyEmail(rawToken: string, userAgent?: string) {
    const tokenHash = hashToken(rawToken);
    const record = await this.prisma.verificationToken.findUnique({ where: { tokenHash } });
    if (!record || record.expiresAt <= new Date()) throw new UnauthorizedException('Verification token is invalid or expired');
    await this.prisma.$transaction(async (tx) => {
      const consumed = await tx.verificationToken.deleteMany({
        where: { tokenHash, userId: record.userId, expiresAt: { gt: new Date() } },
      });
      if (!consumed.count) throw new UnauthorizedException('Verification token is invalid or expired');
      const verifiedUser = await tx.user.update({
        where: { id: record.userId },
        data: { emailVerifiedAt: new Date() },
      });
      await creditVerifiedReferral(tx, verifiedUser?.referredByUserId);
      await tx.verificationToken.deleteMany({ where: { userId: record.userId } });
    });
    const user = await this.prisma.user.findUnique({
      where: { id: record.userId },
      select: { id: true, email: true, name: true, role: true, emailVerifiedAt: true, accountStatus: true },
    });
    if (!user || !user.emailVerifiedAt) throw new UnauthorizedException('Verification token is invalid or expired');
    await this.tryAcceptInvitation(user.id);
    return this.createSession(user, userAgent);
  }

  async verifyEmailCode(emailInput: string, code: string, userAgent?: string) {
    const email = emailInput.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true, role: true, emailVerifiedAt: true, accountStatus: true },
    });
    if (!user || user.emailVerifiedAt) {
      throw new UnauthorizedException('Verification code is invalid or expired');
    }

    const tokenHash = hashToken(`${user.id}:${code}`);
    const now = new Date();
    const verified = await this.prisma.$transaction(async (tx) => {
      const record = await tx.verificationToken.findFirst({
        where: {
          userId: user.id,
          expiresAt: { gt: now },
          failedAttempts: { lt: 5 },
        },
      });

      if (!record) return false;
      if (record.tokenHash !== tokenHash) {
        await tx.verificationToken.updateMany({
          where: { id: record.id, failedAttempts: { lt: 5 }, expiresAt: { gt: now } },
          data: { failedAttempts: { increment: 1 } },
        });
        return false;
      }

      const consumed = await tx.verificationToken.deleteMany({
        where: { id: record.id, expiresAt: { gt: now }, failedAttempts: { lt: 5 } },
      });
      if (!consumed.count) return false;
      const verifiedUser = await tx.user.update({
        where: { id: user.id },
        data: { emailVerifiedAt: now },
      });
      await creditVerifiedReferral(tx, verifiedUser?.referredByUserId);
      await tx.verificationToken.deleteMany({ where: { userId: user.id } });
      return true;
    });

    if (!verified) throw new UnauthorizedException('Verification code is invalid or expired');
    await this.tryAcceptInvitation(user.id);
    return this.createSession({ ...user, emailVerifiedAt: now }, userAgent);
  }

  async login(emailInput: string, password: string, userAgent?: string) {
    const email = emailInput.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    const passwordMatches = user
      ? await verifyPassword(user.passwordHash, password)
      : false;
    if (
      !user
      || !passwordMatches
      || user.accountStatus !== UserAccountStatus.ACTIVE
    ) {
      throw new UnauthorizedException('Email or password is incorrect');
    }
    if (!user.emailVerifiedAt && !this.mailer.isLocalConsoleMode()) {
      throw new ForbiddenException('Verify your email before signing in');
    }
    return this.createSession(user, userAgent);
  }

  async signInWithGoogle(
    input: {
      idToken: string;
      accountType?: 'PERSONAL' | 'BUSINESS';
      workspaceName?: string;
      referralCode?: string;
      registrationIp?: string;
    },
    userAgent?: string,
  ) {
    if (!this.googleVerifier) {
      throw new ServiceUnavailableException('Google sign-in is unavailable');
    }

    let identity;
    try {
      identity = await this.googleVerifier.verify(input.idToken);
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      // Keep token verification errors generic; never return provider diagnostics.
      throw new UnauthorizedException('Google ID token is invalid');
    }
    if (identity.email_verified !== true || typeof identity.email !== 'string') {
      throw new UnauthorizedException('Google ID token is invalid');
    }

    const email = identity.email.trim().toLowerCase();
    if (!email || email.length > 320 || !isEmail(email)) {
      throw new UnauthorizedException('Google ID token is invalid');
    }
    const name = (identity.name ?? '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, 120)
      || email.split('@')[0].slice(0, 120)
      || 'Google user';
    const select = {
      id: true,
      email: true,
      name: true,
      role: true,
      emailVerifiedAt: true,
      accountStatus: true,
    } as const;

    const existing = await this.prisma.user.findUnique({ where: { email }, select });
    if (existing) {
      this.assertGoogleAccountCanSignIn(existing);
      await this.tryAcceptInvitation(existing.id);
      return this.createSession(existing, userAgent);
    }

    // User.passwordHash is mandatory for every account. This random value is
    // never returned or used as a login credential; only its Argon2 hash is stored.
    const passwordHash = await hashPassword(randomBytes(32).toString('base64url'));
    let account: Pick<User, 'id' | 'email' | 'name' | 'role' | 'emailVerifiedAt' | 'accountStatus'>;
    try {
      account = await this.prisma.$transaction(async (tx) => {
        // Recheck inside the transaction so concurrent sign-ups converge on the
        // same account rather than creating duplicate users or subscriptions.
        const concurrentAccount = await tx.user.findUnique({ where: { email }, select });
        if (concurrentAccount) {
          this.assertGoogleAccountCanSignIn(concurrentAccount);
          return concurrentAccount;
        }

        const freePlan = await this.plans.getPlan(Plan.FREE, tx);
        const referralCode = input.referralCode?.trim().toUpperCase();
        const ambassador = referralCode
          ? await tx.ambassador.findUnique({
            where: { referralCode },
            select: { id: true },
          })
          : null;
        const inviter = referralCode && !ambassador
          ? await tx.user.findUnique({
            where: { referralCode },
            select: { id: true },
          })
          : null;
        if (referralCode && !ambassador && !inviter) {
          throw new BadRequestException('Referral code is invalid');
        }

        const user = await tx.user.create({
          data: {
            email,
            name,
            passwordHash,
            referralCode: randomUUID().replace(/-/g, '').toUpperCase(),
            ...(inviter ? { referredByUserId: inviter.id } : {}),
            emailVerifiedAt: new Date(),
            subscription: {
              create: {
                plan: Plan.FREE,
                storageLimitBytes: freePlan.storageLimitBytes,
                storageUsedBytes: 0n,
              },
            },
          },
          select,
        });

        if (inviter) await creditVerifiedReferral(tx, inviter.id);
        if (ambassador) {
          await createAmbassadorReferralAtSignup(tx, {
            ambassadorId: ambassador.id,
            referredUserId: user.id,
            referredUserEmail: email,
            registrationIp: input.registrationIp,
          });
        }

        if (input.accountType === 'BUSINESS') {
          const workspaceName = input.workspaceName?.replace(/[\u0000-\u001f\u007f]/g, '').trim()
            || `${name.replace(/[\u0000-\u001f\u007f]/g, '')}'s workspace`;
          const workspace = await tx.workspace.create({
            data: {
              name: workspaceName,
              ownerUserId: user.id,
              storageLimitBytes: freePlan.storageLimitBytes,
            },
          });
          await tx.workspaceMember.create({
            data: {
              workspaceId: workspace.id,
              userId: user.id,
              role: WorkspaceRole.OWNER,
              status: WorkspaceMemberStatus.ACTIVE,
            },
          });
          await tx.auditLog.create({
            data: {
              workspaceId: workspace.id,
              actorId: user.id,
              action: 'WORKSPACE_CREATED',
              targetType: 'Workspace',
              targetId: workspace.id,
            },
          });
        }
        return user;
      }, { maxWait: 10_000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // A separate transaction may have inserted the same email between our
        // in-transaction check and create. Only sign in if that account is valid.
        const concurrentAccount = await this.prisma.user.findUnique({ where: { email }, select });
        if (concurrentAccount) {
          this.assertGoogleAccountCanSignIn(concurrentAccount);
          await this.tryAcceptInvitation(concurrentAccount.id);
          return this.createSession(concurrentAccount, userAgent);
        }
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2028') {
        throw new ServiceUnavailableException('Account creation is temporarily busy. Please try again in a moment.');
      }
      throw error;
    }

    await this.tryAcceptInvitation(account.id);
    return this.createSession(account, userAgent);
  }

  private assertGoogleAccountCanSignIn(user: {
    emailVerifiedAt: Date | null;
    accountStatus: UserAccountStatus;
  }) {
    if (user.accountStatus !== UserAccountStatus.ACTIVE || !user.emailVerifiedAt) {
      throw new UnauthorizedException('Google sign-in is not available for this account');
    }
  }

  private async createSession(
    user: {
      id: string;
      email: string;
      name: string;
      role: string;
      emailVerifiedAt: Date | null;
      accountStatus: UserAccountStatus;
    },
    userAgent?: string,
  ) {
    const rawToken = createOpaqueToken();
    const ttlDays = getSessionConfig().ttlDays;
    const expiresAt = new Date(Date.now() + ttlDays * 86_400_000);
    const session = await this.prisma.$transaction(async (tx) => {
      // Take a write lock on the account row so that a concurrent suspension
      // either precedes this check or waits and revokes the newly-created session.
      const activeAccount = await tx.user.updateMany({
        where: { id: user.id, accountStatus: UserAccountStatus.ACTIVE },
        data: { updatedAt: new Date() },
      });
      if (!activeAccount.count) {
        throw new UnauthorizedException('Email or password is incorrect');
      }
      const [session, workspace] = await Promise.all([
        tx.session.create({
          data: {
            userId: user.id,
            tokenHash: hashToken(rawToken),
            expiresAt,
            userAgent: userAgent?.slice(0, 512) ?? null,
          },
        }),
        tx.workspaceMember.findFirst({
          where: { userId: user.id, status: WorkspaceMemberStatus.ACTIVE },
          orderBy: { joinedAt: 'asc' },
          select: { workspaceId: true },
        }),
      ]);
      return { session, workspaceId: workspace?.workspaceId ?? null };
    });
    return {
      token: rawToken,
      expiresAt,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        emailVerified: Boolean(user.emailVerifiedAt),
      },
      sessionId: session.session.id,
      workspaceId: session.workspaceId,
    };
  }

  async logout(sessionId: string): Promise<void> {
    await this.prisma.session.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
  }

  async requestPasswordReset(emailInput: string): Promise<void> {
    this.requireMailer();
    const user = await this.prisma.user.findUnique({ where: { email: emailInput.trim().toLowerCase() } });
    if (!user) return;
    await this.sendPasswordResetCode(user);
  }

  async requestPasswordResetForUser(userId: string): Promise<void> {
    this.requireMailer();
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true },
    });
    if (!user) throw new NotFoundException('Customer not found');
    await this.sendPasswordResetCode(user);
  }

  private async sendPasswordResetCode(user: { id: string; email: string }): Promise<void> {
    const code = await this.createEmailToken(user.id, 'reset');
    try {
      await this.mailer.sendPasswordResetCode(user.email, code);
    } catch {
      throw new ServiceUnavailableException('Password reset email could not be delivered.');
    }
  }

  async resetPassword(rawToken: string, password: string): Promise<void> {
    const tokenHash = hashToken(rawToken);
    const record = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash } });
    if (!record || record.expiresAt <= new Date()) throw new UnauthorizedException('Reset token is invalid or expired');
    const passwordHash = await hashPassword(password);
    await this.prisma.$transaction(async (tx) => {
      const consumed = await tx.passwordResetToken.deleteMany({
        where: { tokenHash, userId: record.userId, expiresAt: { gt: new Date() } },
      });
      if (!consumed.count) throw new UnauthorizedException('Reset token is invalid or expired');
      await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
      await tx.passwordResetToken.deleteMany({ where: { userId: record.userId } });
      await tx.session.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    });
  }

  async resetPasswordWithCode(emailInput: string, code: string, password: string): Promise<void> {
    const email = emailInput.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (!user) throw new UnauthorizedException('Reset code is invalid or expired');

    const now = new Date();
    const record = await this.prisma.passwordResetToken.findFirst({
      where: { userId: user.id, expiresAt: { gt: now }, failedAttempts: { lt: 5 } },
    });
    if (!record) throw new UnauthorizedException('Reset code is invalid or expired');

    if (record.tokenHash !== hashToken(`${user.id}:${code}`)) {
      await this.prisma.passwordResetToken.updateMany({
        where: { id: record.id, failedAttempts: { lt: 5 }, expiresAt: { gt: now } },
        data: { failedAttempts: { increment: 1 } },
      });
      throw new UnauthorizedException('Reset code is invalid or expired');
    }

    const passwordHash = await hashPassword(password);
    await this.prisma.$transaction(async (tx) => {
      const consumed = await tx.passwordResetToken.deleteMany({
        where: { id: record.id, expiresAt: { gt: new Date() }, failedAttempts: { lt: 5 } },
      });
      if (!consumed.count) throw new UnauthorizedException('Reset code is invalid or expired');
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      await tx.passwordResetToken.deleteMany({ where: { userId: user.id } });
      await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    });
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !(await verifyPassword(user.passwordHash, currentPassword))) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    const passwordHash = await hashPassword(newPassword);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
      this.prisma.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, email: true, name: true, role: true, emailVerifiedAt: true, createdAt: true },
    });
    return { ...user, emailVerified: Boolean(user.emailVerifiedAt), emailVerifiedAt: undefined };
  }

  async updateProfile(userId: string, name: string) {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { name: name.trim() },
      select: { id: true, email: true, name: true, emailVerifiedAt: true },
    });
    return { id: user.id, email: user.email, name: user.name, emailVerified: Boolean(user.emailVerifiedAt) };
  }

  async listSessions(userId: string, currentSessionId: string) {
    const sessions = await this.prisma.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true, lastSeenAt: true, userAgent: true },
    });
    return {
      sessions: sessions.map((session) => ({
        id: session.id,
        current: session.id === currentSessionId,
        createdAt: session.createdAt,
        lastSeenAt: session.lastSeenAt,
        ...(session.userAgent ? { userAgent: session.userAgent } : {}),
      })),
    };
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const result = await this.prisma.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (!result.count) throw new NotFoundException('Session not found');
  }

  async getSubscription(userId: string) {
    const subscription = await this.prisma.subscription.findUniqueOrThrow({ where: { userId } });
    const plan = await this.plans.currentPlan(subscription);
    const entitlements = await this.plans.getEntitlements(plan);
    return {
      plan: plan.toLowerCase(),
      currentPeriodStart: subscription.currentPeriodStart,
      currentPeriodEnd: subscription.currentPeriodEnd,
      autoRenew: false,
      entitlements: serializePlanEntitlements(entitlements),
      storage: {
        usedBytes: subscription.storageUsedBytes.toString(),
        reservedBytes: subscription.storageReservedBytes.toString(),
        limitBytes: entitlements.storageLimitBytes.toString(),
        maxUploadBytes: entitlements.maxUploadBytes.toString(),
        availableBytes: (
          entitlements.storageLimitBytes
          - subscription.storageUsedBytes
          - subscription.storageReservedBytes
        ).toString(),
      },
    };
  }

  async getDashboard(userId: string) {
    const [user, subscription, documentsCount, recentFiles, recentFolders] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { id: true, name: true, email: true, emailVerifiedAt: true },
      }),
      this.getSubscription(userId),
      this.prisma.storedFile.count({ where: { userId, status: StoredFileStatus.READY, deletedAt: null } }),
      this.prisma.storedFile.findMany({
        where: {
          userId, workspaceId: null, eventId: null, status: StoredFileStatus.READY, deletedAt: null,
        },
        orderBy: { updatedAt: 'desc' },
        take: 6,
        select: {
          id: true, originalName: true, mimeType: true, sizeBytes: true, folderId: true, createdAt: true, updatedAt: true,
          folder: { select: { name: true } },
        },
      }),
      this.prisma.folder.findMany({
        where: { userId, workspaceId: null },
        orderBy: { updatedAt: 'desc' },
        take: 6,
        select: { id: true, name: true, parentFolderId: true, createdAt: true, updatedAt: true },
      }),
    ]);
    const recentActivity = [
      ...recentFiles.map((file) => ({
        type: 'file' as const,
        id: file.id,
        name: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes.toString(),
        folderId: file.folderId,
        folderName: file.folder?.name ?? null,
        createdAt: file.createdAt,
        updatedAt: file.updatedAt,
      })),
      ...recentFolders.map((folder) => ({
        type: 'folder' as const,
        id: folder.id,
        name: folder.name,
        parentFolderId: folder.parentFolderId,
        createdAt: folder.createdAt,
        updatedAt: folder.updatedAt,
      })),
    ]
      .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())
      .slice(0, 6);
    return {
      user: { id: user.id, name: user.name, email: user.email, emailVerified: Boolean(user.emailVerifiedAt) },
      subscription,
      overview: {
        documentsCount,
        recentActivity,
      },
    };
  }
}

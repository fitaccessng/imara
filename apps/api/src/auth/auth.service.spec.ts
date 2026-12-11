jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  class MockLogger {
    error() {}
  }
  return {
    Injectable: () => (target: unknown) => target,
    Optional: () => () => undefined,
    ConflictException: MockHttpException,
    ForbiddenException: MockHttpException,
    Logger: MockLogger,
    NotFoundException: MockHttpException,
    ServiceUnavailableException: MockHttpException,
    UnauthorizedException: MockHttpException,
  };
});

jest.mock('./password', () => ({
  hashPassword: jest.fn(),
  verifyPassword: jest.fn(),
}));

import {
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthService } from './auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { MailerService } from './mailer.service';
import { hashPassword, verifyPassword } from './password';
import { hashToken } from './token';
const planService = {
  getPlan: jest.fn(async (plan: unknown, client: any) => (
    client.planCatalogue.findUnique({ where: { plan } })
  )),
  getEntitlements: jest.fn(),
  requireFeature: jest.fn(),
};

describe('registration and login', () => {
  const user = {
    id: 'user-id',
    email: 'person@example.com',
    name: 'Person Example',
    role: 'USER',
    accountStatus: 'ACTIVE',
    passwordHash: 'stored-hash',
    emailVerifiedAt: new Date('2026-11-01T10:00:00.000Z'),
  };
  const userFindUnique = jest.fn();
  const sessionCreate = jest.fn();
  const accountLock = jest.fn();
  const workspaceFindFirst = jest.fn();
  const prisma = {
    user: { findUnique: userFindUnique },
    session: { create: sessionCreate },
    $transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      user: { updateMany: accountLock },
      session: { create: sessionCreate },
      workspaceMember: { findFirst: workspaceFindFirst },
    })),
  } as unknown as PrismaService;
  const service = new AuthService(
    prisma,
    { isLocalConsoleMode: () => false } as unknown as MailerService,
    planService as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('dashboard recent cloud library', () => {
    const fileFindMany = jest.fn();
    const folderFindMany = jest.fn();
    const service = new AuthService(
      {
        user: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'user-id',
            name: 'Person Example',
            email: 'person@example.com',
            emailVerifiedAt: new Date('2026-11-01T10:00:00.000Z'),
          }),
        },
        storedFile: {
          count: jest.fn().mockResolvedValue(10),
          findMany: fileFindMany,
        },
        folder: { findMany: folderFindMany },
      } as unknown as PrismaService,
      {} as MailerService,
      planService as never,
    );

    beforeEach(() => {
      jest.clearAllMocks();
      jest.spyOn(service, 'getSubscription').mockResolvedValue({} as never);
    });

    it('combines recently updated personal files and folders and caps the result at six', async () => {
      const updatedAt = (day: number) => new Date(`2026-11-${String(day).padStart(2, '0')}T12:00:00.000Z`);
      fileFindMany.mockResolvedValue([
        { id: 'file-1', originalName: 'Latest.pdf', mimeType: 'application/pdf', sizeBytes: 120n, folderId: null, folder: null, createdAt: updatedAt(1), updatedAt: updatedAt(17) },
        { id: 'file-2', originalName: 'Older.pdf', mimeType: 'application/pdf', sizeBytes: 130n, folderId: null, folder: null, createdAt: updatedAt(2), updatedAt: updatedAt(15) },
        { id: 'file-3', originalName: 'Middle.pdf', mimeType: 'application/pdf', sizeBytes: 140n, folderId: null, folder: null, createdAt: updatedAt(3), updatedAt: updatedAt(13) },
      ]);
      folderFindMany.mockResolvedValue([
        { id: 'folder-1', name: 'Recent folder', parentFolderId: null, createdAt: updatedAt(4), updatedAt: updatedAt(16) },
        { id: 'folder-2', name: 'Old folder', parentFolderId: null, createdAt: updatedAt(5), updatedAt: updatedAt(11) },
        { id: 'folder-3', name: 'Another folder', parentFolderId: null, createdAt: updatedAt(6), updatedAt: updatedAt(14) },
      ]);

      const result = await service.getDashboard('user-id');

      expect(result.overview.recentActivity).toHaveLength(6);
      expect(result.overview.recentActivity.map(({ id }) => id)).toEqual([
        'file-1', 'folder-1', 'file-2', 'folder-3', 'file-3', 'folder-2',
      ]);
      expect(result.overview.recentActivity[0]).toMatchObject({
        type: 'file',
        name: 'Latest.pdf',
        sizeBytes: '120',
        updatedAt: updatedAt(17),
      });
      expect(fileFindMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ userId: 'user-id', workspaceId: null, eventId: null }),
        orderBy: { updatedAt: 'desc' },
        take: 6,
      }));
      expect(folderFindMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { userId: 'user-id', workspaceId: null },
        orderBy: { updatedAt: 'desc' },
        take: 6,
      }));
    });
  });

  it('creates a server-side session with only a token digest after verified credentials', async () => {
    userFindUnique.mockResolvedValue(user);
    accountLock.mockResolvedValue({ count: 1 });
    sessionCreate.mockResolvedValue({ id: 'session-id' });
    workspaceFindFirst.mockResolvedValue({ workspaceId: 'workspace-id' });
    jest.mocked(verifyPassword).mockResolvedValue(true);

    const result = await service.login(' PERSON@example.com ', 'correct password', 'Browser/1');

    expect(result.user).toEqual({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      emailVerified: true,
    });
    expect(result.workspaceId).toBe('workspace-id');
    expect(sessionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: user.id,
        tokenHash: hashToken(result.token),
        userAgent: 'Browser/1',
      }),
    });
    expect(sessionCreate.mock.calls[0][0].data.tokenHash).not.toBe(result.token);
    expect(sessionCreate.mock.calls[0][0].data.expiresAt).toEqual(result.expiresAt);
    expect(accountLock).toHaveBeenCalledWith({
      where: { id: user.id, accountStatus: 'ACTIVE' },
      data: { updatedAt: expect.any(Date) },
    });
  });

  it('rejects invalid credentials and unverified accounts without creating sessions', async () => {
    userFindUnique.mockResolvedValue(user);
    jest.mocked(verifyPassword).mockResolvedValue(false);
    await expect(service.login(user.email, 'wrong password')).rejects.toBeInstanceOf(UnauthorizedException);

    jest.mocked(verifyPassword).mockResolvedValue(true);
    userFindUnique.mockResolvedValue({ ...user, emailVerifiedAt: null });
    await expect(service.login(user.email, 'correct password')).rejects.toBeInstanceOf(ForbiddenException);
    expect(sessionCreate).not.toHaveBeenCalled();
  });

  it('rejects suspended accounts and a suspension racing with session creation', async () => {
    userFindUnique.mockResolvedValue({ ...user, accountStatus: 'SUSPENDED' });
    jest.mocked(verifyPassword).mockResolvedValue(true);
    await expect(service.login(user.email, 'correct password'))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(sessionCreate).not.toHaveBeenCalled();

    userFindUnique.mockResolvedValue(user);
    accountLock.mockResolvedValue({ count: 0 });
    await expect(service.login(user.email, 'correct password'))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(sessionCreate).not.toHaveBeenCalled();
  });

  it('allows existing unverified accounts to sign in only in local console mode', async () => {
    userFindUnique.mockResolvedValue({ ...user, emailVerifiedAt: null });
    accountLock.mockResolvedValue({ count: 1 });
    sessionCreate.mockResolvedValue({ id: 'local-session-id' });
    workspaceFindFirst.mockResolvedValue(null);
    jest.mocked(verifyPassword).mockResolvedValue(true);
    const localService = new AuthService(
      prisma,
      { isLocalConsoleMode: () => true } as unknown as MailerService,
      planService as never,
    );

    const result = await localService.login(user.email, 'correct password');

    expect(result.user.emailVerified).toBe(false);
    expect(result.workspaceId).toBeNull();
    expect(sessionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: user.id }),
    });
  });

  it('refuses registration until SMTP is configured', async () => {
    const unconfiguredMailer = { isConfigured: () => false } as unknown as MailerService;
    const transaction = jest.fn();
    const noDatabaseWrites = { $transaction: transaction } as unknown as PrismaService;
    const registrationService = new AuthService(noDatabaseWrites, unconfiguredMailer, planService as never);

    await expect(registrationService.register({
      email: user.email,
      password: 'a sufficiently long password',
      name: user.name,
    })).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('marks accounts verified without sending verification email in local console mode', async () => {
    const userCreate = jest.fn().mockImplementation(({ data }) => ({
      ...data,
      id: user.id,
      emailVerifiedAt: data.emailVerifiedAt,
    }));
    const transaction = jest.fn(async (
      callback: (tx: {
        user: { create: typeof userCreate };
        planCatalogue: { findUnique: jest.Mock };
      }) => Promise<unknown>,
    ) => callback({
      user: { create: userCreate },
      planCatalogue: {
        findUnique: jest.fn().mockResolvedValue({ storageLimitBytes: 12_345n }),
      },
    }));
    const localMailer = {
      isConfigured: () => true,
      isLocalConsoleMode: () => true,
      sendVerification: jest.fn(),
    } as unknown as MailerService;
    const registrationService = new AuthService(
      { $transaction: transaction } as unknown as PrismaService,
      localMailer,
      planService as never,
    );
    jest.mocked(hashPassword).mockResolvedValue('stored-hash');

    const result = await registrationService.register({
      email: user.email,
      password: 'a sufficiently long password',
      name: user.name,
    });

    expect(userCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        emailVerifiedAt: expect.any(Date),
        subscription: {
          create: {
            plan: 'FREE',
            storageLimitBytes: 12_345n,
            storageUsedBytes: 0n,
          },
        },
      }),
    }));
    expect(result.emailVerified).toBe(true);
    expect(localMailer.sendVerification).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000 });
  });

  it('persists an active ambassador code and registration reward during account creation', async () => {
    const userCreate = jest.fn().mockResolvedValue({
      ...user,
      emailVerifiedAt: new Date(),
    });
    const referralCreate = jest.fn().mockResolvedValue({
      id: 'ambassador-referral-id',
      registrationRewardNaira: 500n,
    });
    const commissionCreate = jest.fn().mockResolvedValue({});
    const tx = {
      planCatalogue: { findUnique: jest.fn().mockResolvedValue({ storageLimitBytes: 12_345n }) },
      ambassador: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'ambassador-id',
          email: 'influencer@example.com',
          referralCode: 'AMB123ABC',
          status: 'ACTIVE',
          linkEnabled: true,
          registrationRateNaira: 500n,
          activationRateNaira: 2500n,
        }),
      },
      ambassadorProgramConfig: {
        upsert: jest.fn().mockResolvedValue({ active: true }),
      },
      ambassadorReferral: {
        findMany: jest.fn().mockResolvedValue([]),
        create: referralCreate,
        updateMany: jest.fn(),
      },
      ambassadorCommission: { create: commissionCreate },
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: { create: userCreate },
    };
    const transaction = jest.fn(async (
      callback: (client: typeof tx) => Promise<unknown>,
    ) => callback(tx));
    const localMailer = {
      isConfigured: () => true,
      isLocalConsoleMode: () => true,
    } as unknown as MailerService;
    const registrationService = new AuthService(
      { $transaction: transaction } as unknown as PrismaService,
      localMailer,
      planService as never,
    );
    jest.mocked(hashPassword).mockResolvedValue('stored-hash');

    await registrationService.register({
      email: user.email,
      password: 'a sufficiently long password',
      name: user.name,
      referralCode: 'AMB123ABC',
      registrationIp: '192.0.2.10',
    });

    expect(tx.ambassador.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { referralCode: 'AMB123ABC' },
    }));
    expect(referralCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        ambassadorId: 'ambassador-id',
        referredUserId: user.id,
        referralCode: 'AMB123ABC',
      }),
    }));
    expect(commissionCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        referredUserId: user.id,
        type: 'REGISTRATION',
        amountNaira: 500n,
        status: 'PENDING',
      }),
    }));
  });

  it('returns registration while verification email delivery is still pending', async () => {
    const userCreate = jest.fn().mockResolvedValue({
      ...user,
      emailVerifiedAt: null,
    });
    const tx = {
      user: { create: userCreate },
      planCatalogue: {
        findUnique: jest.fn().mockResolvedValue({ storageLimitBytes: 12_345n }),
      },
    };
    const verificationToken = {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({}),
    };
    const transaction = jest.fn((operation: unknown) => {
      if (typeof operation === 'function') return operation(tx);
      return Promise.all(operation as Promise<unknown>[]);
    });
    const sendVerificationCode = jest.fn(() => new Promise<void>(() => {}));
    const registrationService = new AuthService(
      { $transaction: transaction, verificationToken } as unknown as PrismaService,
      {
        isConfigured: () => true,
        isLocalConsoleMode: () => false,
        sendVerificationCode,
      } as unknown as MailerService,
      planService as never,
    );
    jest.mocked(hashPassword).mockResolvedValue('stored-hash');

    await expect(registrationService.register({
      email: user.email,
      password: 'a sufficiently long password',
      name: user.name,
    })).resolves.toMatchObject({ emailVerified: false });

    expect(sendVerificationCode).toHaveBeenCalledWith(user.email, expect.stringMatching(/^\d{6}$/));
  });

  it('returns a retryable response when the database cannot start a registration transaction', async () => {
    const transactionError = new Prisma.PrismaClientKnownRequestError(
      'Transaction API error: Unable to start a transaction in the given time.',
      { code: 'P2028', clientVersion: '7.10.1' },
    );
    const transaction = jest.fn().mockRejectedValue(transactionError);
    const registrationService = new AuthService(
      { $transaction: transaction } as unknown as PrismaService,
      {
        isConfigured: () => true,
        isLocalConsoleMode: () => false,
      } as unknown as MailerService,
      planService as never,
    );
    jest.mocked(hashPassword).mockResolvedValue('stored-hash');

    await expect(registrationService.register({
      email: user.email,
      password: 'a sufficiently long password',
      name: user.name,
    })).rejects.toMatchObject({
      message: 'Account creation is temporarily busy. Please try again in a moment.',
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000 });
  });
});

describe('session management', () => {
  const createdAt = new Date('2026-11-01T10:00:00.000Z');
  const lastSeenAt = new Date('2026-11-06T00:00:00.000Z');
  const sessionFindMany = jest.fn();
  const sessionUpdateMany = jest.fn();
  const service = new AuthService(
    { session: { findMany: sessionFindMany, updateMany: sessionUpdateMany } } as unknown as PrismaService,
    {} as MailerService,
    planService as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('returns only active owned sessions with current, timestamps and optional user agent', async () => {
    sessionFindMany.mockResolvedValue([
      { id: 'current-id', createdAt, lastSeenAt, userAgent: 'Browser/1' },
      { id: 'other-id', createdAt, lastSeenAt, userAgent: null },
    ]);

    await expect(service.listSessions('owner-id', 'current-id')).resolves.toEqual({
      sessions: [
        { id: 'current-id', current: true, createdAt, lastSeenAt, userAgent: 'Browser/1' },
        { id: 'other-id', current: false, createdAt, lastSeenAt },
      ],
    });

    expect(sessionFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: 'owner-id', revokedAt: null }),
    }));
  });

  it('scopes revocation to the owner and returns not-found for another user session', async () => {
    sessionUpdateMany.mockResolvedValue({ count: 0 });

    await expect(service.revokeSession('owner-id', 'someone-elses-session'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(sessionUpdateMany).toHaveBeenCalledWith({
      where: { id: 'someone-elses-session', userId: 'owner-id', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  describe('Google sign-in', () => {
    const identity = {
      email: '  GOOGLE.USER@EXAMPLE.COM ',
      email_verified: true,
      name: ' Google User ',
    };
    const verifiedAt = new Date('2026-11-01T10:00:00.000Z');
    const createdUser = {
      id: 'google-user-id',
      email: 'google.user@example.com',
      name: 'Google User',
      role: 'USER',
      accountStatus: 'ACTIVE',
      emailVerifiedAt: verifiedAt,
    };
    const lookup = jest.fn();
    const txLookup = jest.fn();
    const createUser = jest.fn();
    const accountLock = jest.fn();
    const sessionCreate = jest.fn();
    const workspaceFindFirst = jest.fn();
    const workspaceCreate = jest.fn();
    const workspaceMemberCreate = jest.fn();
    const auditLogCreate = jest.fn();
    const ambassadorFindUnique = jest.fn();
    const ambassadorProgramUpsert = jest.fn();
    const ambassadorReferralFindMany = jest.fn();
    const ambassadorReferralCreate = jest.fn();
    const ambassadorCommissionCreate = jest.fn();
    const queryRaw = jest.fn();
    const planFindUnique = jest.fn();
    const tx = {
      user: {
        findUnique: txLookup,
        create: createUser,
        updateMany: accountLock,
      },
      ambassador: { findUnique: ambassadorFindUnique },
      ambassadorProgramConfig: { upsert: ambassadorProgramUpsert },
      ambassadorReferral: {
        findMany: ambassadorReferralFindMany,
        create: ambassadorReferralCreate,
        updateMany: jest.fn(),
      },
      ambassadorCommission: { create: ambassadorCommissionCreate },
      planCatalogue: { findUnique: planFindUnique },
      session: { create: sessionCreate },
      workspaceMember: { findFirst: workspaceFindFirst, create: workspaceMemberCreate },
      workspace: { create: workspaceCreate },
      auditLog: { create: auditLogCreate },
      $queryRaw: queryRaw,
    };
    const transaction = jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx));
    const verify = jest.fn();
    const acceptPendingInvitationForUser = jest.fn();
    let googleService: AuthService;

    beforeEach(() => {
      jest.clearAllMocks();
      lookup.mockResolvedValue(null);
      txLookup.mockResolvedValue(null);
      createUser.mockResolvedValue(createdUser);
      accountLock.mockResolvedValue({ count: 1 });
      sessionCreate.mockResolvedValue({ id: 'google-session-id' });
      workspaceFindFirst.mockResolvedValue(null);
      planFindUnique.mockResolvedValue({ storageLimitBytes: 1234n });
      ambassadorFindUnique.mockResolvedValue(null);
      ambassadorProgramUpsert.mockResolvedValue({ active: true });
      ambassadorReferralFindMany.mockResolvedValue([]);
      ambassadorReferralCreate.mockResolvedValue({
        id: 'ambassador-referral-id',
        registrationRewardNaira: 500n,
      });
      ambassadorCommissionCreate.mockResolvedValue({});
      queryRaw.mockResolvedValue([]);
      verify.mockResolvedValue(identity);
      acceptPendingInvitationForUser.mockResolvedValue(null);
      jest.mocked(hashPassword).mockResolvedValue('random-password-hash');

      googleService = new AuthService(
        {
          user: { findUnique: lookup },
          $transaction: transaction,
        } as unknown as PrismaService,
        {} as MailerService,
        planService as never,
        { acceptPendingInvitationForUser } as never,
        { verify } as never,
      );
    });

    it('creates a verified personal free account, accepts a pending invitation, and creates a session', async () => {
      const result = await googleService.signInWithGoogle({ idToken: 'opaque-google-id-token' }, 'Browser/1');

      expect(verify).toHaveBeenCalledWith('opaque-google-id-token');
      expect(hashPassword).toHaveBeenCalledWith(expect.any(String));
      const generatedPassword = jest.mocked(hashPassword).mock.calls[0][0];
      expect(generatedPassword).toHaveLength(43);
      expect(createUser).toHaveBeenCalledWith({
        data: expect.objectContaining({
          email: 'google.user@example.com',
          name: 'Google User',
          passwordHash: 'random-password-hash',
          referralCode: expect.stringMatching(/^[A-F0-9]{32}$/),
          emailVerifiedAt: expect.any(Date),
          subscription: {
            create: {
              plan: 'FREE',
              storageLimitBytes: 1234n,
              storageUsedBytes: 0n,
            },
          },
        }),
        select: expect.any(Object),
      });
      expect(acceptPendingInvitationForUser).toHaveBeenCalledWith(createdUser.id);
      expect(sessionCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: createdUser.id,
          tokenHash: expect.any(String),
          userAgent: 'Browser/1',
        }),
      });
      expect(result.user).toEqual({
        id: createdUser.id,
        email: createdUser.email,
        name: createdUser.name,
        role: createdUser.role,
        emailVerified: true,
      });
      expect(result.user).not.toHaveProperty('passwordHash');
      expect(result).not.toHaveProperty('google');
    });

    it('signs in an existing verified active account and handles pending invitations', async () => {
      lookup.mockResolvedValue(createdUser);

      await googleService.signInWithGoogle({
        idToken: 'opaque-google-id-token',
        accountType: 'BUSINESS',
        workspaceName: 'Ignored metadata',
        referralCode: 'AMB123ABC',
        registrationIp: '192.0.2.10',
      });

      expect(createUser).not.toHaveBeenCalled();
      expect(transaction).toHaveBeenCalledTimes(1); // Session creation only; no signup transaction.
      expect(workspaceCreate).not.toHaveBeenCalled();
      expect(ambassadorFindUnique).not.toHaveBeenCalled();
      expect(acceptPendingInvitationForUser).toHaveBeenCalledWith(createdUser.id);
      expect(sessionCreate).toHaveBeenCalled();
    });

    it('preserves service-unavailable when Google sign-in is not configured', async () => {
      verify.mockRejectedValue(new ServiceUnavailableException('Google sign-in is unavailable'));

      await expect(googleService.signInWithGoogle({ idToken: 'opaque-google-id-token' }))
        .rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(lookup).not.toHaveBeenCalled();
    });

    it('creates business workspace and ambassador referral attribution for a new Google signup', async () => {
      const ambassador = {
        id: 'ambassador-id',
        email: 'referrer@example.com',
        referralCode: 'AMB123ABC',
        status: 'ACTIVE',
        linkEnabled: true,
        registrationRateNaira: 500n,
        activationRateNaira: 2500n,
      };
      ambassadorFindUnique
        .mockResolvedValueOnce({ id: ambassador.id })
        .mockResolvedValueOnce(ambassador);
      workspaceCreate.mockResolvedValue({ id: 'business-workspace-id' });
      workspaceFindFirst.mockResolvedValue({ workspaceId: 'business-workspace-id' });

      const originalIpHashSecret = process.env.REFERRAL_IP_HASH_SECRET;
      process.env.REFERRAL_IP_HASH_SECRET = 'test-secret';
      try {
        const result = await googleService.signInWithGoogle({
          idToken: 'opaque-google-id-token',
          accountType: 'BUSINESS',
          workspaceName: '  Acme workspace  ',
          referralCode: 'amb123abc',
          registrationIp: '192.0.2.10',
        });

        expect(ambassadorFindUnique).toHaveBeenNthCalledWith(1, {
          where: { referralCode: 'AMB123ABC' },
          select: { id: true },
        });
        expect(ambassadorReferralCreate).toHaveBeenCalledWith({
          data: expect.objectContaining({
            ambassadorId: 'ambassador-id',
            referredUserId: createdUser.id,
            referralCode: 'AMB123ABC',
            registrationIpHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          }),
        });
        expect(workspaceCreate).toHaveBeenCalledWith({
          data: {
            name: 'Acme workspace',
            ownerUserId: createdUser.id,
            storageLimitBytes: 1234n,
          },
        });
        expect(workspaceMemberCreate).toHaveBeenCalledWith({
          data: {
            workspaceId: 'business-workspace-id',
            userId: createdUser.id,
            role: 'OWNER',
            status: 'ACTIVE',
          },
        });
        expect(auditLogCreate).toHaveBeenCalledWith({
          data: {
            workspaceId: 'business-workspace-id',
            actorId: createdUser.id,
            action: 'WORKSPACE_CREATED',
            targetType: 'Workspace',
            targetId: 'business-workspace-id',
          },
        });
        expect(result.workspaceId).toBe('business-workspace-id');
      } finally {
        if (originalIpHashSecret === undefined) delete process.env.REFERRAL_IP_HASH_SECRET;
        else process.env.REFERRAL_IP_HASH_SECRET = originalIpHashSecret;
      }
    });

    it('resolves a concurrent email-unique conflict to the verified account instead of creating duplicates', async () => {
      lookup.mockResolvedValueOnce(null).mockResolvedValueOnce(createdUser);
      createUser.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('duplicate email', {
        code: 'P2002',
        clientVersion: 'test',
      }));

      await googleService.signInWithGoogle({ idToken: 'opaque-google-id-token' });

      expect(createUser).toHaveBeenCalledTimes(1);
      expect(acceptPendingInvitationForUser).toHaveBeenCalledWith(createdUser.id);
      expect(sessionCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: createdUser.id }),
      });
    });

    it.each([
      [{ ...identity, email_verified: false }, null],
      [identity, { ...createdUser, emailVerifiedAt: null }],
      [identity, { ...createdUser, accountStatus: 'SUSPENDED' }],
    ])('rejects unverified Google identity, unverified local users, and suspended users', async (verifiedIdentity, localUser) => {
      verify.mockResolvedValue(verifiedIdentity);
      if (localUser) lookup.mockResolvedValue(localUser);

      await expect(googleService.signInWithGoogle({ idToken: 'opaque-google-id-token' }))
        .rejects.toBeInstanceOf(UnauthorizedException);

      expect(createUser).not.toHaveBeenCalled();
      expect(sessionCreate).not.toHaveBeenCalled();
    });
  });

  describe('email OTP verification', () => {
    const userFindUnique = jest.fn();
    const tokenFindFirst = jest.fn();
    const tokenUpdateMany = jest.fn();
    const tokenDeleteMany = jest.fn();
    const userUpdate = jest.fn();
    const accountLock = jest.fn();
    const sessionCreate = jest.fn();
    const workspaceFindFirst = jest.fn();
    const queryRaw = jest.fn();
    const referralCount = jest.fn();
    const referralRewardCreateMany = jest.fn();
    const subscriptionUpdate = jest.fn();
    const acceptPendingInvitation = jest.fn().mockResolvedValue(null);
    const txClient = {
      $queryRaw: queryRaw,
      verificationToken: {
        findFirst: tokenFindFirst,
        updateMany: tokenUpdateMany,
        deleteMany: tokenDeleteMany,
      },
      user: { update: userUpdate, updateMany: accountLock, count: referralCount },
      referralReward: { createMany: referralRewardCreateMany },
      subscription: { update: subscriptionUpdate },
      session: { create: sessionCreate },
      workspaceMember: { findFirst: workspaceFindFirst },
    };
    const transaction = jest.fn(async (callback: (tx: typeof txClient) => Promise<unknown>) => callback(txClient));
    const service = new AuthService(
      {
        user: { findUnique: userFindUnique },
        session: { create: sessionCreate },
        $transaction: transaction,
      } as unknown as PrismaService,
      {} as MailerService,
      planService as never,
      { acceptPendingInvitationForUser: acceptPendingInvitation } as never,
    );

    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('sends an expiring verification link to an unverified account', async () => {
      const sendVerification = jest.fn().mockResolvedValue(undefined);
      const create = jest.fn().mockResolvedValue({});
      const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
      const linkService = new AuthService(
        {
          user: {
            findUnique: jest.fn().mockResolvedValue({
              id: 'user-id',
              email: 'person@example.com',
              emailVerifiedAt: null,
            }),
          },
          verificationToken: { create, deleteMany },
          $transaction: jest.fn().mockResolvedValue([]),
        } as unknown as PrismaService,
        {
          isConfigured: () => true,
          sendVerification,
        } as unknown as MailerService,
        planService as never,
      );

      await expect(linkService.resendVerificationLinkForUser('user-id')).resolves.toBe(true);

      const [email, token] = sendVerification.mock.calls[0];
      expect(email).toBe('person@example.com');
      expect(token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
      expect(create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user-id',
          tokenHash: hashToken(token),
          expiresAt: expect.any(Date),
        }),
      });
    });

    it('consumes a valid code and marks the matching user verified', async () => {
      userFindUnique.mockResolvedValue({
        id: 'user-id',
        email: 'person@example.com',
        name: 'Person Example',
        role: 'USER',
        accountStatus: 'ACTIVE',
        emailVerifiedAt: null,
      });
      tokenFindFirst.mockResolvedValue({ id: 'verification-id', tokenHash: hashToken('user-id:123456') });
      tokenDeleteMany.mockResolvedValue({ count: 1 });
      accountLock.mockResolvedValue({ count: 1 });
      sessionCreate.mockResolvedValue({ id: 'session-id' });
      workspaceFindFirst.mockResolvedValue({ workspaceId: 'workspace-id' });

      const result = await service.verifyEmailCode(' PERSON@example.com ', '123456');

      expect(userFindUnique).toHaveBeenCalledWith({
        where: { email: 'person@example.com' },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          emailVerifiedAt: true,
          accountStatus: true,
        },
      });
      expect(tokenFindFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ userId: 'user-id', failedAttempts: { lt: 5 } }),
      }));
      expect(userUpdate).toHaveBeenCalledWith({
        where: { id: 'user-id' },
        data: { emailVerifiedAt: expect.any(Date) },
      });
      expect(result.user).toEqual({
        id: 'user-id',
        email: 'person@example.com',
        name: 'Person Example',
        role: 'USER',
        emailVerified: true,
      });
      expect(sessionCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 'user-id', tokenHash: hashToken(result.token) }),
      });
      expect(acceptPendingInvitation).toHaveBeenCalledWith('user-id');
    });

    it('credits the inviter when an invited account verifies by code', async () => {
      userFindUnique.mockResolvedValue({
        id: 'user-id',
        email: 'person@example.com',
        name: 'Person Example',
        role: 'USER',
        accountStatus: 'ACTIVE',
        emailVerifiedAt: null,
      });
      tokenFindFirst.mockResolvedValue({ id: 'verification-id', tokenHash: hashToken('user-id:123456') });
      tokenDeleteMany.mockResolvedValue({ count: 1 });
      userUpdate.mockResolvedValue({ referredByUserId: 'inviter-id' });
      accountLock.mockResolvedValue({ count: 1 });
      sessionCreate.mockResolvedValue({ id: 'session-id' });
      workspaceFindFirst.mockResolvedValue(null);
      referralCount.mockResolvedValue(5);
      referralRewardCreateMany.mockResolvedValue({ count: 1 });
      subscriptionUpdate.mockResolvedValue({});

      await service.verifyEmailCode('person@example.com', '123456');

      expect(referralCount).toHaveBeenCalledWith({
        where: { referredByUserId: 'inviter-id', emailVerifiedAt: { not: null } },
      });
      expect(referralRewardCreateMany).toHaveBeenCalledWith({
        data: [{
          inviterUserId: 'inviter-id',
          verifiedReferralCount: 5,
          storageBytes: 1_073_741_824n,
        }],
        skipDuplicates: true,
      });
      expect(subscriptionUpdate).toHaveBeenCalledWith({
        where: { userId: 'inviter-id' },
        data: { storageLimitBytes: { increment: 1_073_741_824n } },
      });
    });

    it('increments the failed-attempt count for an incorrect code', async () => {
      userFindUnique.mockResolvedValue({ id: 'user-id', emailVerifiedAt: null });
      tokenFindFirst.mockResolvedValue({ id: 'verification-id', tokenHash: hashToken('user-id:123456') });
      tokenUpdateMany.mockResolvedValue({ count: 1 });

      await expect(service.verifyEmailCode('person@example.com', '654321'))
        .rejects.toBeInstanceOf(UnauthorizedException);

      expect(tokenUpdateMany).toHaveBeenCalledWith({
        where: { id: 'verification-id', failedAttempts: { lt: 5 }, expiresAt: { gt: expect.any(Date) } },
        data: { failedAttempts: { increment: 1 } },
      });
      expect(userUpdate).not.toHaveBeenCalled();
    });
  });

  describe('password reset OTP', () => {
    const userFindUnique = jest.fn();
    const tokenFindFirst = jest.fn();
    const tokenUpdateMany = jest.fn();
    const tokenDeleteMany = jest.fn();
    const userUpdate = jest.fn();
    const sessionUpdateMany = jest.fn();
    const txClient = {
      passwordResetToken: { deleteMany: tokenDeleteMany },
      user: { update: userUpdate },
      session: { updateMany: sessionUpdateMany },
    };
    const transaction = jest.fn(async (callback: (tx: typeof txClient) => Promise<unknown>) => callback(txClient));
    const service = new AuthService(
      {
        user: { findUnique: userFindUnique },
        passwordResetToken: {
          findFirst: tokenFindFirst,
          updateMany: tokenUpdateMany,
        },
        $transaction: transaction,
      } as unknown as PrismaService,
      {} as MailerService,
      planService as never,
    );

    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('changes the password, consumes the reset code, and revokes sessions', async () => {
      userFindUnique.mockResolvedValue({ id: 'user-id' });
      tokenFindFirst.mockResolvedValue({ id: 'reset-id', tokenHash: hashToken('user-id:123456') });
      tokenDeleteMany.mockResolvedValue({ count: 1 });
      jest.mocked(hashPassword).mockResolvedValue('new-password-hash');

      await service.resetPasswordWithCode(' PERSON@example.com ', '123456', 'a sufficiently long password');

      expect(tokenFindFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ userId: 'user-id', failedAttempts: { lt: 5 } }),
      }));
      expect(userUpdate).toHaveBeenCalledWith({
        where: { id: 'user-id' },
        data: { passwordHash: 'new-password-hash' },
      });
      expect(sessionUpdateMany).toHaveBeenCalledWith({
        where: { userId: 'user-id', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
    });

    it('increments attempts and rejects an incorrect reset code', async () => {
      userFindUnique.mockResolvedValue({ id: 'user-id' });
      tokenFindFirst.mockResolvedValue({ id: 'reset-id', tokenHash: hashToken('user-id:123456') });

      await expect(service.resetPasswordWithCode('person@example.com', '654321', 'a sufficiently long password'))
        .rejects.toBeInstanceOf(UnauthorizedException);

      expect(tokenUpdateMany).toHaveBeenCalledWith({
        where: { id: 'reset-id', failedAttempts: { lt: 5 }, expiresAt: { gt: expect.any(Date) } },
        data: { failedAttempts: { increment: 1 } },
      });
      expect(hashPassword).not.toHaveBeenCalled();
    });

    it('creates and emails a six-digit reset code for a known account', async () => {
      const resetTokenCreate = jest.fn().mockResolvedValue({});
      const resetTokenDeleteMany = jest.fn().mockResolvedValue({ count: 0 });
      const resetTransaction = jest.fn().mockResolvedValue([]);
      const sendPasswordResetCode = jest.fn().mockResolvedValue(undefined);
      const resetService = new AuthService(
        {
          user: { findUnique: jest.fn().mockResolvedValue({ id: 'user-id', email: 'person@example.com' }) },
          passwordResetToken: {
            create: resetTokenCreate,
            deleteMany: resetTokenDeleteMany,
          },
          $transaction: resetTransaction,
        } as unknown as PrismaService,
        {
          isConfigured: () => true,
          sendPasswordResetCode,
        } as unknown as MailerService,
        planService as never,
      );

      await resetService.requestPasswordReset(' PERSON@example.com ');

      const sentCode = sendPasswordResetCode.mock.calls[0][1] as string;
      expect(sentCode).toMatch(/^\d{6}$/);
      expect(sendPasswordResetCode).toHaveBeenCalledWith('person@example.com', sentCode);
      expect(resetTokenCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user-id',
          tokenHash: hashToken(`user-id:${sentCode}`),
          expiresAt: expect.any(Date),
        }),
      });
      expect(resetTransaction).toHaveBeenCalledTimes(1);
    });

    it('sends an audited-admin-requested reset code by customer id', async () => {
      const userFindUniqueById = jest.fn().mockResolvedValue({
        id: 'user-id',
        email: 'person@example.com',
      });
      const sendPasswordResetCode = jest.fn().mockResolvedValue(undefined);
      const resetService = new AuthService(
        {
          user: { findUnique: userFindUniqueById },
          passwordResetToken: {
            create: jest.fn().mockResolvedValue({}),
            deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
          },
          $transaction: jest.fn().mockResolvedValue([]),
        } as unknown as PrismaService,
        {
          isConfigured: () => true,
          sendPasswordResetCode,
        } as unknown as MailerService,
        planService as never,
      );

      await resetService.requestPasswordResetForUser('user-id');

      expect(userFindUniqueById).toHaveBeenCalledWith({
        where: { id: 'user-id' },
        select: { id: true, email: true },
      });
      expect(sendPasswordResetCode).toHaveBeenCalledWith(
        'person@example.com',
        expect.stringMatching(/^\d{6}$/),
      );
    });
  });
});

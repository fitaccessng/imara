jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  return {
    BadRequestException: MockHttpException,
    ConflictException: MockHttpException,
    Injectable: () => (target: unknown) => target,
    Logger: class {
      error = jest.fn();
    },
    NotFoundException: MockHttpException,
    ServiceUnavailableException: MockHttpException,
  };
});

import { AmbassadorReferralsService, createAmbassadorReferralAtSignup, creditAmbassadorActivation } from './ambassador-referrals.service';

describe('ambassador referral attribution and commission ledger', () => {
  const ambassador = {
    id: 'ambassador-id',
    email: 'influencer@example.com',
    referralCode: 'AMB123ABC',
    registrationRateNaira: 500n,
    activationRateNaira: 2500n,
  };

  afterEach(() => {
    delete process.env.REFERRAL_IP_HASH_SECRET;
  });

  it('snapshots rates and writes a single pending registration commission at signup', async () => {
    const referralCreate = jest.fn().mockResolvedValue({
      id: 'referral-id',
      registrationRewardNaira: 500n,
    });
    const commissionCreate = jest.fn().mockResolvedValue({});
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      ambassador: { findUnique: jest.fn().mockResolvedValue({ ...ambassador, status: 'ACTIVE', linkEnabled: true }) },
      ambassadorProgramConfig: { upsert: jest.fn().mockResolvedValue({ active: true }) },
      ambassadorReferral: {
        findMany: jest.fn().mockResolvedValue([]),
        create: referralCreate,
        updateMany: jest.fn(),
      },
      ambassadorCommission: { create: commissionCreate },
    };

    await createAmbassadorReferralAtSignup(tx as never, {
      ambassadorId: ambassador.id,
      referredUserId: 'referred-user-id',
      referredUserEmail: 'customer@example.com',
      registrationIp: '192.0.2.10',
    });

    expect(referralCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ambassadorId: 'ambassador-id',
        referredUserId: 'referred-user-id',
        referralCode: 'AMB123ABC',
        registrationRewardNaira: 500n,
        activationRewardNaira: 2500n,
        suspicious: false,
      }),
    });
    expect(commissionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ambassadorId: 'ambassador-id',
        referralId: 'referral-id',
        referredUserId: 'referred-user-id',
        type: 'REGISTRATION',
        amountNaira: 500n,
        status: 'PENDING',
      }),
    });
  });

  it('flags self-referrals and repeated network signups for review', async () => {
    process.env.REFERRAL_IP_HASH_SECRET = 'test-referral-secret';
    const referralUpdateMany = jest.fn().mockResolvedValue({ count: 2 });
    const referralCreate = jest.fn().mockResolvedValue({
      id: 'referral-id',
      registrationRewardNaira: 500n,
    });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      ambassador: { findUnique: jest.fn().mockResolvedValue({ ...ambassador, status: 'ACTIVE', linkEnabled: true }) },
      ambassadorProgramConfig: { upsert: jest.fn().mockResolvedValue({ active: true }) },
      ambassadorReferral: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'earlier-1', riskReasons: [] },
          { id: 'earlier-2', riskReasons: [] },
        ]),
        updateMany: referralUpdateMany,
        create: referralCreate,
      },
      ambassadorCommission: { create: jest.fn().mockResolvedValue({}) },
    };

    await createAmbassadorReferralAtSignup(tx as never, {
      ambassadorId: ambassador.id,
      referredUserId: 'referred-user-id',
      referredUserEmail: 'INFLUENCER@example.com',
      registrationIp: '192.0.2.10',
    });

    expect(referralUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['earlier-1', 'earlier-2'] } },
      data: {
        suspicious: true,
        riskReasons: { push: 'MULTIPLE_REFERRALS_FROM_NETWORK' },
      },
    });
    expect(referralCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        suspicious: true,
        riskReasons: ['REFERRAL_EMAIL_MATCHES_AMBASSADOR', 'MULTIPLE_REFERRALS_FROM_NETWORK'],
        registrationIpHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    });
  });

  it('records only the first successful upload as an activation reward', async () => {
    const referral = {
      id: 'referral-id',
      ambassadorId: 'ambassador-id',
      referredUserId: 'referred-user-id',
      activationRewardNaira: 2500n,
      activatedAt: null,
    };
    const updateMany = jest.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const createMany = jest.fn().mockResolvedValue({ count: 1 });
    const tx = {
      ambassadorReferral: {
        findUnique: jest.fn().mockResolvedValue(referral),
        updateMany,
      },
      ambassadorCommission: { createMany },
    };

    await creditAmbassadorActivation(tx as never, 'referred-user-id');
    await creditAmbassadorActivation(tx as never, 'referred-user-id');

    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledWith({
      data: [{
        ambassadorId: 'ambassador-id',
        referralId: 'referral-id',
        referredUserId: 'referred-user-id',
        type: 'ACTIVATION',
        amountNaira: 2500n,
        status: 'PENDING',
      }],
      skipDuplicates: true,
    });
  });

  it('reserves approved ledger entries for one pending payout', async () => {
    const auditCreate = jest.fn().mockResolvedValue({});
    const payoutCreate = jest.fn().mockResolvedValue({
      id: 'payout-id',
      ambassadorId: 'ambassador-id',
      amountNaira: 3000n,
      status: 'PENDING',
      createdAt: new Date(),
      updatedAt: new Date(),
      transactionReference: null,
    });
    const commissionUpdateMany = jest.fn().mockResolvedValue({ count: 2 });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      ambassador: { findUnique: jest.fn().mockResolvedValue({ id: 'ambassador-id' }) },
      ambassadorCommission: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'commission-1', amountNaira: 500n },
          { id: 'commission-2', amountNaira: 2500n },
        ]),
        updateMany: commissionUpdateMany,
      },
      ambassadorPayout: { create: payoutCreate },
      platformAdminAuditLog: { create: auditCreate },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const service = new AmbassadorReferralsService(prisma as never, { sendAmbassadorApproval: jest.fn() } as never);
    const request = {
      platformAdmin: { id: 'admin-id' },
      ip: '192.0.2.1',
      get: () => 'test-agent',
    };

    await expect(service.createPayout('ambassador-id', request as never)).resolves.toMatchObject({
      amountNaira: '3000',
      status: 'PENDING',
    });
    expect(commissionUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['commission-1', 'commission-2'] }, payoutId: null },
      data: { payoutId: 'payout-id' },
    });
    expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: 'admin.ambassadors.payout.create',
        resourceId: 'payout-id',
      }),
    }));
  });

  it('marks a payout paid only after approval and with a transfer reference', async () => {
    const paidAt = new Date();
    const payoutUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const commissionUpdateMany = jest.fn().mockResolvedValue({ count: 2 });
    const auditCreate = jest.fn().mockResolvedValue({});
    const tx = {
      ambassadorPayout: {
        updateMany: payoutUpdateMany,
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'payout-id',
          ambassadorId: 'ambassador-id',
          amountNaira: 3000n,
          status: 'PAID',
          transactionReference: 'BANK-REF-001',
          paidAt,
        }),
      },
      ambassadorCommission: { updateMany: commissionUpdateMany },
      platformAdminAuditLog: { create: auditCreate },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const service = new AmbassadorReferralsService(prisma as never, { sendAmbassadorApproval: jest.fn() } as never);
    const request = {
      platformAdmin: { id: 'admin-id' },
      ip: '192.0.2.1',
      get: () => 'test-agent',
    };

    await expect(service.confirmPayout('payout-id', {
      confirmed: true,
      transactionReference: ' BANK-REF-001 ',
    }, request as never)).resolves.toMatchObject({
      amountNaira: '3000',
      status: 'PAID',
      transactionReference: 'BANK-REF-001',
    });
    expect(payoutUpdateMany).toHaveBeenCalledWith({
      where: { id: 'payout-id', status: 'APPROVED' },
      data: expect.objectContaining({
        status: 'PAID',
        transactionReference: 'BANK-REF-001',
        paidById: 'admin-id',
      }),
    });
    expect(commissionUpdateMany).toHaveBeenCalledWith({
      where: { payoutId: 'payout-id', status: 'APPROVED' },
      data: expect.objectContaining({ status: 'PAID', paidAt, paidById: 'admin-id' }),
    });
    expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'admin.ambassadors.payout.confirm' }),
    }));
  });

  it('does not mark a pending payout paid', async () => {
    const payoutUpdateMany = jest.fn().mockResolvedValue({ count: 0 });
    const commissionUpdateMany = jest.fn();
    const tx = {
      ambassadorPayout: {
        updateMany: payoutUpdateMany,
        findUniqueOrThrow: jest.fn(),
      },
      ambassadorCommission: { updateMany: commissionUpdateMany },
      platformAdminAuditLog: { create: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const service = new AmbassadorReferralsService(prisma as never, { sendAmbassadorApproval: jest.fn() } as never);
    const request = {
      platformAdmin: { id: 'admin-id' },
      ip: '192.0.2.1',
      get: () => 'test-agent',
    };

    await expect(service.confirmPayout('payout-id', {
      confirmed: true,
      transactionReference: 'BANK-REF-001',
    }, request as never)).rejects.toThrow('Payout must be approved before transfer confirmation');
    expect(tx.ambassadorPayout.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(commissionUpdateMany).not.toHaveBeenCalled();
  });

  it('requires an explicit transfer confirmation before paying out', async () => {
    const transaction = jest.fn();
    const service = new AmbassadorReferralsService({ $transaction: transaction } as never, { sendAmbassadorApproval: jest.fn() } as never);

    await expect(service.confirmPayout('payout-id', {
      confirmed: false,
      transactionReference: 'BANK-REF-001',
    }, {
      platformAdmin: { id: 'admin-id' },
      get: () => 'test-agent',
    } as never)).rejects.toThrow('Confirm the completed bank transfer');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('creates an audited application for an eligible account', async () => {
    const application = { id: 'application-id', status: 'PENDING' };
    const createApplication = jest.fn().mockResolvedValue(application);
    const auditCreate = jest.fn().mockResolvedValue({});
    const tx = {
      ambassadorProgramConfig: { upsert: jest.fn().mockResolvedValue({ active: true }) },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'applicant-id',
          email: 'applicant@example.com',
          name: 'Applicant',
          emailVerifiedAt: new Date(),
        }),
      },
      ambassador: { findUnique: jest.fn().mockResolvedValue(null) },
      ambassadorApplication: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: createApplication,
      },
      platformAdminAuditLog: { create: auditCreate },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const service = new AmbassadorReferralsService(prisma as never, { sendAmbassadorApproval: jest.fn() } as never);

    await expect(service.submitApplication('applicant-id', {
      message: '  My audience\u0000 is interested.  ',
    }, {
      ip: '192.0.2.1',
      get: () => 'test-agent',
    })).resolves.toEqual({ application, alreadyPending: false });

    expect(createApplication).toHaveBeenCalledWith({
      data: { applicantId: 'applicant-id', message: 'My audience is interested.' },
    });
    expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        actorId: 'applicant-id',
        action: 'ambassador.application.submit',
        resourceId: 'application-id',
      }),
    }));
  });

  it('resends an approved affiliate email with the ambassador referral link', async () => {
    const ambassador = {
      id: 'ambassador-id',
      registrationRateNaira: 500n,
      activationRateNaira: 2500n,
      applications: [{ id: 'application-id', applicantId: 'applicant-id' }],
    };
    const applicationRecord = {
      id: 'application-id',
      applicantId: 'applicant-id',
      status: 'APPROVED',
      applicant: { id: 'applicant-id', name: 'Partner', email: 'partner@example.com', emailVerifiedAt: new Date() },
      ambassador: { id: 'ambassador-id', referralCode: 'AMB123ABC', status: 'ACTIVE' },
    };
    const mailer = { sendAmbassadorApproval: jest.fn().mockResolvedValue(undefined) };
    const prisma = {
      ambassador: { findUnique: jest.fn().mockResolvedValue(ambassador) },
      ambassadorApplication: { findUnique: jest.fn().mockResolvedValue(applicationRecord) },
      ambassadorProgramConfig: {
        upsert: jest.fn().mockResolvedValue({ linkTemplate: 'https://www.useimara.space/register?ref={code}' }),
      },
      platformAdminAuditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const service = new AmbassadorReferralsService(prisma as never, mailer as never);

    await expect(service.resendApprovalEmailByAmbassador('ambassador-id', {
      platformAdmin: { id: 'admin-id' },
      ip: '192.0.2.1',
      get: () => 'test-agent',
    } as never)).resolves.toEqual({ notificationEmailSent: true });

    expect(mailer.sendAmbassadorApproval).toHaveBeenCalledWith(
      'partner@example.com',
      'Partner',
      'https://www.useimara.space/register?ref=AMB123ABC',
      '500',
      '2500',
    );
  });

  it('does not duplicate an application that is already pending', async () => {
    const pending = { id: 'application-id', status: 'PENDING' };
    const create = jest.fn();
    const auditCreate = jest.fn();
    const tx = {
      ambassadorProgramConfig: { upsert: jest.fn().mockResolvedValue({ active: true }) },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'applicant-id',
          email: 'applicant@example.com',
          name: 'Applicant',
          emailVerifiedAt: new Date(),
        }),
      },
      ambassador: { findUnique: jest.fn().mockResolvedValue(null) },
      ambassadorApplication: {
        findUnique: jest.fn().mockResolvedValue(pending),
        create,
      },
      platformAdminAuditLog: { create: auditCreate },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const service = new AmbassadorReferralsService(prisma as never, { sendAmbassadorApproval: jest.fn() } as never);

    await expect(service.submitApplication('applicant-id', {}, {
      get: () => 'test-agent',
    })).resolves.toEqual({ application: pending, alreadyPending: true });

    expect(create).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it('creates an approved ambassador, then sends their link and current reward rates', async () => {
    const application = {
      id: 'application-id',
      applicantId: 'applicant-id',
      status: 'APPROVED',
      applicant: { id: 'applicant-id', name: 'Partner', email: 'partner@example.com' },
    };
    const approvedApplication = {
      ...application,
      ambassador: { id: 'ambassador-id', referralCode: 'AMB123ABC', status: 'ACTIVE' },
    };
    const ambassadorCreate = jest.fn().mockResolvedValue({
      id: 'ambassador-id',
      referralCode: 'AMB123ABC',
      registrationRateNaira: 500n,
      activationRateNaira: 2500n,
    });
    const mailer = { sendAmbassadorApproval: jest.fn().mockResolvedValue(undefined) };
    const tx = {
      ambassadorApplication: {
        findUnique: jest.fn().mockResolvedValue({
          ...application,
          status: 'PENDING',
          applicant: { ...application.applicant, emailVerifiedAt: new Date() },
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(approvedApplication),
      },
      ambassadorProgramConfig: {
        upsert: jest.fn().mockResolvedValue({
          linkTemplate: 'https://www.useimara.space/register?ref={code}',
          registrationRateNaira: 500n,
          activationRateNaira: 2500n,
        }),
      },
      ambassador: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: ambassadorCreate,
      },
      platformAdminAuditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const service = new AmbassadorReferralsService(prisma as never, mailer as never);

    await expect(service.reviewApplication('application-id', { decision: 'APPROVED' }, {
      platformAdmin: { id: 'admin-id' },
      ip: '192.0.2.1',
      get: () => 'test-agent',
    } as never)).resolves.toMatchObject({
      status: 'APPROVED',
      notificationEmailSent: true,
    });

    expect(ambassadorCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        registrationRateNaira: 500n,
        activationRateNaira: 2500n,
      }),
    }));
    expect(mailer.sendAmbassadorApproval).toHaveBeenCalledWith(
      'partner@example.com',
      'Partner',
      'https://www.useimara.space/register?ref=AMB123ABC',
      '500',
      '2500',
    );
  });

  it('keeps approval successful and reports when the congratulations email fails', async () => {
    const application = {
      id: 'application-id',
      applicantId: 'applicant-id',
      status: 'APPROVED',
      applicant: { id: 'applicant-id', name: 'Partner', email: 'partner@example.com' },
    };
    const mailer = { sendAmbassadorApproval: jest.fn().mockRejectedValue(new Error('SMTP failed')) };
    const tx = {
      ambassadorApplication: {
        findUnique: jest.fn().mockResolvedValue({
          ...application,
          status: 'PENDING',
          applicant: { ...application.applicant, emailVerifiedAt: new Date() },
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(application),
      },
      ambassadorProgramConfig: {
        upsert: jest.fn().mockResolvedValue({
          linkTemplate: 'https://www.useimara.space/register?ref={code}',
          registrationRateNaira: 500n,
          activationRateNaira: 2500n,
        }),
      },
      ambassador: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'ambassador-id',
          referralCode: 'AMB123ABC',
          registrationRateNaira: 500n,
          activationRateNaira: 2500n,
        }),
      },
      platformAdminAuditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const service = new AmbassadorReferralsService(prisma as never, mailer as never);

    await expect(service.reviewApplication('application-id', { decision: 'APPROVED' }, {
      platformAdmin: { id: 'admin-id' },
      ip: '192.0.2.1',
      get: () => 'test-agent',
    } as never)).resolves.toMatchObject({
      status: 'APPROVED',
      notificationEmailSent: false,
    });
    expect(tx.ambassadorApplication.updateMany).toHaveBeenCalled();
  });
});

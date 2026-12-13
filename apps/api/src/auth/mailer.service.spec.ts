jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: unknown) => target,
  Logger: class {
    warn() {}
    error() {}
  },
  ServiceUnavailableException: class ServiceUnavailableException extends Error {},
}));

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(),
}));

import { Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { MailerService } from './mailer.service';

describe('MailerService local console delivery', () => {
  const originalEnvironment = { ...process.env };
  let mailer: MailerService;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    process.env.NODE_ENV = 'development';
    process.env.EMAIL_DELIVERY = 'console';
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASSWORD;
    delete process.env.SMTP_FROM;
    process.env.FRONTEND_URL = 'http://localhost:5174';
    mailer = new MailerService();
  });

  afterAll(() => {
    process.env = originalEnvironment;
  });

  it('accepts local registrations without SMTP and logs a verification link', async () => {
    expect(mailer.isConfigured()).toBe(true);

    await mailer.sendVerification('person@example.com', 'verification-token');

    expect(warnSpy).toHaveBeenCalledWith(
      '[local email] Verify your IMARA email for person@example.com: http://localhost:5174/verify-email?token=verification-token',
    );
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  it('sends verification codes over SMTP', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_DELIVERY = 'smtp';
    process.env.SMTP_HOST = 'smtp-relay.brevo.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn().mockResolvedValue({
      accepted: ['courageomilo@kensirius.com'],
      rejected: [],
    });
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    await mailer.sendVerificationCode('courageomilo@kensirius.com', '123456');

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      from: 'IMARA <noreply@example.com>',
      to: 'courageomilo@kensirius.com',
      subject: 'Your IMARA verification code',
      text: expect.stringContaining('123456'),
    }));
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('sends approved ambassadors their referral link, configured rewards, and programme rules', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_DELIVERY = 'smtp';
    process.env.SMTP_HOST = 'smtp-relay.brevo.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn().mockResolvedValue({
      accepted: ['person@example.com'],
      rejected: [],
    });
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    await mailer.sendAmbassadorApproval(
      'person@example.com',
      'Partner',
      'https://www.useimara.space/register?ref=AMB123',
      '500',
      '2500',
    );

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'person@example.com',
      subject: 'Congratulations — your IMARA affiliate application is approved',
      text: expect.stringContaining('https://www.useimara.space/register?ref=AMB123'),
    }));
    const emailText = sendMail.mock.calls[0][0].text as string;
    expect(emailText).toContain('Registration reward: ₦500');
    expect(emailText).toContain('First-upload reward: ₦2500');
    expect(emailText).toContain('Do not refer yourself');
    expect(emailText).toContain('Commissions must be approved before payout');
    expect(emailText).toContain('http://localhost:5174/settings/profile');
  });

  it('surfaces SMTP rejection of a verification recipient', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_DELIVERY = 'smtp';
    process.env.SMTP_HOST = 'smtp-relay.brevo.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn().mockResolvedValue({
      accepted: [],
      rejected: ['courageomilo@kensirius.com'],
    });
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    await expect(mailer.sendVerificationCode('courageomilo@kensirius.com', '123456'))
      .rejects.toThrow('SMTP did not accept the email recipient.');
  });

  it('logs SMTP delivery failures and rethrows them', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_DELIVERY = 'smtp';
    process.env.SMTP_HOST = 'smtp-relay.brevo.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const smtpError = Object.assign(new Error('SMTP authentication failed'), {
      code: 'EAUTH',
      responseCode: 535,
    });
    const sendMail = jest.fn().mockRejectedValue(smtpError);
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    await expect(mailer.sendVerificationCode('person@example.com', '123456')).rejects.toBe(smtpError);

    expect(errorSpy).toHaveBeenCalledWith('SMTP delivery failed (EAUTH) [SMTP 535]');
    expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining('authentication failed'));
  });

  it('reports whether SMTP accepted or rejected the configured recipient', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_DELIVERY = 'smtp';
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn()
      .mockResolvedValueOnce({ accepted: ['person@example.com'], rejected: [], responseCode: 250 })
      .mockResolvedValueOnce({ accepted: [], rejected: ['person@example.com'], responseCode: 550 });
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    await expect(mailer.sendHtmlEmail('person@example.com', 'Update', '<p>Hello</p>'))
      .resolves.toEqual({ accepted: true, responseCode: 250 });
    await expect(mailer.sendHtmlEmail('person@example.com', 'Update', '<p>Hello</p>'))
      .resolves.toEqual({ accepted: false, responseCode: 550 });
  });

  it('does not report a calendar reminder as delivered when SMTP rejects its recipient', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_DELIVERY = 'smtp';
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn().mockResolvedValue({
      accepted: [],
      rejected: ['person@example.com'],
      responseCode: 550,
    });
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    await expect(mailer.sendCalendarEventReminderEmail(
      'person@example.com',
      'Team review',
      'Bring the report',
      'event-id',
      'workspace-id',
    )).rejects.toThrow('SMTP did not accept the email recipient.');

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'person@example.com',
      subject: 'IMARA calendar reminder: Team review',
      text: expect.stringContaining('/calendar?eventId=event-id&workspaceId=workspace-id'),
    }));
  });

  it('emails tagged users when a shared calendar event is created', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_DELIVERY = 'smtp';
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn().mockResolvedValue({ accepted: ['tagged@example.test'], rejected: [] });
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    await mailer.sendCalendarEventNotificationEmail(
      'tagged@example.test',
      'Team review',
      'Bring the report',
      'event-id',
      'workspace-id',
      true,
    );

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'tagged@example.test',
      subject: 'New IMARA calendar event: Team review',
      text: expect.stringContaining('A calendar event has been shared with you.'),
    }));
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      text: expect.stringContaining('/calendar?eventId=event-id&workspaceId=workspace-id'),
    }));
  });

  it('sends password reset codes over SMTP', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_DELIVERY = 'smtp';
    process.env.SMTP_HOST = 'smtp-relay.brevo.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn().mockResolvedValue({ accepted: ['person@example.com'], rejected: [] });
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    await mailer.sendPasswordResetCode('person@example.com', '654321');

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'person@example.com',
      subject: 'Your IMARA password reset code',
      text: expect.stringContaining('654321'),
    }));
  });

  it('reuses a pooled SMTP connection for subsequent messages', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_DELIVERY = 'smtp';
    process.env.SMTP_HOST = 'smtp-relay.brevo.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn().mockResolvedValue({ accepted: ['person@example.com'], rejected: [] });
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    await mailer.sendVerificationCode('person@example.com', '123456');
    await mailer.sendPasswordResetCode('person@example.com', '654321');

    expect(nodemailer.createTransport).toHaveBeenCalledTimes(1);
    expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({
      pool: true,
      maxConnections: 2,
    }));
    expect(sendMail).toHaveBeenCalledTimes(2);
  });

  it('logs password-reset and workspace-invitation links for local tests', async () => {
    await mailer.sendPasswordReset('person@example.com', 'reset-token');
    await mailer.sendWorkspaceInvitation('person@example.com', 'invite-token', 'Research Team');

    expect(warnSpy).toHaveBeenCalledWith(
      '[local email] Reset your IMARA password for person@example.com: http://localhost:5174/reset-password?token=reset-token',
    );
    expect(warnSpy).toHaveBeenCalledWith(
      '[local email] Invitation to join Research Team on IMARA for person@example.com: http://localhost:5174/workspace/invitations/accept?token=invite-token',
    );
  });

  it('sends workspace invitations through Brevo SMTP when configured, even in local console mode', async () => {
    process.env.SMTP_HOST = 'smtp-relay.brevo.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn().mockResolvedValue({ accepted: ['person@example.com'], rejected: [] });
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    await mailer.sendWorkspaceInvitation('person@example.com', 'invite-token', 'Research Team');

    expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({
      host: 'smtp-relay.brevo.com',
      port: 587,
    }));
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      from: 'IMARA <noreply@example.com>',
      to: 'person@example.com',
      subject: 'Invitation to join Research Team on IMARA',
      text: expect.stringContaining('http://localhost:5174/workspace/invitations/accept?token=invite-token'),
    }));
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('sends task due reminders through SMTP with the task deadline and destination link', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_DELIVERY = 'smtp';
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn().mockResolvedValue({ accepted: ['person@example.com'], rejected: [] });
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);
    const taskUrl = new URL('https://useimara.space/tasks');
    const dueAt = new Date('2026-01-01T10:15:00.000Z');

    await mailer.sendTaskDueReminder(
      'person@example.com',
      'Review report',
      'Check the final numbers',
      dueAt,
      taskUrl,
    );

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      from: 'IMARA <noreply@example.com>',
      to: 'person@example.com',
      subject: 'IMARA task due soon: Review report',
      text: expect.stringContaining(`${dueAt.toISOString()}`),
    }));
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      text: expect.stringContaining(taskUrl.toString()),
    }));
  });

  it('sends file attachments from the configured SMTP address using a sanitized workspace display name', async () => {
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn().mockResolvedValue(undefined);
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);
    const { Readable } = await import('node:stream');
    const body = Readable.from(Buffer.from('file'));

    await mailer.sendFileAttachment(
      ['recipient@example.com'], 'Acme\r\nBCC:bad@example.com', 'report.pdf', 'application/pdf', body, 'Review this',
    );

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      from: { name: 'Acme BCC:bad@example.com', address: 'noreply@example.com' },
      to: 'undisclosed-recipients:;',
      bcc: ['recipient@example.com'],
      attachments: [expect.objectContaining({ filename: 'report.pdf', contentType: 'application/pdf', content: body })],
    }));
  });

  it('rejects CRLF injection in the configured sender address and requires SMTP for attachments', async () => {
    await expect(mailer.sendFileAttachment(
      ['recipient@example.com'], 'Workspace', 'report.pdf', 'application/pdf',
      (await import('node:stream')).Readable.from(Buffer.from('file')),
    )).rejects.toThrow('SMTP email delivery is not configured');

    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'sender@example.com\r\nBcc:attacker@example.com';
    await expect(mailer.sendFileAttachment(
      ['recipient@example.com'], 'Workspace', 'report.pdf', 'application/pdf',
      (await import('node:stream')).Readable.from(Buffer.from('file')),
    )).rejects.toThrow('configured SMTP sender address is invalid');
  });

  it('does not allow console delivery in production', () => {
    process.env.NODE_ENV = 'production';

    expect(mailer.isConfigured()).toBe(false);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  it('uses SMTP when configured even when local console delivery is disabled', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASSWORD = 'smtp-password';
    process.env.SMTP_FROM = 'IMARA <noreply@example.com>';
    const sendMail = jest.fn().mockResolvedValue({ accepted: ['person@example.com'], rejected: [] });
    jest.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    expect(mailer.isConfigured()).toBe(true);
    await mailer.sendVerification('person@example.com', 'verification-token');

    expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({
      host: 'smtp.example.com',
      port: 587,
    }));
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'person@example.com',
      subject: 'Verify your IMARA email',
      text: expect.stringContaining('http://localhost:5174/verify-email?token=verification-token'),
    }));
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

import { Injectable, Logger, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import type { Readable } from 'node:stream';

function escapeEmailText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

@Injectable()
export class MailerService implements OnModuleDestroy {
  private readonly logger = new Logger(MailerService.name);
  private smtpTransporter: nodemailer.Transporter | null = null;

  isLocalConsoleMode(): boolean {
    return process.env.EMAIL_DELIVERY === 'console' &&
      (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test');
  }

  isSmtpConfigured(): boolean {
    return Boolean(
      process.env.SMTP_HOST &&
      process.env.SMTP_PORT &&
      process.env.SMTP_USER &&
      process.env.SMTP_PASSWORD &&
      process.env.SMTP_FROM,
    );
  }

  isConfigured(): boolean {
    return this.isLocalConsoleMode() || this.isSmtpConfigured();
  }

  private transporter() {
    if (!this.isSmtpConfigured()) {
      throw new ServiceUnavailableException(
        'Email delivery is not configured. Configure SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD and SMTP_FROM.',
      );
    }
    this.smtpTransporter ??= nodemailer.createTransport({
      pool: true,
      maxConnections: 2,
      maxMessages: 100,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT),
      secure: process.env.SMTP_SECURE === 'true',
      requireTLS: process.env.SMTP_SECURE !== 'true',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
    });
    return this.smtpTransporter;
  }

  private async sendSmtpMail(message: nodemailer.SendMailOptions) {
    try {
      return await this.transporter().sendMail(message);
    } catch (error) {
      const details = error && typeof error === 'object'
        ? error as { code?: unknown; responseCode?: unknown }
        : {};
      const safeCode = typeof details.code === 'string' && /^[A-Z0-9_-]{1,32}$/i.test(details.code)
        ? ` (${details.code})`
        : '';
      const responseCode = typeof details.responseCode === 'number'
        && Number.isInteger(details.responseCode)
        ? ` [SMTP ${details.responseCode}]`
        : '';
      this.logger.error(`SMTP delivery failed${safeCode}${responseCode}`);
      throw error;
    }
  }

  private isRecipientAccepted(result: { accepted?: unknown }, to: string): boolean {
    const acceptedRecipients: unknown[] = Array.isArray(result.accepted) ? result.accepted : [];
    return acceptedRecipients.some((recipient) => {
      const address = typeof recipient === 'string'
        ? recipient
        : recipient && typeof recipient === 'object' && 'address' in recipient
          ? String((recipient as { address: unknown }).address)
          : '';
      return address.toLowerCase() === to.toLowerCase();
    });
  }

  private requireRecipientAcceptance(result: { accepted?: unknown }, to: string): void {
    if (!this.isRecipientAccepted(result, to)) {
      throw new ServiceUnavailableException('SMTP did not accept the email recipient.');
    }
  }

  onModuleDestroy(): void {
    this.smtpTransporter?.close();
  }

  private async deliver(
    to: string,
    subject: string,
    text: string,
    url: URL,
    preferSmtp = false,
    requireRecipientAcceptance = false,
  ): Promise<void> {
    if (this.isLocalConsoleMode() && (!preferSmtp || !this.isSmtpConfigured())) {
      this.logger.warn(`[local email] ${subject} for ${to}: ${url.toString()}`);
      return;
    }
    const result = await this.sendSmtpMail({
      from: process.env.SMTP_FROM,
      to,
      subject,
      text,
    });
    if (requireRecipientAcceptance) this.requireRecipientAcceptance(result, to);
  }

  async sendVerification(to: string, token: string): Promise<void> {
    const url = new URL('/verify-email', process.env.FRONTEND_URL ?? 'http://localhost:5173');
    url.searchParams.set('token', token);
    await this.deliver(to, 'Verify your IMARA email', `Verify your email using this link: ${url.toString()}`, url, false, true);
  }

  async sendVerificationCode(to: string, code: string): Promise<void> {
    const subject = 'Your IMARA verification code';
    const text = `Your IMARA email verification code is ${code}.\n\nThis code expires in ${process.env.EMAIL_OTP_TTL_MINUTES ?? 10} minutes. If you did not create an IMARA account, you can ignore this email.`;
    if (this.isLocalConsoleMode()) {
      this.logger.warn(`[local email] ${subject} for ${to}: ${code}`);
      return;
    }
    const result = await this.sendSmtpMail({
      from: process.env.SMTP_FROM,
      to,
      subject,
      text,
    });
    this.requireRecipientAcceptance(result, to);
  }

  async sendPasswordReset(to: string, token: string): Promise<void> {
    const url = new URL('/reset-password', process.env.FRONTEND_URL ?? 'http://localhost:5173');
    url.searchParams.set('token', token);
    await this.deliver(to, 'Reset your IMARA password', `Reset your password using this link: ${url.toString()}`, url, false, true);
  }

  async sendPasswordResetCode(to: string, code: string): Promise<void> {
    const subject = 'Your IMARA password reset code';
    const text = `Your IMARA password reset code is ${code}.\n\nThis code expires in ${process.env.EMAIL_OTP_TTL_MINUTES ?? 10} minutes. If you did not request a password reset, you can ignore this email.`;
    if (this.isLocalConsoleMode()) {
      this.logger.warn(`[local email] ${subject} for ${to}: ${code}`);
      return;
    }
    const result = await this.sendSmtpMail({
      from: process.env.SMTP_FROM,
      to,
      subject,
      text,
    });
    this.requireRecipientAcceptance(result, to);
  }

  async sendWorkspaceInvitation(to: string, token: string, workspaceName: string): Promise<void> {
    const safeWorkspaceName = workspaceName.replace(/[\r\n\u0000-\u001f\u007f]/g, '').slice(0, 160);
    const url = new URL('/workspace/invitations/accept', process.env.FRONTEND_URL ?? 'http://localhost:5173');
    url.searchParams.set('token', token);
    const subject = `Invitation to join ${safeWorkspaceName} on IMARA`;
    const text = `You have been invited to join ${safeWorkspaceName} on IMARA. Sign in or create an account using this email address, then accept the invitation: ${url.toString()}`;
    await this.deliver(to, subject, text, url, true);
  }

  async sendAmbassadorApproval(
    to: string,
    name: string,
    referralLink: string,
    registrationRewardNaira: string,
    activationRewardNaira: string,
  ): Promise<void> {
    const safeName = name.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) || 'there';
    const profileUrl = new URL('/settings/profile', process.env.FRONTEND_URL ?? 'http://localhost:5173');
    const subject = 'Congratulations — your IMARA affiliate application is approved';
    const text = [
      `Congratulations ${safeName},`,
      '',
      'Your application to join the IMARA affiliate programme has been approved. Your personal referral link is ready:',
      referralLink,
      '',
      'Your current rewards:',
      `- Registration reward: ₦${registrationRewardNaira} when a referred user verifies their email, subject to review and approval.`,
      `- First-upload reward: ₦${activationRewardNaira} when a referred user completes their first successful file upload, subject to review and approval.`,
      '',
      'Programme rules:',
      '- Share your unique referral link so eligible new users are attributed to you when they register.',
      '- Only genuine new users count. Do not refer yourself, create duplicate or fake accounts, or manipulate referral attribution.',
      '- Registration rewards require email verification. First-upload rewards require a successful first file upload.',
      '- IMARA may review referrals for eligibility and suspicious activity. Commissions must be approved before payout.',
      '',
      `You can find and copy your referral link any time in Account settings: ${profileUrl.toString()}`,
      '',
      'Thank you for helping more people discover IMARA.',
      'The IMARA team',
    ].join('\n');
    await this.deliver(to, subject, text, profileUrl, false, true);
  }

  async sendPlatformAnnouncement(to: string, title: string, body: string): Promise<void> {
    if (!this.isSmtpConfigured()) {
      throw new ServiceUnavailableException(
        'SMTP email delivery is not configured for platform announcements.',
      );
    }
    const subjectTitle = title.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
    const safeBody = body.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();
    await this.sendSmtpMail({
      from: process.env.SMTP_FROM,
      to,
      subject: `IMARA announcement: ${subjectTitle}`,
      text: `${safeBody}\n\nYou received this message from IMARA.`,
    });
  }

  async sendHtmlEmail(
    to: string,
    subject: string,
    html: string,
    preheader?: string | null,
  ): Promise<{ accepted: boolean; responseCode?: number }> {
    if (!this.isSmtpConfigured()) {
      throw new ServiceUnavailableException(
        'SMTP email delivery is not configured for email composer.',
      );
    }
    if (/[\r\n\u0000-\u001f\u007f]/.test(subject)) {
      throw new ServiceUnavailableException('The email subject is invalid.');
    }
    const result = await this.sendSmtpMail({
      from: process.env.SMTP_FROM,
      to,
      subject,
      html: preheader
        ? `<div style="display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;max-height:0;max-width:0;overflow:hidden;mso-hide:all;">${escapeEmailText(preheader)}</div>${html}`
        : html,
    });
    return {
      accepted: this.isRecipientAccepted(result, to),
      ...(typeof result.responseCode === 'number' ? { responseCode: result.responseCode } : {}),
    };
  }

  async sendReminderEmail(to: string, title: string, body: string, reminderUrl: URL): Promise<void> {
    const safeTitle = title.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160);
    const safeBody = body.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();
    await this.deliver(
      to,
      `IMARA reminder: ${safeTitle}`,
      `${safeBody ? `${safeBody}\n\n` : ''}Open your reminders: ${reminderUrl.toString()}`,
      reminderUrl,
      true,
    );
  }

  async sendTaskDueReminder(
    to: string,
    title: string,
    body: string,
    dueAt: Date,
    taskUrl: URL,
  ): Promise<void> {
    const safeTitle = title.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160);
    const safeBody = body.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();
    await this.deliver(
      to,
      `IMARA task due soon: ${safeTitle}`,
      `This task is due soon.\n\nDue at: ${dueAt.toISOString()}${safeBody ? `\n\n${safeBody}` : ''}\n\nOpen the task: ${taskUrl.toString()}`,
      taskUrl,
      true,
      true,
    );
  }

  async sendCalendarEventReminderEmail(
    to: string,
    title: string,
    body: string,
    eventId: string,
    workspaceId: string | null,
  ): Promise<void> {
    const url = new URL('/calendar', process.env.FRONTEND_URL ?? 'http://localhost:5173');
    url.searchParams.set('eventId', eventId);
    if (workspaceId) url.searchParams.set('workspaceId', workspaceId);
    const safeTitle = title.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160);
    const safeBody = body.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();
    await this.deliver(
      to,
      `IMARA calendar reminder: ${safeTitle}`,
      `Your calendar event is coming up.${safeBody ? `\n\n${safeBody}` : ''}\n\nOpen the event: ${url.toString()}`,
      url,
      true,
      true,
    );
  }

  async sendCalendarEventNotificationEmail(
    to: string,
    title: string,
    body: string,
    eventId: string,
    workspaceId: string | null,
    isNewEvent: boolean,
  ): Promise<void> {
    const url = new URL('/calendar', process.env.FRONTEND_URL ?? 'http://localhost:5173');
    url.searchParams.set('eventId', eventId);
    if (workspaceId) url.searchParams.set('workspaceId', workspaceId);
    const safeTitle = title.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160);
    const safeBody = body.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();
    const subjectPrefix = isNewEvent ? 'New IMARA calendar event' : 'IMARA calendar event updated';
    const intro = isNewEvent
      ? 'A calendar event has been shared with you.'
      : 'A shared calendar event has been updated.';
    await this.deliver(
      to,
      `${subjectPrefix}: ${safeTitle}`,
      `${intro}${safeBody ? `\n\n${safeBody}` : ''}\n\nOpen the event: ${url.toString()}`,
      url,
      true,
      true,
    );
  }

  async sendFileAttachment(
    recipients: string[],
    senderDisplayName: string,
    filename: string,
    contentType: string,
    content: Readable,
    message?: string,
  ): Promise<void> {
    if (!this.isSmtpConfigured()) {
      throw new ServiceUnavailableException('SMTP email delivery is not configured for file delivery.');
    }
    const configuredFrom = process.env.SMTP_FROM!;
    if (/[\r\n\u0000]/.test(configuredFrom)) {
      throw new ServiceUnavailableException('The configured SMTP sender address is invalid.');
    }
    const addressMatch = configuredFrom.match(/<\s*([^<>]+?)\s*>/);
    const address = (addressMatch?.[1] ?? configuredFrom).trim();
    if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(address)) {
      throw new ServiceUnavailableException('The configured SMTP sender address is invalid.');
    }
    const safeDisplayName = senderDisplayName.replace(/[\r\n]+/g, ' ')
      .replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160) || 'IMARA';
    const safeFilename = filename.replace(/[\r\n\u0000-\u001f\u007f/\\"]/g, '_').slice(0, 255) || 'file';
    await this.sendSmtpMail({
      from: { name: safeDisplayName, address },
      to: 'undisclosed-recipients:;',
      bcc: recipients,
      subject: `File shared by ${safeDisplayName}`,
      text: `${message?.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim() || 'A file has been shared with you.'}`,
      attachments: [{ filename: safeFilename, contentType, content }],
    });
  }

  async healthCheck(): Promise<'healthy' | 'unavailable' | 'not-configured'> {
    if (!this.isSmtpConfigured()) return 'not-configured';
    try {
      await this.transporter().verify();
      return 'healthy';
    } catch {
      return 'unavailable';
    }
  }
}

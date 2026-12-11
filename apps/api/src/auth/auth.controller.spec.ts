jest.mock('@nestjs/common', () => {
  const decorator = () => () => undefined;
  class MockHttpException extends Error {}
  class MockLogger {
    error() {}
  }
  return {
    Body: decorator,
    Controller: decorator,
    Delete: decorator,
    Get: decorator,
    HttpCode: decorator,
    Injectable: decorator,
    Optional: decorator,
    Param: decorator,
    ParseUUIDPipe: class {},
    Post: decorator,
    Req: decorator,
    Res: decorator,
    UseGuards: decorator,
    BadRequestException: MockHttpException,
    ConflictException: MockHttpException,
    ForbiddenException: MockHttpException,
    Logger: MockLogger,
    NotFoundException: MockHttpException,
    ServiceUnavailableException: MockHttpException,
    UnauthorizedException: MockHttpException,
    HttpStatus: { OK: 200, CREATED: 201, NO_CONTENT: 204, ACCEPTED: 202 },
  };
});
jest.mock('@nestjs/throttler', () => ({ Throttle: () => () => undefined }));

import type { Response } from 'express';
import { AuthController } from './auth.controller';
import type { AuthService } from './auth.service';

describe('AuthController session cookie', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'production',
      COOKIE_SECURE: 'true',
      SESSION_COOKIE_NAME: 'custom_session',
      SESSION_TTL_DAYS: '30',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('passes the source IP to account registration for referral risk checks', async () => {
    const auth = {
      register: jest.fn().mockResolvedValue({ emailVerified: false }),
    } as unknown as AuthService;
    const controller = new AuthController(auth);
    const dto = {
      email: 'person@example.com',
      password: 'a sufficiently long password',
      name: 'Person Example',
    };

    await controller.register(dto as never, { ip: '192.0.2.10' } as never);

    expect(auth.register).toHaveBeenCalledWith({
      ...dto,
      registrationIp: '192.0.2.10',
    });
  });

  it('sets the cookie to the exact expiry persisted for the session', async () => {
    const expiresAt = new Date('2027-01-01T00:00:00.000Z');
    const auth = {
      login: jest.fn().mockResolvedValue({
        token: 'opaque-session-token',
        expiresAt,
        user: { id: 'user-id' },
        workspaceId: null,
      }),
    } as unknown as AuthService;
    const cookie = jest.fn();
    const response = { cookie } as unknown as Response;
    const controller = new AuthController(auth);

    await controller.login({ email: 'user@example.com', password: 'password' } as never, {
      get: () => 'Browser/1',
    } as never, response);

    expect(cookie).toHaveBeenCalledWith('custom_session', 'opaque-session-token', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      expires: expiresAt,
    });
    expect(cookie.mock.calls[0][2]).not.toHaveProperty('maxAge');
  });

  it('uses the existing cookie contract and omits the opaque session token from the body', async () => {
    const expiresAt = new Date('2027-01-01T00:00:00.000Z');
    const auth = {
      signInWithGoogle: jest.fn().mockResolvedValue({
        token: 'opaque-session-token',
        expiresAt,
        user: { id: 'user-id', email: 'person@example.com' },
        workspaceId: 'workspace-id',
      }),
    } as unknown as AuthService;
    const cookie = jest.fn();
    const response = { cookie } as unknown as Response;
    const controller = new AuthController(auth);

    const googleDto = {
      idToken: 'google-id-token',
      accountType: 'BUSINESS' as const,
      workspaceName: 'Acme',
      referralCode: 'AMB123ABC',
    };
    await expect(controller.google(googleDto as never, {
      ip: '192.0.2.10',
      get: () => 'Browser/1',
    } as never, response)).resolves.toEqual({
      user: { id: 'user-id', email: 'person@example.com' },
      workspaceId: 'workspace-id',
    });

    expect(auth.signInWithGoogle).toHaveBeenCalledWith({
      ...googleDto,
      registrationIp: '192.0.2.10',
    }, 'Browser/1');
    expect(cookie).toHaveBeenCalledWith('custom_session', 'opaque-session-token', expect.objectContaining({
      httpOnly: true,
      secure: true,
      expires: expiresAt,
    }));
  });
});

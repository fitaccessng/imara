jest.mock('@nestjs/common', () => {
  class MockUnauthorizedException extends Error {}
  class MockServiceUnavailableException extends Error {}
  return {
    Injectable: () => (target: unknown) => target,
    UnauthorizedException: MockUnauthorizedException,
    ServiceUnavailableException: MockServiceUnavailableException,
  };
});

import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { OAuth2Client } from 'google-auth-library';
import { GoogleTokenVerifier } from './google-token-verifier';

describe('GoogleTokenVerifier', () => {
  const originalClientId = process.env.GOOGLE_CLIENT_ID;

  beforeEach(() => {
    process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
  });

  afterEach(() => {
    if (originalClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = originalClientId;
    jest.restoreAllMocks();
  });

  it('verifies tokens with the configured audience and returns only the verified payload', async () => {
    const payload = {
      email: 'person@example.com',
      email_verified: true,
      name: 'Person',
    };
    const verifyIdToken = jest.spyOn(OAuth2Client.prototype, 'verifyIdToken')
      .mockResolvedValue({ getPayload: () => payload } as never);
    const verifier = new GoogleTokenVerifier();

    await expect(verifier.verify('id-token')).resolves.toEqual(payload);
    expect(verifyIdToken).toHaveBeenCalledWith({
      idToken: 'id-token',
      audience: 'test-client-id.apps.googleusercontent.com',
    });
  });

  it('converts provider errors into a generic authentication error', async () => {
    jest.spyOn(OAuth2Client.prototype, 'verifyIdToken')
      .mockRejectedValue(new Error('provider diagnostic') as never);
    const verifier = new GoogleTokenVerifier();

    await expect(verifier.verify('invalid-token')).rejects.toMatchObject({
      message: 'Google ID token is invalid',
    });
    await expect(verifier.verify('invalid-token')).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('can be constructed without configuration and disables verification with a service-unavailable error', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    const verifyIdToken = jest.spyOn(OAuth2Client.prototype, 'verifyIdToken');
    const verifier = new GoogleTokenVerifier();

    await expect(verifier.verify('id-token')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(verifyIdToken).not.toHaveBeenCalled();
  });
});

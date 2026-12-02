import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { OAuth2Client } from 'google-auth-library';
import { getGoogleClientId } from './google-auth-config';

export interface GoogleIdentity {
  email?: string;
  email_verified?: boolean;
  name?: string;
}

@Injectable()
export class GoogleTokenVerifier {
  private client?: OAuth2Client;

  async verify(idToken: string): Promise<GoogleIdentity> {
    const clientId = getGoogleClientId();
    if (!clientId) {
      throw new ServiceUnavailableException('Google sign-in is unavailable');
    }

    try {
      this.client ??= new OAuth2Client();
      const ticket = await this.client.verifyIdToken({
        idToken,
        audience: clientId,
      });
      const payload = ticket.getPayload();
      if (!payload) throw new Error('Missing token payload');
      return payload;
    } catch {
      // Do not expose provider errors or token contents to callers.
      throw new UnauthorizedException('Google ID token is invalid');
    }
  }
}

import { getGoogleClientId } from './google-auth-config';

describe('Google authentication configuration', () => {
  it('returns a trimmed configured client ID', () => {
    expect(getGoogleClientId({ GOOGLE_CLIENT_ID: ' client-id ' } as NodeJS.ProcessEnv)).toBe('client-id');
  });

  it('allows the client ID to be omitted or blank so API startup remains available', () => {
    expect(getGoogleClientId({ GOOGLE_CLIENT_ID: '  ' } as NodeJS.ProcessEnv)).toBeUndefined();
    expect(getGoogleClientId({} as NodeJS.ProcessEnv)).toBeUndefined();
  });
});

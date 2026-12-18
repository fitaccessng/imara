import { isSignedZohoCallbackRequest } from './origin-policy';

describe('isSignedZohoCallbackRequest', () => {
  it('exempts only POSTs to a UUID Zoho callback path', () => {
    expect(isSignedZohoCallbackRequest('POST', '/api/v1/zoho-office/callback/c0d0c56c-5531-4abd-a100-5b66f4aa4592')).toBe(true);
    expect(isSignedZohoCallbackRequest('GET', '/api/v1/zoho-office/callback/c0d0c56c-5531-4abd-a100-5b66f4aa4592')).toBe(false);
    expect(isSignedZohoCallbackRequest('POST', '/api/v1/zoho-office/callback/not-a-session')).toBe(false);
    expect(isSignedZohoCallbackRequest('POST', '/api/v1/files')).toBe(false);
  });
});

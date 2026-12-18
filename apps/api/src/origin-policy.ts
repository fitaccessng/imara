export function isSignedZohoCallbackRequest(method: string, requestPath: string): boolean {
  return method === 'POST'
    && /^\/api\/v1\/zoho-office\/callback\/[0-9a-f-]{36}$/i.test(requestPath);
}

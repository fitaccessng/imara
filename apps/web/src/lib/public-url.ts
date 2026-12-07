export function buildPublicAppUrl(path: string, configuredUrl: string | undefined, currentOrigin: string): string {
  const baseUrl = configuredUrl?.trim() || currentOrigin;
  const base = new URL(baseUrl);
  if (!['http:', 'https:'].includes(base.protocol)) {
    throw new Error('The public app URL must use HTTP or HTTPS.');
  }
  if (base.hostname === 'useimara.space') base.hostname = 'www.useimara.space';
  const relativePath = path.replace(/^\/+/, '');
  return new URL(relativePath, `${base.origin}/`).toString();
}

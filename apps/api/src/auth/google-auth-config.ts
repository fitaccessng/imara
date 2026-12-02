export function getGoogleClientId(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  return clientId || undefined;
}

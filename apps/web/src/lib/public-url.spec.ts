import { buildPublicAppUrl } from './public-url';

describe('buildPublicAppUrl', () => {
  it('uses the configured origin and preserves encoded public-token paths', () => {
    expect(buildPublicAppUrl('/form/a%2Fb-c', 'https://www.useimara.space/', 'http://localhost:5173'))
      .toBe('https://www.useimara.space/form/a%2Fb-c');
  });

  it('uses the current origin when no public URL is configured', () => {
    expect(buildPublicAppUrl('/respond/token', undefined, 'http://localhost:5173'))
      .toBe('http://localhost:5173/respond/token');
  });

  it('uses the SPA-enabled www host when the app is opened on the apex domain', () => {
    expect(buildPublicAppUrl('/respond/token', undefined, 'https://useimara.space'))
      .toBe('https://www.useimara.space/respond/token');
    expect(buildPublicAppUrl('/form/token', 'https://useimara.space', 'https://localhost'))
      .toBe('https://www.useimara.space/form/token');
  });

  it('rejects non-web protocols', () => {
    expect(() => buildPublicAppUrl('/form/token', 'capacitor://localhost', 'http://localhost:5173'))
      .toThrow('The public app URL must use HTTP or HTTPS.');
  });
});

import { useJsonLogs, validateEnv } from './env.js';

const DB = 'postgresql://u:p@localhost:5432/kaamsetu';
const SECRETS = {
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  OTP_HASH_SECRET: 'y'.repeat(32),
};

describe('validateEnv', () => {
  it('production needs Sentry and the support contacts (D-046)', () => {
    const prod = { DATABASE_URL: DB, ...SECRETS, NODE_ENV: 'production' };
    expect(() => validateEnv(prod)).toThrow(/SENTRY_DSN: required in production[\s\S]*SUPPORT_EMAIL[\s\S]*SUPPORT_WHATSAPP/);
    const full = { ...prod, SENTRY_DSN: 'https://k@o1.ingest.sentry.io/1', SUPPORT_EMAIL: 'help@example.com', SUPPORT_WHATSAPP: '9876501234' };
    expect(validateEnv(full).NODE_ENV).toBe('production');
    expect(validateEnv({ DATABASE_URL: DB, ...SECRETS, NODE_ENV: 'staging' }).NODE_ENV).toBe('staging');
  });

  it('applies defaults', () => {
    expect(validateEnv({ DATABASE_URL: DB, ...SECRETS })).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      DATABASE_URL: DB,
      TRUST_PROXY: 0,
      ...SECRETS,
    });
  });

  it('reads TRUST_PROXY as a small hop count', () => {
    expect(
      validateEnv({ DATABASE_URL: DB, ...SECRETS, TRUST_PROXY: '1' }).TRUST_PROXY,
    ).toBe(1);
    expect(() =>
      validateEnv({ DATABASE_URL: DB, ...SECRETS, TRUST_PROXY: 'true' }),
    ).toThrow(/TRUST_PROXY/);
  });

  it('coerces PORT from a string', () => {
    expect(
      validateEnv({ DATABASE_URL: DB, PORT: '4000', ...SECRETS }).PORT,
    ).toBe(4000);
  });

  it('rejects short secrets', () => {
    expect(() =>
      validateEnv({
        DATABASE_URL: DB,
        JWT_ACCESS_SECRET: 'short',
        OTP_HASH_SECRET: 'y'.repeat(32),
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('fails loudly when DATABASE_URL is missing or wrong', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
    expect(() =>
      validateEnv({ DATABASE_URL: 'mysql://x', ...SECRETS }),
    ).toThrow(/postgresql/);
  });
});

describe('useJsonLogs', () => {
  it('uses JSON logs in staging and production by default', () => {
    expect(useJsonLogs({ NODE_ENV: 'production' })).toBe(true);
    expect(useJsonLogs({ NODE_ENV: 'development' })).toBe(false);
  });

  it('lets LOG_FORMAT override the default', () => {
    expect(useJsonLogs({ NODE_ENV: 'development', LOG_FORMAT: 'json' })).toBe(
      true,
    );
  });
});

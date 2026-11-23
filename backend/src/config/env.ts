import { z } from 'zod';
import { normalizeIndianMobile } from '../auth/phone.js';

/** Every environment variable the backend reads. Keep in sync with .env.example (docs/11 §7). */
export const EnvSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'staging', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z
    .string()
    .refine(
      (v) => v.startsWith('postgresql://') || v.startsWith('postgres://'),
      {
        message: 'must be a postgresql:// connection string',
      },
    ),
  /** Signs access tokens (HS256). At least 32 random characters. */
  JWT_ACCESS_SECRET: z.string().min(32),
  /** Peppers OTP hashes so a database leak does not reveal codes. At least 32 random characters. */
  OTP_HASH_SECRET: z.string().min(32),
  /**
   * Google OAuth client IDs accepted as ID-token audience (D-025), comma-separated:
   * the Web client ID the app passes to Google Sign-In. Empty: Google login refused.
   */
  GOOGLE_CLIENT_IDS: z.string().optional(),
  /** Sentry project DSN for server error reports (docs/11 §6). Unset: no reporting. */
  SENTRY_DSN: z.url().optional(),
  /** Contact shown on the public pages for privacy requests and support. */
  SUPPORT_EMAIL: z.email().optional(),
  /** WhatsApp number people message for help from the app (GET /support). 10-digit Indian mobile. */
  SUPPORT_WHATSAPP: z
    .string()
    .refine((v) => normalizeIndianMobile(v) !== null, 'SUPPORT_WHATSAPP must be a 10-digit Indian mobile number')
    .optional(),
  /** Google Search Console HTML-tag code, put on the homepage to verify the domain. */
  GOOGLE_SITE_VERIFICATION: z.string().max(200).optional(),
  /**
   * Number of reverse proxies in front of the API (Render: 1). 0 = none, the
   * socket address is the caller. Never higher than the real hop count, or
   * callers can fake their IP via X-Forwarded-For.
   */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  /** json in staging/production for log tooling; pretty for local work. */
  LOG_FORMAT: z.enum(['json', 'pretty']).optional(),
});

export type Env = z.infer<typeof EnvSchema>;

/**
 * Needed on the live server (D-046): without them errors go unseen, and Help
 * and Pay on WhatsApp have nowhere to send people.
 */
const REQUIRED_IN_PRODUCTION = ['SENTRY_DSN', 'SUPPORT_EMAIL', 'SUPPORT_WHATSAPP'] as const;

/** Used by ConfigModule: the app refuses to start with missing or invalid configuration. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = EnvSchema.safeParse(raw);
  const problems = result.success
    ? []
    : result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  if (result.success && result.data.NODE_ENV === 'production') {
    for (const key of REQUIRED_IN_PRODUCTION) {
      if (!result.data[key]) problems.push(`${key}: required in production`);
    }
  }
  if (!result.success || problems.length) {
    throw new Error(`Invalid configuration. Check backend/.env:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
  return result.data;
}

export function useJsonLogs(
  env: Pick<Env, 'NODE_ENV' | 'LOG_FORMAT'>,
): boolean {
  if (env.LOG_FORMAT) return env.LOG_FORMAT === 'json';
  return env.NODE_ENV === 'staging' || env.NODE_ENV === 'production';
}

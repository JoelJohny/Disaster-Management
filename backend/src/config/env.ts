import 'node:process';

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

const DEV_JWT_SECRET = 'dev-only-secret-change-me-in-production-0123456789';

/**
 * The development secret is published in this repository, so anyone holding
 * it can sign an administrator's session. Production refuses to start on it.
 */
function jwtSecret(): string {
  const secret = process.env.JWT_SECRET || DEV_JWT_SECRET;
  if (process.env.NODE_ENV === 'production' && (secret === DEV_JWT_SECRET || secret.length < 32)) {
    throw new Error('JWT_SECRET must be set to a private value of at least 32 characters in production.');
  }
  return secret;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3000),
  isProd: process.env.NODE_ENV === 'production',

  db: {
    host: required('DB_HOST', '127.0.0.1'),
    port: Number(required('DB_PORT', '3307')),
    user: required('DB_USER', 'drms_app'),
    password: required('DB_PASSWORD', 'drms_app'),
    database: required('DB_NAME', 'drms'),
  },

  jwtSecret: jwtSecret(),
  sessionHours: Number(process.env.SESSION_HOURS ?? 12),

  /** Serve the built Angular app from the API process (single origin). */
  serveStatic: process.env.SERVE_STATIC !== 'false',

  /**
   * Text messages, for phones with a signal but no data. All optional: with no
   * gateway URL texts are logged instead of sent, and with no inbound key the
   * endpoint that receives texts refuses everything.
   */
  sms: {
    gatewayUrl: process.env.SMS_GATEWAY_URL ?? '',
    gatewayUser: process.env.SMS_GATEWAY_USER ?? '',
    gatewayPassword: process.env.SMS_GATEWAY_PASSWORD ?? '',
    inboundKey: process.env.SMS_INBOUND_KEY ?? '',
    /** The gateway phone's own number: where the app sends an SOS text. */
    number: process.env.SMS_NUMBER ?? '',
  },
} as const;

export const COOKIE_NAME = 'drms_session';

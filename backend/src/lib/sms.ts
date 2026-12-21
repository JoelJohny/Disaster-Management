import { env } from '../config/env.js';

export interface Sms { to: string; text: string }

/** "+91 98470 55221", "09847055221" or "9847055221" → "+919847055221". */
// shortcut: assumes Indian numbering, as registration does; widen if the service leaves India.
export function e164(phone: string): string {
  const d = phone.replace(/\D/g, '').replace(/^0+/, '');
  return '+' + (d.length === 10 ? '91' + d : d);
}

/** Texts "sent" while no gateway is configured: what development logs and the tests read. */
export const outbox: Sms[] = [];

/**
 * Send one text through the gateway phone (SMS Gateway for Android, local or
 * cloud mode: POST { textMessage, phoneNumbers } with basic auth).
 *
 * Never throws, and callers do not wait for it: a text is an extra on top of
 * the in-app notification, which is already committed by the time this runs.
 */
export async function sendSms(to: string, text: string): Promise<void> {
  if (!env.sms.gatewayUrl) {
    outbox.push({ to: e164(to), text });
    if (outbox.length > 100) outbox.shift();
    // Development only: production logs must not collect phone numbers and locations.
    if (!env.isProd && env.nodeEnv !== 'test') console.log(`[sms] to ${e164(to)}: ${text}`);
    return;
  }
  try {
    const res = await fetch(env.sms.gatewayUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Basic ' +
          Buffer.from(`${env.sms.gatewayUser}:${env.sms.gatewayPassword}`).toString('base64'),
      },
      body: JSON.stringify({ textMessage: { text }, phoneNumbers: [e164(to)] }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error(`[sms] the gateway refused a text: HTTP ${res.status}`);
  } catch (e) {
    console.error(`[sms] the gateway could not be reached: ${(e as Error).message}`);
  }
}

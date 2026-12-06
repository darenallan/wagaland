import type { Context } from 'hono';
import type { HonoEnv } from '../env.ts';
import { hmacSha256 } from './crypto.ts';

/** IP du client telle que vue par Cloudflare ; `unknown` hors Cloudflare (tests, local sans en-tête). */
export function clientIp(c: Context<HonoEnv>): string {
  return c.req.header('cf-connecting-ip') ?? 'unknown';
}

/** `HMAC-SHA256(OTP_PEPPER, "ip:" ‖ ip)` — l'IP en clair n'est jamais stockée ni journalisée (doc 06 § 3). */
export async function hashIp(pepper: string, ip: string): Promise<Uint8Array> {
  return hmacSha256(pepper, `ip:${ip}`);
}

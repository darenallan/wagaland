/**
 * RNG vérifiable des jeux (doc 09 § 2). UNE implémentation, utilisée par le Worker, les tests et la page
 * « Vérifier une partie » du navigateur. Tout est calculé en `BigInt` : aucun flottant ne décide d'un résultat.
 */

interface SubtleLike {
  digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer>;
  importKey(
    format: 'raw',
    key: Uint8Array,
    algorithm: { name: 'HMAC'; hash: 'SHA-256' },
    extractable: boolean,
    usages: readonly ['sign'],
  ): Promise<unknown>;
  sign(algorithm: 'HMAC', key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}
interface CryptoLike {
  subtle: SubtleLike;
  getRandomValues<T extends Uint8Array>(array: T): T;
}

function webCrypto(): CryptoLike {
  const c = (globalThis as unknown as { crypto?: CryptoLike }).crypto;
  if (c === undefined) throw new Error('WebCrypto indisponible');
  return c;
}

// `TextEncoder` existe partout (workerd, navigateurs, Node) mais pas dans la `lib` ES du paquet.
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

const HEX = /^[0-9a-f]+$/;

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !HEX.test(hex)) throw new RangeError('hexadécimal invalide');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/** Graine serveur : 32 octets aléatoires, en hexadécimal (64 caractères). */
export function newServerSeed(): string {
  return bytesToHex(webCrypto().getRandomValues(new Uint8Array(32)));
}

export const SERVER_SEED_PATTERN = /^[0-9a-f]{64}$/;

/** Engagement : hex(SHA-256 des 32 octets de la graine). */
export async function commitmentOf(serverSeedHex: string): Promise<string> {
  const digest = await webCrypto().subtle.digest('SHA-256', hexToBytes(serverSeedHex));
  return bytesToHex(new Uint8Array(digest));
}

/** Bloc pseudo-aléatoire de 32 octets : HMAC-SHA256(graine, "vinbet:v1:<contexte>:<nonce>:<curseur>"). */
export async function randomBlock(
  serverSeedHex: string,
  context: string,
  nonce: number,
  cursor: number,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(nonce) || nonce < 1) throw new RangeError('nonce invalide');
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new RangeError('curseur invalide');
  const { subtle } = webCrypto();
  const key = await subtle.importKey(
    'raw',
    hexToBytes(serverSeedHex),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const message = new TextEncoder().encode(
    `vinbet:v1:${context}:${String(nonce)}:${String(cursor)}`,
  );
  return new Uint8Array(await subtle.sign('HMAC', key, message));
}

/** 2⁵³ : borne exclusive de l'uniforme. */
export const UNIFORM_RANGE = 1n << 53n;

/** Uniforme sur 53 bits : 7 premiers octets (big-endian, 56 bits) décalés de 3 bits. */
export function uniform53(block: Uint8Array): bigint {
  if (block.length < 7) throw new RangeError('bloc trop court');
  let value = 0n;
  for (let i = 0; i < 7; i += 1) value = (value << 8n) | BigInt(block[i] ?? 0);
  return value >> 3n;
}

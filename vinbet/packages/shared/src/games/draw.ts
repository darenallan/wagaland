import { UNIFORM_RANGE, hexToBytes, randomBlock, uniform53 } from './rng.ts';

/**
 * Tirage des jeux instantanés (doc 09 § 14.2). Code UNIQUE, utilisé par le Worker, les simulations et la page
 * de vérification du navigateur. Aucun flottant ne décide d'un résultat.
 */

/** Graine client : modifiable par le joueur, jamais de `:` (le contexte HMAC reste non ambigu). */
export const CLIENT_SEED_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

export function isValidClientSeed(value: unknown): value is string {
  return typeof value === 'string' && CLIENT_SEED_PATTERN.test(value);
}

/** Contexte HMAC d'un pari instantané : `<engine_type>:<graine client>` (doc 09 § 14.2). */
export function instantContext(engineType: string, clientSeed: string): string {
  return `${engineType}:${clientSeed}`;
}

/** Nombre de blocs précalculés par moteur (jamais atteint en pratique : voir `DrawExhaustedError`). */
export const DRAW_BLOCKS: Readonly<Record<string, number>> = {
  coinflip: 4,
  dice: 8,
  wheel: 4,
  mines: 40,
};

/** Les blocs précalculés sont épuisés (probabilité < 2⁻²⁰ par rejet) : le pari échoue sans effet. */
export class DrawExhaustedError extends Error {
  constructor() {
    super('draw_exhausted');
    this.name = 'DrawExhaustedError';
  }
}

/** Tirage d'un entier uniforme de `[0, n)`. */
export type Draw = (n: number) => number;

const MAX_N = 2 ** 32;

/**
 * `drawInt(n)` par rejet : `limit = 2⁵³ − (2⁵³ mod n)` ; un `U ≥ limit` est rejeté et le bloc suivant est lu.
 * Sinon `U mod n`. Exact (aucun biais), `BigInt` partout. `uniforms` : les uniformes 53 bits des blocs 0, 1, 2…
 */
export function drawerFromUniforms(uniforms: readonly bigint[]): Draw {
  let cursor = 0;
  return (n: number): number => {
    if (!Number.isSafeInteger(n) || n < 2 || n > MAX_N) throw new RangeError('n invalide');
    const bn = BigInt(n);
    const limit = UNIFORM_RANGE - (UNIFORM_RANGE % bn);
    for (;;) {
      const u = uniforms[cursor];
      if (u === undefined) throw new DrawExhaustedError();
      cursor += 1;
      if (u < limit) return Number(u % bn);
    }
  };
}

/** Précalcule les blocs HMAC d'un pari et rend la fonction de tirage synchrone. */
export async function drawerFor(
  serverSeedHex: string,
  engineType: string,
  clientSeed: string,
  nonce: number,
  blocks: number = DRAW_BLOCKS[engineType] ?? 8,
): Promise<Draw> {
  if (!isValidClientSeed(clientSeed)) throw new RangeError('graine client invalide');
  const context = instantContext(engineType, clientSeed);
  const list = await Promise.all(
    Array.from({ length: blocks }, (_, cursor) =>
      randomBlock(serverSeedHex, context, nonce, cursor).then(uniform53),
    ),
  );
  return drawerFromUniforms(list);
}

// `TextEncoder` existe partout (workerd, navigateurs, Node) mais pas dans la `lib` ES du paquet.
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
interface CryptoLike {
  subtle: {
    importKey(
      format: 'raw',
      key: Uint8Array,
      algorithm: { name: 'HMAC'; hash: 'SHA-256' },
      extractable: boolean,
      usages: readonly ['sign'],
    ): Promise<unknown>;
    sign(algorithm: 'HMAC', key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
  };
}

/**
 * Graine serveur d'un joueur (doc 09 § 14.1) : hex(HMAC-SHA256(clé maître, "vinbet:v1:seed:<userId>:<index>")).
 * Dérivée à la demande, JAMAIS écrite en base avant sa révélation.
 */
export async function deriveServerSeed(
  masterKey: string,
  userId: string,
  index: number,
): Promise<string> {
  if (masterKey.length < 32) throw new RangeError('clé maître trop courte');
  if (!Number.isSafeInteger(index) || index < 1) throw new RangeError('index invalide');
  const c = (globalThis as unknown as { crypto?: CryptoLike }).crypto;
  if (c === undefined) throw new Error('WebCrypto indisponible');
  const key = await c.subtle.importKey(
    'raw',
    new TextEncoder().encode(masterKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await c.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`vinbet:v1:seed:${userId}:${String(index)}`),
  );
  let out = '';
  for (const b of new Uint8Array(mac)) out += b.toString(16).padStart(2, '0');
  hexToBytes(out); // garde-fou : 64 caractères hexadécimaux
  return out;
}

/** Graine client aléatoire de départ : 16 caractères hexadécimaux. */
export function newClientSeed(): string {
  const c = (
    globalThis as unknown as { crypto?: { getRandomValues<T extends Uint8Array>(a: T): T } }
  ).crypto;
  if (c === undefined) throw new Error('WebCrypto indisponible');
  let out = '';
  for (const b of c.getRandomValues(new Uint8Array(8))) out += b.toString(16).padStart(2, '0');
  return out;
}

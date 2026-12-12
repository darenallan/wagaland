import { isErrorCode, type ApiErrorBody, type ErrorCode } from '@vinbet/shared/errors';
import { fr } from '../i18n/fr.ts';

/**
 * Client HTTP typé : UNIQUE point d'appel de l'API (doc 02 § 7).
 * Gère le format d'erreur `{ error }`, l'en-tête `Idempotency-Key` et la redirection sur 401.
 */

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ErrorCode | 'network_error' | 'unknown_error';
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(
    status: number,
    code: ApiClientError['code'],
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type UnauthenticatedHandler = () => void;
let onUnauthenticated: UnauthenticatedHandler | null = null;

/** Enregistré par le layout racine : redirige vers `/connexion` (écran livré en L1). */
export function setUnauthenticatedHandler(handler: UnauthenticatedHandler | null): void {
  onUnauthenticated = handler;
}

export interface RequestOptions {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly body?: unknown;
  /** Obligatoire pour les mutations d'argent (dépôt, retrait, mise) : UUID généré par le client. */
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
  /** À `true`, un 401 ne déclenche pas la redirection (ex. `GET /api/me` au démarrage). */
  readonly skipAuthRedirect?: boolean;
  /**
   * Mode de cache du navigateur. `no-store` par défaut (DF-32). Autre valeur acceptée UNIQUEMENT
   * pour le catalogue public (`/api/games` et `/api/games/:slug`), qui ne contient aucune donnée personnelle.
   */
  readonly cache?: 'default' | 'no-store';
}

/** Seuls `GET /api/games` et `GET /api/games/:slug` (un seul segment) sont cacheables (DF-32). */
const CATALOG_PATH = /^\/api\/games(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/;

function isCatalogPath(path: string): boolean {
  return CATALOG_PATH.test(path);
}

function parseErrorBody(payload: unknown): ApiErrorBody['error'] | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const error = (payload as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return null;
  const { code, message, details } = error as Record<string, unknown>;
  if (!isErrorCode(code) || typeof message !== 'string') return null;
  return {
    code,
    message,
    ...(typeof details === 'object' && details !== null
      ? { details: details as Record<string, unknown> }
      : {}),
  };
}

export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {},
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  if (!path.startsWith('/api/')) throw new RangeError('Le chemin doit commencer par /api/');
  const cache = options.cache ?? 'no-store';
  if (cache !== 'no-store' && !isCatalogPath(path)) {
    throw new RangeError('Seul le catalogue public (/api/games) peut être mis en cache');
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey !== undefined) headers['Idempotency-Key'] = options.idempotencyKey;

  let response: Response;
  try {
    response = await fetchImpl(path, {
      method: options.method ?? 'GET',
      headers,
      credentials: 'same-origin',
      cache,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch {
    throw new ApiClientError(0, 'network_error', fr.errors.network);
  }

  if (response.ok) {
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  if (response.status === 401 && !options.skipAuthRedirect) onUnauthenticated?.();

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // corps non JSON : on retombe sur l'erreur générique
  }
  const parsed = parseErrorBody(payload);
  if (parsed) {
    throw new ApiClientError(response.status, parsed.code, parsed.message, parsed.details);
  }
  throw new ApiClientError(response.status, 'unknown_error', fr.errors.unknown);
}

/** Nouvelle clé d'idempotence pour une intention d'argent. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

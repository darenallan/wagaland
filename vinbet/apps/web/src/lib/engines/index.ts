import type { Component } from 'svelte';
import type { Game } from '@vinbet/shared/schemas';

/**
 * Moteurs de jeu (un par `engine_type`), chargés à la demande par `import()` dynamique : jamais
 * dans le bundle de l'accueil (doc 11 § 2). Un moteur par `engine_type` : L6 ajoute `crash`, L7 ajoutera les jeux instantanés.
 */
export type EngineLoader = () => Promise<{ default: Component<{ game: Game }> }>;

const ENGINES: Readonly<Record<string, EngineLoader>> = {
  crash: () => import('./crash/Crash.svelte'),
};

/** Chargeur du moteur, ou `null` pour un `engine_type` inconnu (`Object.hasOwn` : pas de clé héritée). */
export function resolveEngine(
  engineType: string,
  table: Readonly<Record<string, EngineLoader>> = ENGINES,
): EngineLoader | null {
  return Object.hasOwn(table, engineType) ? (table[engineType] ?? null) : null;
}

/**
 * Battle Factory: a single-player, Battle Frontier-style challenge in single or double battles,
 * against AI trainers. See run.ts for the rules.
 */

export * from './sets';
export * from './run';
export { FactoryBattleRunner, type FactoryBattleOptions } from './battle-runner';
export { FactoryAI } from './ai';
export { DoublesFactoryAI, createFactoryAI } from './ai-doubles';

/**
 * Battle Factory: a single-player, Battle Frontier-style challenge in single or double battles,
 * against AI trainers. See run.ts for the rules.
 */

export * from './sets';
export * from './run';
export { FactoryBattleRunner, type FactoryBattleOptions } from './battle-runner';
export { lookahead, evaluate, solveMatrixGame, DEFAULT_LOOKAHEAD, type LookaheadOptions } from './lookahead';
export { FactoryAI, AI_SKILLS, MAX_AI_SKILL, aiSkill, type AISkill } from './ai';
export { DoublesFactoryAI, createFactoryAI } from './ai-doubles';

/**
 * One-turn lookahead for the Factory Head.
 *
 * The heuristic AIs (ai.ts, ai-doubles.ts) score each option on its own, with estimated damage.
 * The Head goes further: it takes its best few choices and the player's most likely replies (the
 * player's options scored by the same heuristics, from the player's side), and plays out every
 * pair on a copy of the real battle, a few times each with fresh random rolls. Each result is
 * scored by `evaluate`. That gives a payoff for every (Head choice, player choice) pair: since both
 * choose at the same time, it is a small zero-sum game, which `solveMatrixGame` solves. The Head
 * then plays its best answer to a mix of the equilibrium (the player playing perfectly) and the
 * heuristic's prediction of the player's reply. With the prediction left out, it plays the
 * equilibrium itself, which is mixed when no single choice is safe (e.g. when attacking and
 * switching each beat a different reply).
 *
 * Tuning (simulated Head battles against a strong heuristic player, the same teams and seeds with
 * and without the lookahead): doubles wins went from 29 to 41 of 60 and singles from 43 to 48 of
 * 100. Pure equilibrium play gained less (singles 44, doubles 38), as did a next-turn threat term in
 * the evaluation or more samples per pair.
 *
 * Fairness: the copies get new random seeds, so the Head can't foresee critical hits, misses or
 * damage rolls, and any choice the player has already locked in this turn is cleared. Like every
 * Factory trainer, the Head knows the player's sets; the copy also gives it exact HP.
 */

import { Battle } from '../sim/battle';
import type { Pokemon } from '../sim/pokemon';
import { PRNG, type PRNGSeed } from '../sim/prng';
import type { Side } from '../sim/side';
import type { RankedChoice, SideID } from './ai';

export interface LookaheadOptions {
	/** Candidate choices kept for each side */
	maxChoices: number;
	/** Times each pair of choices is played out, with different random rolls */
	samples: number;
	/** Iterations for the equilibrium solver */
	iterations: number;
	/** Choices the equilibrium plays less often than this are dropped */
	minProbability: number;
	/**
	 * How much to trust the heuristic prediction of the player's reply (0-1). At 0 the Head plays the
	 * equilibrium, assuming the player plays perfectly; above 0 it plays its best answer to a mix of the
	 * equilibrium and the prediction, which exploits predictable players.
	 */
	predictionWeight: number;
}

export const DEFAULT_LOOKAHEAD: LookaheadOptions = {
	maxChoices: 10, samples: 4, iterations: 2000, minProbability: 0.05, predictionWeight: 0.5,
};

export interface LookaheadResult {
	choice: string;
	/** Our candidates with their equilibrium probability and value against the player's strategy */
	ours: { choice: string, label: string, probability: number, value: number }[];
	/** The player's candidates with their equilibrium probability */
	theirs: { choice: string, label: string, probability: number }[];
	/** Battle turns played out */
	playouts: number;
}

/**
 * Choose among `ours` for `side` by playing out each against the player's candidate `theirs`.
 * `theirs` is ignored when the other side has nothing to choose this turn. Returns null when the
 * lookahead doesn't apply (not a move request, too few candidates, ...); use the heuristic then.
 */
export function lookahead(
	battle: Battle, side: SideID, ours: RankedChoice[], theirs: RankedChoice[] | null, prng: PRNG,
	options: LookaheadOptions = DEFAULT_LOOKAHEAD
): LookaheadResult | null {
	if (battle.ended || battle.requestState !== 'move' || !ours.length) return null;
	const foeSide: SideID = side === 'p1' ? 'p2' : 'p1';
	const foeRequest = battle.getSide(foeSide).activeRequest;
	const foeChooses = !!foeRequest && !foeRequest.wait;
	if (foeChooses && !theirs?.length) return null;
	const rows = ours.slice(0, options.maxChoices);
	const cols: (RankedChoice | null)[] = foeChooses ? theirs!.slice(0, options.maxChoices) : [null];
	if (rows.length === 1) {
		return { choice: rows[0].choice, ours: [{ ...rows[0], probability: 1, value: 0 }], theirs: [], playouts: 0 };
	}

	const state = battle.toJSON();
	state.log = [];
	state.inputLog = [];
	const json = JSON.stringify(state);
	const seeds = Array.from({ length: options.samples }, () => PRNG.convertSeed([
		prng.random(0x10000), prng.random(0x10000), prng.random(0x10000), prng.random(0x10000),
	]));

	let playouts = 0;
	const matrix: (number | null)[][] = rows.map(row => cols.map(col => {
		let total = 0;
		for (const seed of seeds) {
			const value = playOut(json, seed, side, row.choice, col?.choice ?? null);
			playouts++;
			if (value === null) return null;
			total += value;
		}
		return total / seeds.length;
	}));

	// drop choices the simulator refused (shouldn't happen, but a bad candidate mustn't break the turn)
	const rowOK = rows.map((_, i) => matrix[i].every(v => v !== null));
	const colOK = cols.map((_, j) => matrix.every((r, i) => !rowOK[i] || r[j] !== null));
	const keptRows = rows.map((_, i) => i).filter(i => rowOK[i]);
	const keptCols = cols.map((_, j) => j).filter(j => colOK[j]);
	if (!keptRows.length || !keptCols.length) return null;
	const payoff = keptRows.map(i => keptCols.map(j => matrix[i][j]!));

	const { rowStrategy, colStrategy } = solveMatrixGame(payoff, options.iterations);
	let values = payoff.map(r => r.reduce((sum, v, j) => sum + v * colStrategy[j], 0));
	let weights = rowStrategy.map(p => (p >= options.minProbability ? p : 0));
	if (!weights.some(Boolean)) weights[values.indexOf(Math.max(...values))] = 1;
	const w = options.predictionWeight;
	if (w > 0 && foeChooses) {
		// the heuristic's prediction: a softmax over its scores for the player's options
		const scores = keptCols.map(j => cols[j]!.value);
		const best = Math.max(...scores);
		const prior = scores.map(v => Math.exp((v - best) / 0.1));
		const priorTotal = prior.reduce((a, b) => a + b, 0);
		const expected = colStrategy.map((p, k) => (1 - w) * p + w * prior[k] / priorTotal);
		values = payoff.map(r => r.reduce((sum, v, j) => sum + v * expected[j], 0));
		const top = Math.max(...values);
		weights = values.map(v => (v === top ? 1 : 0));
	}
	const total = weights.reduce((a, b) => a + b, 0);
	let roll = prng.random() * total;
	let pick = weights.length - 1;
	for (let k = 0; k < weights.length; k++) {
		roll -= weights[k];
		if (roll < 0) { pick = k; break; }
	}
	return {
		choice: rows[keptRows[pick]].choice,
		ours: keptRows.map((i, k) => ({
			choice: rows[i].choice, label: rows[i].label, probability: rowStrategy[k], value: values[k],
		})),
		theirs: keptCols.filter(j => cols[j]).map((j, k) => ({
			choice: cols[j]!.choice, label: cols[j]!.label, probability: colStrategy[k],
		})),
		playouts,
	};
}

/** Play one turn on a copy of the battle; returns `evaluate` afterwards, or null if a choice is refused */
function playOut(json: string, seed: PRNGSeed, side: SideID, ours: string, theirs: string | null) {
	const battle = Battle.fromJSON(json);
	battle.resetRNG(seed);
	for (const s of battle.sides) s.clearChoice();
	const foeSide: SideID = side === 'p1' ? 'p2' : 'p1';
	if (theirs !== null && !battle.getSide(foeSide).choose(theirs)) return null;
	if (!battle.getSide(side).choose(ours)) return null;
	if (!battle.allChoicesDone()) return null;
	battle.commitChoices();
	return evaluate(battle, side);
}

// -------------------------------------------------------------------------------------------------
// Evaluation
// -------------------------------------------------------------------------------------------------

const STATUS_COST: { [status: string]: number } = {
	slp: 0.35, frz: 0.45, par: 0.2, tox: 0.2, psn: 0.1, brn: 0.12,
};
const HAZARD_COST: { [condition: string]: number } = {
	stealthrock: 0.1, spikes: 0.06, toxicspikes: 0.08, stickyweb: 0.06,
};
const SCREEN_VALUE: { [condition: string]: number } = {
	reflect: 0.04, lightscreen: 0.04, auroraveil: 0.06, tailwind: 0.06,
};

/** How good the position is for `side`: their side's worth minus the other side's */
export function evaluate(battle: Battle, side: SideID) {
	const ours = battle.getSide(side);
	const theirs = ours.foe;
	if (battle.ended) {
		if (battle.winner === ours.name) return 100;
		return battle.winner === theirs.name ? -100 : 0;
	}
	return sideValue(ours) - sideValue(theirs);
}

function boostMultiplier(stage: number) {
	return stage >= 0 ? (2 + stage) / 2 : 2 / (2 - stage);
}

function sideValue(side: Side) {
	let value = 0;
	let alive = 0;
	let canTera = false;
	for (const pokemon of side.pokemon) {
		if (pokemon.fainted || pokemon.hp <= 0) continue;
		alive++;
		if (pokemon.canTerastallize) canTera = true;
		value += pokemonValue(pokemon);
	}
	const bench = Math.max(0, alive - side.active.filter(p => p && !p.fainted).length);
	for (const id in side.sideConditions) {
		const layers = side.sideConditions[id].layers || 1;
		if (HAZARD_COST[id]) value -= HAZARD_COST[id] * layers * bench;
		if (SCREEN_VALUE[id]) value += SCREEN_VALUE[id] * (side.sideConditions[id].duration || 1);
	}
	// Terastallization is a one-time resource: keep a little value on still having it
	if (canTera && alive > 1) value += 0.1;
	return value;
}

function pokemonValue(pokemon: Pokemon) {
	// 1 for being alive and up to 1 more for HP, so a knockout is worth more than chip damage
	let value = 1 + pokemon.hp / pokemon.maxhp;
	const status = pokemon.status as string;
	if (STATUS_COST[status]) {
		let cost = STATUS_COST[status];
		// burns mostly hurt physical attackers
		if (status === 'brn' && pokemon.storedStats.atk > pokemon.storedStats.spa) cost += 0.15;
		value -= cost;
	}
	if (pokemon.isActive) {
		const b = pokemon.boosts;
		const attack = Math.max(boostMultiplier(b.atk), boostMultiplier(b.spa)) - 1;
		value += 0.25 * Math.max(-0.5, Math.min(1.5, attack));
		value += 0.15 * Math.max(-0.5, Math.min(1, boostMultiplier(b.spe) - 1));
		value += 0.1 * Math.max(-0.5, Math.min(1, (boostMultiplier(b.def) + boostMultiplier(b.spd)) / 2 - 1));
		if (pokemon.volatiles['substitute']) value += 0.15;
		if (pokemon.volatiles['leechseed']) value -= 0.1;
		if (pokemon.volatiles['confusion']) value -= 0.1;
		if (pokemon.volatiles['perishsong']) value -= 0.3;
	}
	return value;
}

// -------------------------------------------------------------------------------------------------
// Equilibrium
// -------------------------------------------------------------------------------------------------

/**
 * Approximate equilibrium of a zero-sum matrix game (the row player maximizes, the column player
 * minimizes), by regret matching+ with linear averaging.
 */
export function solveMatrixGame(payoff: number[][], iterations: number) {
	const m = payoff.length, n = payoff[0].length;
	const rowRegret = new Array<number>(m).fill(0), colRegret = new Array<number>(n).fill(0);
	const rowSum = new Array<number>(m).fill(0), colSum = new Array<number>(n).fill(0);
	const strategy = (regret: number[]) => {
		const total = regret.reduce((a, b) => a + b, 0);
		return total > 0 ? regret.map(r => r / total) : regret.map(() => 1 / regret.length);
	};
	for (let t = 1; t <= iterations; t++) {
		const rowS = strategy(rowRegret), colS = strategy(colRegret);
		const rowValues = payoff.map(r => r.reduce((sum, v, j) => sum + v * colS[j], 0));
		const colValues = colS.map((_, j) => payoff.reduce((sum, r, i) => sum + r[j] * rowS[i], 0));
		const rowV = rowValues.reduce((sum, v, i) => sum + v * rowS[i], 0);
		const colV = colValues.reduce((sum, v, j) => sum + v * colS[j], 0);
		for (let i = 0; i < m; i++) {
			rowRegret[i] = Math.max(0, rowRegret[i] + rowValues[i] - rowV);
			rowSum[i] += t * rowS[i];
		}
		for (let j = 0; j < n; j++) {
			colRegret[j] = Math.max(0, colRegret[j] + colV - colValues[j]);
			colSum[j] += t * colS[j];
		}
	}
	const normalize = (sum: number[]) => {
		const total = sum.reduce((a, b) => a + b, 0);
		return sum.map(s => s / total);
	};
	return { rowStrategy: normalize(rowSum), colStrategy: normalize(colSum) };
}

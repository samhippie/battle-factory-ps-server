/**
 * Battle Factory: a challenge ("run") and the player's records.
 *
 * - Rent 3 of 6 random Pokémon (in doubles too, like the original: two lead and one waits in the back).
 * - Your Pokémon battle in the order you rented them, as in Emerald: there's no reordering, and a
 *   swapped-in Pokémon takes the place of the one it replaces.
 * - Battle a series of AI trainers. Each round is 7 battles; after each win (but the 7th) you hear about
 *   the next opponent and may swap one of your Pokémon for one of the defeated trainer's, or keep your
 *   team.
 * - Each new round you rent a fresh team from a stronger pool (singles: PU -> NU -> RU -> UU -> OU ->
 *   Uber; doubles: Class E -> D -> C -> B -> A -> S), and the trainers get smarter. The Factory Head
 *   waits at battles 21 and 42.
 * - One loss ends the run. Your best streak is recorded, separately for singles and doubles.
 *
 * This is pure logic for a single local player: the caller keeps the `FactorySave` wherever it likes
 * (it's plain JSON) and runs the battles (see battle-runner.ts).
 */

import { Dex, toID } from '../sim/dex';
import { PRNG } from '../sim/prng';
import {
	BATTLES_PER_ROUND, FORMAT_ID, HEAD_BATTLES, MODES, RENTAL_COUNT, type FactoryMode, type FactoryTier,
	type FactoryTrainer, difficultyForBattle, generateTrainer, ivsForBattle, roundForBattle, sampleSets,
	tierForRound, tierLabel,
} from './sets';

const dex = Dex.forFormat(FORMAT_ID);

export type Phase = 'rent' | 'prep' | 'battle' | 'swap' | 'over';
export type FactorySymbol = 'silver' | 'gold';

export interface FactoryRun {
	mode: FactoryMode;
	phase: Phase;
	/** Battles won in this run */
	wins: number;
	/** Rental choices on offer (rent phase) */
	rentals: PokemonSet[];
	/** Indices into `rentals` picked so far, in pick order */
	picks: number[];
	/** The current team, in rental order; the first Pokémon (first two in doubles) lead */
	team: PokemonSet[];
	/** The next (or current) opponent */
	trainer: FactoryTrainer | null;
	/** The trainer just defeated; their team is available for a swap */
	defeated: FactoryTrainer | null;
	/** Which of our Pokémon is selected to be swapped out */
	swapOut: number | null;
	swaps: number;
	/** A message about what just happened, shown once; cleared by the next action */
	notice: string;
	/** Set when the run just earned a Frontier symbol, so the notice can celebrate it */
	symbolEarned: FactorySymbol | null;
	lostTo: string | null;
	startedAt: number;
}

export interface FactoryRecord {
	best: number;
	runs: number;
	lastRun: number;
	/** Earned by beating the Factory Head at battle 21 (silver) and 42 (gold) */
	symbols: FactorySymbol[];
}

export interface FactorySave {
	version: 1;
	run: FactoryRun | null;
	records: { [mode in FactoryMode]: FactoryRecord };
}

/** What the caller needs to run the battle that `startBattle` begins */
export interface FactoryBattleSetup {
	mode: FactoryMode;
	formatid: string;
	battleNumber: number;
	team: PokemonSet[];
	trainer: FactoryTrainer;
}

/** A player action that isn't allowed right now; the message is meant for the player */
export class FactoryError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'FactoryError';
	}
}

function emptyRecord(): FactoryRecord {
	return { best: 0, runs: 0, lastRun: 0, symbols: [] };
}

export function emptySave(): FactorySave {
	return { version: 1, run: null, records: { singles: emptyRecord(), doubles: emptyRecord() } };
}

/** Accepts anything (e.g. JSON from storage) and returns a usable save, falling back to an empty one */
export function loadSave(data: unknown): FactorySave {
	const save = emptySave();
	if (!data || typeof data !== 'object') return save;
	const raw = data as Partial<FactorySave>;
	for (const mode of ['singles', 'doubles'] as const) {
		const record = raw.records?.[mode];
		if (record) save.records[mode] = { ...emptyRecord(), ...record, symbols: [...(record.symbols || [])] };
	}
	if (raw.run && typeof raw.run === 'object' && MODES[raw.run.mode]) {
		save.run = { ...raw.run, symbolEarned: raw.run.symbolEarned ?? null, notice: raw.run.notice ?? '' };
		// saves from before the next trainer was chosen at the swap: the trainer there is the defeated one
		const run = save.run;
		if (run.phase === 'swap' && run.trainer && run.trainer.name === run.defeated?.name) run.trainer = null;
		// saves from before skill and IVs scaled within a round: bring the waiting trainer up to date
		if (run.trainer && run.trainer.ivs === undefined) {
			run.trainer = {
				...run.trainer, difficulty: difficultyForBattle(run.wins + 1), ivs: ivsForBattle(run.wins + 1),
			};
		}
	}
	return save;
}

export function currentRound(run: FactoryRun) {
	return roundForBattle(run.wins + 1);
}

export function currentTier(run: FactoryRun): FactoryTier {
	return tierForRound(currentRound(run), run.mode);
}

/** 1-7: which battle of the current round is next */
export function battleInRound(run: FactoryRun) {
	return (run.wins % BATTLES_PER_ROUND) + 1;
}

function baseSpeciesID(set: PokemonSet) {
	return toID(dex.species.get(set.species).baseSpecies);
}

function speciesName(set: PokemonSet) {
	return dex.species.get(set.species).name;
}

export class FactoryChallenge {
	readonly save: FactorySave;
	readonly prng: PRNG;

	constructor(save: FactorySave | null = null, prng: PRNG = new PRNG()) {
		this.save = save || emptySave();
		this.prng = prng;
	}

	get run() {
		return this.save.run;
	}

	/** The current run, which must be in progress (and in one of `phases`, if given) */
	private requireRun(...phases: Phase[]): FactoryRun {
		const run = this.save.run;
		if (!run || run.phase === 'over') throw new FactoryError(`You don't have a Battle Factory challenge in progress.`);
		if (phases.length && !phases.includes(run.phase)) throw new FactoryError(`You can't do that right now.`);
		return run;
	}

	start(mode: FactoryMode) {
		if (!MODES[mode]) throw new FactoryError(`Unknown mode: ${mode}`);
		if (this.save.run && this.save.run.phase !== 'over') {
			throw new FactoryError(`You already have a challenge in progress. Give it up first.`);
		}
		const run: FactoryRun = {
			mode, phase: 'rent', wins: 0, rentals: [], picks: [], team: [], trainer: null, defeated: null,
			swapOut: null, swaps: 0, notice: '', symbolEarned: null, lostTo: null, startedAt: Date.now(),
		};
		this.save.run = run;
		this.newRentals(run);
		const record = this.save.records[mode];
		record.runs++;
		record.lastRun = Date.now();
		return run;
	}

	/** Rent the rental at `index`, or return it if it's already picked */
	toggleRental(index: number) {
		const run = this.requireRun('rent');
		const { teamSize } = MODES[run.mode];
		if (!run.rentals[index]) throw new FactoryError(`Invalid rental.`);
		const existing = run.picks.indexOf(index);
		if (existing >= 0) {
			run.picks.splice(existing, 1);
		} else {
			if (run.picks.length >= teamSize) throw new FactoryError(`You've already picked ${teamSize} Pokémon.`);
			run.picks.push(index);
		}
	}

	confirmTeam() {
		const run = this.requireRun('rent');
		const { teamSize } = MODES[run.mode];
		if (run.picks.length !== teamSize) throw new FactoryError(`Pick ${teamSize} Pokémon first.`);
		run.team = run.picks.map(i => run.rentals[i]);
		run.rentals = [];
		run.picks = [];
		this.prepareNextTrainer(run);
		run.notice = '';
	}

	startBattle(): FactoryBattleSetup {
		const run = this.requireRun('prep');
		run.phase = 'battle';
		run.notice = '';
		run.symbolEarned = null;
		return {
			mode: run.mode,
			formatid: MODES[run.mode].formatid,
			battleNumber: run.wins + 1,
			team: run.team.map(set => ({ ...set })),
			trainer: run.trainer!,
		};
	}

	/** The battle can't be finished (e.g. the page was reloaded mid-battle): let the player retry the same trainer */
	interruptBattle() {
		const run = this.save.run;
		if (run?.phase !== 'battle') return;
		run.phase = 'prep';
		run.notice = `Your last battle was interrupted, so you can battle ${run.trainer?.name || 'the trainer'} again.`;
	}

	finishBattle(won: boolean) {
		const run = this.requireRun('battle');
		const trainer = run.trainer!;
		const record = this.save.records[run.mode];
		if (!won) {
			run.phase = 'over';
			run.lostTo = trainer.name;
			run.notice = '';
			this.recordStreak(run);
			return;
		}
		run.wins++;
		this.recordStreak(run);
		if (trainer.isHead) {
			const symbol: FactorySymbol = run.wins >= HEAD_BATTLES[1] ? 'gold' : 'silver';
			if (!record.symbols.includes(symbol)) record.symbols.push(symbol);
			run.symbolEarned = symbol;
		}
		if (run.wins % BATTLES_PER_ROUND === 0) {
			const round = currentRound(run);
			const headWin = trainer.isHead ?
				`You defeated the Factory Head and earned the ${run.symbolEarned === 'gold' ? 'Gold' : 'Silver'} Symbol! ` : '';
			run.notice = `${headWin}Round ${round - 1} cleared! ` +
				`You return your rental Pokémon and choose new ones for round ${round} (${tierLabel(currentTier(run))}).`;
			run.trainer = null;
			run.defeated = null;
			this.newRentals(run);
		} else {
			run.notice = trainer.isHead ? `You defeated the Factory Head!` : `You defeated ${trainer.name}!`;
			// like Emerald, the next opponent is known (as hints) before the player decides on a swap
			this.prepareNextTrainer(run);
			run.defeated = trainer;
			run.phase = 'swap';
		}
	}

	/** Choose which of our Pokémon to trade away (null to cancel) */
	selectSwapOut(index: number | null) {
		const run = this.requireRun('swap');
		if (index !== null && !run.team[index]) throw new FactoryError(`Invalid team slot.`);
		run.swapOut = index;
	}

	/** Whether the defeated trainer's Pokémon at `index` could be taken now (not a duplicate of one we keep) */
	canTake(index: number) {
		const run = this.save.run;
		const incoming = run?.defeated?.team[index];
		if (run?.phase !== 'swap' || run.swapOut === null || !incoming) return false;
		const baseid = baseSpeciesID(incoming);
		return !run.team.some((set, i) => i !== run.swapOut && baseSpeciesID(set) === baseid);
	}

	/** Take the defeated trainer's Pokémon at `index` in place of the one selected with selectSwapOut */
	takeFromDefeated(index: number) {
		const run = this.requireRun('swap');
		if (run.swapOut === null) throw new FactoryError(`First choose which of your Pokémon to trade away.`);
		const incoming = run.defeated?.team[index];
		if (!incoming) throw new FactoryError(`Invalid Pokémon.`);
		if (!this.canTake(index)) throw new FactoryError(`You already have that Pokémon.`);
		const outgoing = run.team[run.swapOut];
		// the new Pokémon takes the old one's place in the lineup
		run.team[run.swapOut] = { ...incoming };
		run.swaps++;
		this.finishSwap(run);
		run.notice = `You traded ${speciesName(outgoing)} for ${speciesName(incoming)}.`;
	}

	keepTeam() {
		const run = this.requireRun('swap');
		this.finishSwap(run);
		run.notice = '';
	}

	abandon() {
		const run = this.requireRun();
		if (run.phase === 'battle') throw new FactoryError(`You're in a battle; forfeit it to give up.`);
		run.phase = 'over';
		run.lostTo = null;
		run.notice = '';
		this.recordStreak(run);
	}

	private newRentals(run: FactoryRun) {
		run.rentals = sampleSets(currentTier(run), RENTAL_COUNT, [], this.prng);
		run.picks = [];
		run.team = [];
		run.phase = 'rent';
	}

	private prepareNextTrainer(run: FactoryRun) {
		run.trainer = generateTrainer(run.wins + 1, run.team.map(set => set.species), this.prng, run.mode);
		run.defeated = null;
		run.swapOut = null;
		run.phase = 'prep';
	}

	private finishSwap(run: FactoryRun) {
		if (!run.trainer) {
			this.prepareNextTrainer(run);
			return;
		}
		run.defeated = null;
		run.swapOut = null;
		run.phase = 'prep';
	}

	private recordStreak(run: FactoryRun) {
		const record = this.save.records[run.mode];
		if (run.wins > record.best) record.best = run.wins;
	}
}

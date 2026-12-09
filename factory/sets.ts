/**
 * Battle Factory: rental pools, set resolution and trainer generation.
 *
 * Singles sets come from the Gen 9 random Battle Factory data, which is grouped by Smogon tier.
 * Doubles sets come from Gen 9 Random Doubles, grouped into classes by how strong Random Doubles
 * considers each Pokémon (its level there). Either way, each round of seven battles draws from a
 * stronger pool, much like the Battle Frontier's rental pool grows stronger as your streak grows.
 */

import { Dex, toID } from '../sim/dex';
import type { PRNG } from '../sim/prng';
import { Teams } from '../sim/teams';

export const FORMAT_ID = 'gen9frontierbattlefactory';
export const DOUBLES_FORMAT_ID = 'gen9frontierbattlefactorydoubles';
export const LEVEL = 50;
export const BATTLES_PER_ROUND = 7;
export const RENTAL_COUNT = 6;
/** Battle numbers (1-indexed) where the Factory Head appears instead of a normal trainer */
export const HEAD_BATTLES = [21, 42];

export type FactoryMode = 'singles' | 'doubles';

/** Singles tier used for rentals and opponents in each round; the last entry repeats forever */
export const ROUND_TIERS = ['PU', 'NU', 'RU', 'UU', 'OU', 'Uber'] as const;
/** Doubles classes, weakest to strongest */
export const DOUBLES_CLASSES = ['E', 'D', 'C', 'B', 'A', 'S'] as const;
export type FactoryTier = typeof ROUND_TIERS[number] | typeof DOUBLES_CLASSES[number];

/** Random Doubles levels for each class (stronger Pokémon get lower levels there) */
const DOUBLES_LEVELS: { [tier: string]: [number, number] } = {
	E: [89, 100], D: [86, 88], C: [84, 85], B: [82, 83], A: [79, 81], S: [1, 78],
};

export const MODES: {
	[mode in FactoryMode]: {
		formatid: string, name: string, teamSize: number, leads: number, tiers: readonly FactoryTier[],
	}
} = {
	singles: { formatid: FORMAT_ID, name: 'Singles', teamSize: 3, leads: 1, tiers: ROUND_TIERS },
	doubles: { formatid: DOUBLES_FORMAT_ID, name: 'Doubles', teamSize: 3, leads: 2, tiers: DOUBLES_CLASSES },
};
/** Kept for callers that only deal with singles */
export const TEAM_SIZE = MODES.singles.teamSize;

export function tierLabel(tier: FactoryTier) {
	return (DOUBLES_CLASSES as readonly string[]).includes(tier) ? `Class ${tier}` : `${tier} tier`;
}

interface RawFactorySet {
	species: string;
	weight: number;
	item: string[];
	ability: string[];
	evs: Partial<StatsTable>;
	ivs?: Partial<StatsTable>;
	nature: string[];
	teraType: string[];
	moves: string[][];
	wantsTera?: boolean;
	gender?: string;
}
interface RawFactorySpecies {
	weight: number;
	sets: RawFactorySet[];
}

const RAW_SETS: { [tier: string]: { [speciesid: string]: RawFactorySpecies } } =
	require('../data/random-battles/gen9/factory-sets.json');

const dex = Dex.forFormat(FORMAT_ID);

export function roundForBattle(battleNumber: number) {
	return Math.floor((battleNumber - 1) / BATTLES_PER_ROUND) + 1;
}

export function tierForRound(round: number, mode: FactoryMode = 'singles'): FactoryTier {
	const tiers = MODES[mode].tiers;
	return tiers[Math.min(round, tiers.length) - 1];
}

export function isHeadBattle(battleNumber: number) {
	return HEAD_BATTLES.includes(battleNumber);
}

/** Whether this is the last (7th) battle of its round, which is a step harder than the rest */
export function isRoundFinale(battleNumber: number) {
	return battleNumber % BATTLES_PER_ROUND === 0;
}

/**
 * AI skill level for normal trainers in each round; the last entry repeats forever. The 7th battle
 * of each round plays one level higher, and the Factory Head always plays at the top level.
 * Like the Battle Frontier, early rounds are forgiving and the AI keeps improving for several
 * rounds (Emerald's Factory trainers pick moves at random in rounds 1-2, avoid bad moves in
 * rounds 3-4 and use the full AI from round 5; its Factory Head always uses the full AI).
 */
export const ROUND_SKILL = [1, 2, 3, 3, 4, 4] as const;
export const HEAD_SKILL = 6;

/** AI skill: 1 = rookie trainers ... 6 = Factory Head (see AI_SKILLS in ai.ts) */
export function difficultyForBattle(battleNumber: number) {
	if (isHeadBattle(battleNumber)) return HEAD_SKILL;
	const round = roundForBattle(battleNumber);
	const base = ROUND_SKILL[Math.min(round, ROUND_SKILL.length) - 1];
	return isRoundFinale(battleNumber) ? base + 1 : base;
}

/**
 * IVs for normal trainers' Pokémon in each round, [usual, 7th battle], from Emerald's Battle Factory
 * (the last entry repeats forever). Rentals always have full IVs, so early trainers are a little
 * weaker than you. The Factory Head uses the usual IVs from two rounds ahead, as in Emerald.
 */
export const ROUND_IVS: readonly (readonly [number, number])[] = [
	[3, 6], [6, 9], [9, 12], [12, 15], [15, 18], [21, 31], [31, 31],
];

export function ivsForBattle(battleNumber: number) {
	const round = roundForBattle(battleNumber);
	const row = (r: number) => ROUND_IVS[Math.min(r, ROUND_IVS.length) - 1];
	if (isHeadBattle(battleNumber)) return row(round + 2)[0];
	return row(round)[isRoundFinale(battleNumber) ? 1 : 0];
}

/**
 * A trainer's team as it battles: every IV is lowered to the trainer's IV level. IVs the set
 * already keeps lower on purpose (0 Speed for Trick Room, 0 Attack on special attackers) stay.
 */
export function teamWithIVs(team: PokemonSet[], ivs: number | undefined): PokemonSet[] {
	if (ivs === undefined || ivs >= 31) return team;
	return team.map(set => {
		const capped = fillStats(set.ivs, 31);
		for (const stat in capped) {
			capped[stat as keyof StatsTable] = Math.min(capped[stat as keyof StatsTable], ivs);
		}
		return { ...set, ivs: capped };
	});
}

function fillStats(partial: Partial<StatsTable> | undefined, fallback: number): StatsTable {
	return {
		hp: partial?.hp ?? fallback,
		atk: partial?.atk ?? fallback,
		def: partial?.def ?? fallback,
		spa: partial?.spa ?? fallback,
		spd: partial?.spd ?? fallback,
		spe: partial?.spe ?? fallback,
	};
}

function weightedSample<T>(prng: PRNG, items: T[], weight: (item: T) => number): T {
	const total = items.reduce((sum, item) => sum + weight(item), 0);
	let roll = prng.random() * total;
	for (const item of items) {
		roll -= weight(item);
		if (roll < 0) return item;
	}
	return items[items.length - 1];
}

/** Turn one of the data's "choose one of these per slot" sets into a concrete PokemonSet. */
export function resolveSet(raw: RawFactorySet, prng: PRNG): PokemonSet {
	const moves: string[] = [];
	for (const slot of raw.moves) {
		const options = slot.filter(m => !moves.includes(m));
		if (!options.length) continue;
		moves.push(prng.sample(options));
	}
	const species = dex.species.get(raw.species);
	return {
		name: species.baseSpecies,
		species: species.name,
		item: prng.sample(raw.item),
		ability: prng.sample(raw.ability),
		moves,
		nature: prng.sample(raw.nature),
		gender: raw.gender || '',
		evs: fillStats(raw.evs, 0),
		ivs: fillStats(raw.ivs, 31),
		level: LEVEL,
		teraType: prng.sample(raw.teraType),
		shiny: prng.random(1024) === 0,
	};
}

/**
 * Pick `count` sets of distinct species from a tier. `excludeSpecies` is matched on base species,
 * so you can't be offered e.g. a second Ogerpon form.
 */
export function sampleSets(tier: FactoryTier, count: number, excludeSpecies: string[], prng: PRNG): PokemonSet[] {
	if (DOUBLES_LEVELS[tier]) return sampleDoublesSets(tier, count, excludeSpecies, prng);
	const pool = RAW_SETS[tier];
	const excluded = new Set(excludeSpecies.map(s => toID(dex.species.get(s).baseSpecies)));
	let candidates = Object.keys(pool).filter(id => !excluded.has(toID(dex.species.get(id).baseSpecies)));
	const result: PokemonSet[] = [];
	const itemsTaken = new Set<string>();
	while (result.length < count && candidates.length) {
		const speciesid = weightedSample(prng, candidates, id => pool[id].weight);
		const baseid = toID(dex.species.get(speciesid).baseSpecies);
		candidates = candidates.filter(id => toID(dex.species.get(id).baseSpecies) !== baseid);
		const rawSet = weightedSample(prng, pool[speciesid].sets, s => s.weight);
		const set = resolveSet(rawSet, prng);
		// a trainer with two Choice Scarves looks silly; re-roll the item once if possible
		if (itemsTaken.has(set.item) && rawSet.item.length > 1) {
			set.item = prng.sample(rawSet.item.filter(item => item !== set.item));
		}
		itemsTaken.add(set.item);
		result.push(set);
	}
	if (result.length < count) throw new Error(`Battle Factory: not enough ${tier} sets to sample ${count}`);
	return result;
}

// ---------------------------------------------------------------------------------------------
// Doubles sets
// ---------------------------------------------------------------------------------------------

const RAW_DOUBLES: { [speciesid: string]: { level?: number } } =
	require('../data/random-battles/gen9/doubles-sets.json');

/** Species ids in each doubles class */
const DOUBLES_POOLS: { [tier: string]: string[] } = {};
for (const [tier, [min, max]] of Object.entries(DOUBLES_LEVELS)) {
	DOUBLES_POOLS[tier] = Object.keys(RAW_DOUBLES).filter(id => {
		const level = RAW_DOUBLES[id].level || 100;
		return level >= min && level <= max && dex.species.get(id).exists;
	});
}

/** NATURES[raised][lowered] */
const NATURES: { [plus: string]: { [minus: string]: string } } = {
	atk: { spa: 'Adamant', spe: 'Brave', def: 'Lonely' },
	spa: { atk: 'Modest', spe: 'Quiet', def: 'Mild' },
	spe: { atk: 'Timid', spa: 'Jolly', def: 'Hasty' },
	def: { atk: 'Bold', spa: 'Impish', spe: 'Relaxed' },
	spd: { atk: 'Calm', spa: 'Careful', spe: 'Sassy' },
};

/**
 * Random Doubles balances its sets with levels and flat EVs. Every rental is level 50 here, so give each
 * set a proper spread instead, based on its role and moves.
 */
function doublesSpread(species: Species, moves: Move[], role: string) {
	const physical = moves.filter(m => m.category === 'Physical').length;
	const special = moves.filter(m => m.category === 'Special').length;
	const attack = physical >= special ? 'atk' : 'spa';
	// only lower an attacking stat the set doesn't use
	const unused = !physical ? 'atk' : !special ? 'spa' : null;
	const trickRoom = moves.some(m => m.id === 'trickroom') || species.baseStats.spe <= 45;
	const evs: StatsTable = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
	const ivs: Partial<StatsTable> = {};
	let nature = 'Serious';
	const support = role === 'Doubles Support' || role === 'Bulky Protect';
	if (moves.some(m => m.id === 'bodypress')) {
		// Body Press hits with Defense
		evs.hp = 252;
		evs.def = 252;
		evs.spd = 4;
		nature = trickRoom ? 'Relaxed' : special ? 'Bold' : 'Impish';
		if (trickRoom) ivs.spe = 0;
	} else if (physical + special <= 1) {
		// bulk up the weaker defense
		const bulkier = species.baseStats.def >= species.baseStats.spd ? 'spd' : 'def';
		evs.hp = 252;
		evs[bulkier] = 252;
		evs[bulkier === 'def' ? 'spd' : 'def'] = 4;
		if (trickRoom) {
			nature = NATURES[bulkier].spe;
			ivs.spe = 0;
		} else if (unused) {
			nature = NATURES[bulkier][unused];
		}
	} else if (trickRoom) {
		evs.hp = 252;
		evs[attack] = 252;
		evs.def = 4;
		nature = NATURES[attack].spe;
		ivs.spe = 0;
	} else if (support || role.includes('Bulky')) {
		evs.hp = 252;
		evs[attack] = 252;
		evs.spe = 4;
		nature = NATURES[attack][unused || 'def'];
	} else {
		evs[attack] = 252;
		evs.spe = 252;
		evs.hp = 4;
		if (species.baseStats.spe >= 80) {
			// a speed nature, lowering the unused attacking stat if there is one
			nature = unused ? NATURES.spe[unused] : 'Hasty';
		} else {
			nature = NATURES[attack][unused || 'def'];
		}
	}
	if (!physical && !moves.some(m => m.id === 'foulplay')) ivs.atk = 0;
	return { evs, ivs, nature };
}

/** Interchangeable items, offensive and defensive, used to avoid repeats within a team */
const GENERIC_ITEMS = [
	['Life Orb', 'Expert Belt', 'Lum Berry', 'Sitrus Berry'],
	['Sitrus Berry', 'Leftovers', 'Lum Berry', 'Mental Herb', 'Covert Cloak', 'Safety Goggles'],
];

let doublesGenerator: ReturnType<typeof Teams.getGenerator> | null = null;

function sampleDoublesSets(tier: FactoryTier, count: number, excludeSpecies: string[], prng: PRNG): PokemonSet[] {
	const excluded = new Set(excludeSpecies.map(s => toID(dex.species.get(s).baseSpecies)));
	// group formes so a Pokémon with many formes isn't over-represented
	const byBase = new Map<string, string[]>();
	for (const id of DOUBLES_POOLS[tier]) {
		const base = toID(dex.species.get(id).baseSpecies);
		if (excluded.has(base)) continue;
		if (!byBase.has(base)) byBase.set(base, []);
		byBase.get(base)!.push(id);
	}
	doublesGenerator ||= Teams.getGenerator('gen9randomdoublesbattle');
	const generator = doublesGenerator as any;
	const bases = [...byBase.keys()];
	const result: PokemonSet[] = [];
	const itemsTaken = new Set<string>();
	while (result.length < count && bases.length) {
		const base = bases.splice(prng.random(bases.length), 1)[0];
		const speciesid = prng.sample(byBase.get(base)!);
		// share our PRNG so anything seeded (like the tests) stays reproducible
		generator.prng = prng;
		let raw: RandomTeamsTypes.RandomSet;
		try {
			raw = generator.randomSet(speciesid, {}, false, true);
		} catch {
			continue;
		}
		const species = dex.species.get(raw.species);
		const moves = raw.moves.map(id => dex.moves.get(id));
		const spread = doublesSpread(species, moves, raw.role || '');
		let item = raw.item;
		// Random Doubles hands out the same few items a lot; swap a repeated generic item for a similar one
		if (itemsTaken.has(item)) {
			const similar = GENERIC_ITEMS.find(list => list.includes(item));
			item = similar?.find(alternative => !itemsTaken.has(alternative)) || item;
		}
		itemsTaken.add(item);
		result.push({
			name: species.baseSpecies,
			species: species.name,
			item,
			ability: raw.ability,
			moves: moves.map(move => move.name),
			nature: spread.nature,
			gender: typeof raw.gender === 'string' ? raw.gender : '',
			evs: spread.evs,
			ivs: fillStats(spread.ivs, 31),
			level: LEVEL,
			teraType: raw.teraType,
			shiny: prng.random(1024) === 0,
		});
	}
	if (result.length < count) throw new Error(`Battle Factory: not enough Class ${tier} sets to sample ${count}`);
	return result;
}

const TRAINER_CLASSES = [
	{ title: 'Ace Trainer', avatars: ['acetrainer', 'acetrainerf'] },
	{ title: 'Veteran', avatars: ['veteran', 'veteranf'] },
	{ title: 'Psychic', avatars: ['psychic', 'psychicf'] },
	{ title: 'Black Belt', avatars: ['blackbelt'] },
	{ title: 'Battle Girl', avatars: ['battlegirl'] },
	{ title: 'Scientist', avatars: ['scientist', 'scientistf'] },
	{ title: 'Hiker', avatars: ['hiker'] },
	{ title: 'Ruin Maniac', avatars: ['ruinmaniac'] },
	{ title: 'Dragon Tamer', avatars: ['dragontamer'] },
	{ title: 'Gentleman', avatars: ['gentleman'] },
	{ title: 'Lady', avatars: ['lady'] },
	{ title: 'Collector', avatars: ['collector'] },
	{ title: 'Bird Keeper', avatars: ['birdkeeper'] },
	{ title: 'Pokémon Ranger', avatars: ['pokemonranger', 'pokemonrangerf'] },
	{ title: 'Guitarist', avatars: ['guitarist'] },
];
const TRAINER_NAMES = [
	'Adeline', 'Bram', 'Callum', 'Darcy', 'Elio', 'Fern', 'Garnet', 'Hollis', 'Ines', 'Jasper', 'Kit', 'Linnea',
	'Marlow', 'Nadia', 'Orrin', 'Pia', 'Quill', 'Rosalind', 'Soren', 'Tamsin', 'Ulric', 'Vesna', 'Wren', 'Yara',
	'Zeke', 'Odette', 'Basil', 'Clio', 'Dmitri', 'Esme', 'Felix', 'Greta', 'Hugo', 'Ione', 'Juniper', 'Leif',
];

export interface FactoryTrainer {
	name: string;
	avatar: string;
	isHead: boolean;
	tier: FactoryTier;
	difficulty: number;
	/** IV level of the team in battle (see ivsForBattle); missing in saves from before IVs scaled */
	ivs?: number;
	team: PokemonSet[];
}

export function generateTrainer(
	battleNumber: number, excludeSpecies: string[], prng: PRNG, mode: FactoryMode = 'singles'
): FactoryTrainer {
	const round = roundForBattle(battleNumber);
	const isHead = isHeadBattle(battleNumber);
	// the Factory Head borrows from the next tier up
	const tier = tierForRound(isHead ? round + 1 : round, mode);
	const team = sampleSets(tier, MODES[mode].teamSize, excludeSpecies, prng);
	if (isHead) {
		return {
			name: `Factory Head Corin`,
			avatar: 'scientist-gen4',
			isHead, tier, difficulty: difficultyForBattle(battleNumber), ivs: ivsForBattle(battleNumber), team,
		};
	}
	const cls = prng.sample(TRAINER_CLASSES);
	return {
		name: `${cls.title} ${prng.sample(TRAINER_NAMES)}`,
		avatar: prng.sample(cls.avatars),
		isHead, tier, difficulty: difficultyForBattle(battleNumber), ivs: ivsForBattle(battleNumber), team,
	};
}

/**
 * A short, Frontier-style hint about the next trainer's team, so you know a little about what you're
 * walking into without seeing their whole team.
 */
export function describeTeamStyle(team: PokemonSet[]): string {
	const typeCounts: { [type: string]: number } = {};
	let physical = 0, special = 0, setup = 0, hazards = 0, status = 0, fast = 0;
	let trickRoom = 0, tailwind = 0, redirection = 0, fakeOut = 0, spread = 0;
	for (const set of team) {
		const species = dex.species.get(set.species);
		for (const type of species.types) typeCounts[type] = (typeCounts[type] || 0) + 1;
		if (species.baseStats.spe >= 100 || set.item === 'Choice Scarf') fast++;
		for (const moveName of set.moves) {
			const move = dex.moves.get(moveName);
			if (move.category === 'Physical') physical++;
			if (move.category === 'Special') special++;
			if (move.category === 'Status' && move.target === 'self' && move.boosts) setup++;
			if (['stealthrock', 'spikes', 'toxicspikes', 'stickyweb'].includes(move.id)) hazards++;
			if (move.category === 'Status' && (move.status || move.id === 'yawn')) status++;
			if (move.id === 'trickroom') trickRoom++;
			if (move.id === 'tailwind') tailwind++;
			if (['followme', 'ragepowder'].includes(move.id)) redirection++;
			if (move.id === 'fakeout') fakeOut++;
			if (move.category !== 'Status' && ['allAdjacent', 'allAdjacentFoes'].includes(move.target)) spread++;
		}
	}
	const styles = [];
	if (trickRoom) styles.push('likes to twist the dimensions with Trick Room');
	if (tailwind) styles.push('rides the Tailwind');
	if (redirection) styles.push('draws attacks away from its partner');
	if (fakeOut >= 2) styles.push('strikes fast with Fake Out');
	if (spread >= 3) styles.push('hits the whole field at once');
	if (setup >= 2) styles.push('likes to power up before attacking');
	if (hazards >= 1 && status >= 1) styles.push('wears opponents down slowly');
	if (fast >= 2) styles.push('prefers speed');
	if (physical >= 2 * special + 2) styles.push('hits hard physically');
	if (special >= 2 * physical + 2) styles.push('favors special attacks');
	const commonType = Object.entries(typeCounts).sort((a, b) => b[1] - a[1])[0];
	let hint = styles.length ? `This trainer ${styles[0]}.` : `This trainer has a flexible battle style.`;
	if (commonType && commonType[1] >= 2) {
		hint += ` Their team seems to favor ${commonType[0]}-type Pokémon.`;
	}
	return hint;
}

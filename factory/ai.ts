/**
 * Battle Factory trainer AI (singles; see ai-doubles.ts for doubles).
 *
 * The AI reads the battle protocol to track the field, and gets its own side's
 * information from requests. Like the Battle Frontier's trainers, it also knows
 * the sets on the opposing team (the factory hands them over when the battle
 * is created), which lets it estimate damage both ways.
 *
 * Each turn it scores every legal option (moves, with or without
 * Terastallization, and switches) using a simplified Gen 9 damage calculation
 * plus heuristics for status moves, then samples from the scores. Higher
 * difficulty means less randomness and smarter switching.
 *
 * This file deliberately depends only on the simulator (not on server globals)
 * so it can be driven headlessly from a BattleStream for testing.
 */

import { Dex, toID } from '../sim/dex';
import { PRNG, type PRNGSeed } from '../sim/prng';

export type SideID = 'p1' | 'p2';
type BoostName = 'atk' | 'def' | 'spa' | 'spd' | 'spe' | 'accuracy' | 'evasion';

const FORMAT_ID = 'gen9frontierbattlefactory';
export const KO_BONUS = 0.5;
export const SWITCH_COST = 0.12;

export interface MonState {
	name: string;
	species: string;
	/** Fraction of max HP, 0 to 1 */
	hp: number;
	maxhp: number | null;
	status: string;
	fainted: boolean;
	boosts: { [k in BoostName]?: number };
	tera: string | null;
	/** Current item ('' if none). Undefined means "use the set's item" */
	item?: string;
	volatiles: Set<string>;
	typesOverride: string[] | null;
	/** Move or `cant` actions since switching in (for Fake Out and friends) */
	actionsSinceSwitch: number;
	lastMove: string;
	lastMoveTurn: number;
	/** Put to sleep by the opposing side (for Sleep Clause) */
	sleptByUs: boolean;
}

export interface SideState {
	mons: Map<string, MonState>;
	/** Active Pokémon by position (a, b) */
	active: (string | null)[];
	conditions: Map<string, number>;
}

/** A Pokémon as the damage calculator sees it */
export interface Combatant {
	state: MonState;
	species: Species;
	set: PokemonSet | null;
	stats: StatsTable;
	maxhp: number;
	types: string[];
	originalTypes: string[];
	ability: string;
	item: string;
	moves: Move[];
	side: SideState;
	isOurs: boolean;
}

export interface RankedChoice {
	choice: string;
	value: number;
	label: string;
}

interface Option {
	choice: string;
	value: number;
	kind: 'move' | 'switch';
	label: string;
}

const TYPE_BOOST_ITEMS: { [item: string]: string } = {
	charcoal: 'Fire', mysticwater: 'Water', miracleseed: 'Grass', magnet: 'Electric', nevermeltice: 'Ice',
	blackbelt: 'Fighting', poisonbarb: 'Poison', softsand: 'Ground', sharpbeak: 'Flying', twistedspoon: 'Psychic',
	silverpowder: 'Bug', hardstone: 'Rock', spelltag: 'Ghost', dragonfang: 'Dragon', blackglasses: 'Dark',
	metalcoat: 'Steel', silkscarf: 'Normal', fairyfeather: 'Fairy',
};
export const HAZARDS = ['stealthrock', 'spikes', 'toxicspikes', 'stickyweb'];
/** Value of setting a hazard, per opposing Pokémon left in the back */
const HAZARD_VALUE: { [k: string]: number } = { stealthrock: 0.13, spikes: 0.08, toxicspikes: 0.06, stickyweb: 0.08 };
const BOOST_REMOVERS = ['haze', 'clearsmog', 'whirlwind', 'roar', 'dragontail'];
export const NON_FOE_TARGETS = ['self', 'allySide', 'allyTeam', 'adjacentAllyOrSelf', 'all', 'foeSide', 'allies'];
export const RECOVERY_MOVES = [
	'recover', 'roost', 'slackoff', 'softboiled', 'milkdrink', 'moonlight', 'morningsun', 'synthesis',
	'shoreup', 'healorder', 'junglehealing', 'lunarblessing',
];

export function boostMultiplier(stage = 0) {
	stage = Math.max(-6, Math.min(6, stage));
	return stage >= 0 ? (2 + stage) / 2 : 2 / (2 - stage);
}

export function parseHP(condition: string): { hp: number, maxhp: number | null, status: string, fainted: boolean } {
	const [hpPart, status] = condition.trim().split(' ');
	if (hpPart === '0' || status === 'fnt') return { hp: 0, maxhp: null, status: '', fainted: true };
	const [cur, max] = hpPart.split('/').map(Number);
	if (!max) return { hp: 1, maxhp: null, status: status || '', fainted: false };
	return { hp: cur / max, maxhp: max, status: status || '', fainted: cur <= 0 };
}

function parseIdent(ident: string): { side: SideID, position: number | null, name: string } | null {
	const match = /^(p[12])([a-z])?: (.*)$/.exec(ident.trim());
	if (!match) return null;
	return { side: match[1] as SideID, position: match[2] ? match[2].charCodeAt(0) - 97 : null, name: match[3] };
}

/** Chance that `damage` (an average-roll estimate) knocks out a target at `hp`, given the 85-100% damage roll */
export function koChance(damage: number, hp: number) {
	if (damage < hp || damage <= 0) return 0;
	// rolls go from 85% to 100% of max; our estimate is the middle
	const minRoll = damage * 0.85 / 0.925;
	return minRoll >= hp ? 1 : Math.min(1, (damage / 0.925 - hp) / (damage / 0.925 - minRoll));
}

function effectID(effect: string) {
	return toID(effect.replace(/^(move|ability|item): /, ''));
}

/**
 * How each AI skill level plays. The battle number picks the level (see `difficultyForBattle` in
 * sets.ts): rookies in the first round, sharper trainers later, a step up for the 7th battle of
 * each round, and the Factory Head at the top.
 */
export interface AISkill {
	/** Chance of ignoring the scores and doing something at random */
	randomChance: number;
	/** Softmax temperature over option scores: lower picks the best option more reliably */
	temperature: number;
	/**
	 * Which voluntary switches are considered: none; only those better than the best move by
	 * `switchMargin`; or all of them
	 */
	switching: 'never' | 'clear' | 'all';
	switchMargin: number;
	/** Whether forced switches (after a faint) pick the best replacement rather than sampling */
	bestForcedSwitch: boolean;
	/** Whether to play out the best choices against the player's likely replies (see lookahead.ts) */
	lookahead: boolean;
}

export const AI_SKILLS: { [level: number]: AISkill } = {
	1: {
		randomChance: 0.25, temperature: 0.2, switching: 'never', switchMargin: 0,
		bestForcedSwitch: false, lookahead: false,
	},
	2: {
		randomChance: 0.1, temperature: 0.15, switching: 'clear', switchMargin: 0.25,
		bestForcedSwitch: true, lookahead: false,
	},
	3: {
		randomChance: 0.03, temperature: 0.1, switching: 'clear', switchMargin: 0.15,
		bestForcedSwitch: true, lookahead: false,
	},
	4: { randomChance: 0, temperature: 0.06, switching: 'all', switchMargin: 0, bestForcedSwitch: true, lookahead: false },
	5: { randomChance: 0, temperature: 0.04, switching: 'all', switchMargin: 0, bestForcedSwitch: true, lookahead: false },
	// the Factory Head: plays out its options against your likely replies (lookahead.ts)
	6: { randomChance: 0, temperature: 0.02, switching: 'all', switchMargin: 0, bestForcedSwitch: true, lookahead: true },
};
export const MAX_AI_SKILL = 6;

export function aiSkill(difficulty: number): AISkill {
	return AI_SKILLS[Math.max(1, Math.min(MAX_AI_SKILL, Math.round(difficulty)))];
}

export class FactoryAI {
	readonly side: SideID;
	readonly foeSide: SideID;
	readonly difficulty: number;
	readonly skill: AISkill;
	readonly prng: PRNG;
	readonly dex = Dex.forFormat(FORMAT_ID);
	/** Sets on the opposing team, keyed by nickname */
	readonly foeSets: Map<string, PokemonSet>;
	readonly sides: { [k in SideID]: SideState };
	weather = '';
	terrain = '';
	trickRoom = false;
	turn = 0;
	/** The last request we received; kept for debugging */
	request: AnyObject | null = null;
	/** If set, decisions (with their option scores) are reported here */
	debugLog: ((message: string) => void) | null = null;
	/** Spread moves deal 75% damage when they hit more than one target */
	readonly isDoubles: boolean = false;
	/** Whether the format has Sleep Clause (only one opposing Pokémon may be put to sleep) */
	readonly sleepClause: boolean = true;

	constructor(side: SideID, options: { difficulty?: number, foeTeam?: PokemonSet[], seed?: PRNGSeed | null } = {}) {
		this.side = side;
		this.foeSide = side === 'p1' ? 'p2' : 'p1';
		this.difficulty = options.difficulty ?? 3;
		this.skill = aiSkill(this.difficulty);
		this.prng = PRNG.get(options.seed);
		this.foeSets = new Map((options.foeTeam || []).map(set => [set.name || set.species, set]));
		this.sides = {
			p1: { mons: new Map(), active: [], conditions: new Map() },
			p2: { mons: new Map(), active: [], conditions: new Map() },
		};
	}

	// ---------------------------------------------------------------------------------------------
	// Protocol tracking
	// ---------------------------------------------------------------------------------------------

	/**
	 * Feed a chunk of battle log. `|split|` blocks are understood: the secret (exact) line is used and
	 * the public copy is skipped, so it's fine to feed this the raw omniscient output.
	 */
	receiveLog(lines: string[]) {
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			if (line.startsWith('|split|')) {
				this.receiveLine(lines[i + 1] || '');
				i += 2;
				continue;
			}
			this.receiveLine(line);
		}
	}

	protected mon(side: SideID, name: string): MonState {
		let state = this.sides[side].mons.get(name);
		if (!state) {
			state = {
				name, species: name, hp: 1, maxhp: null, status: '', fainted: false, boosts: {}, tera: null,
				volatiles: new Set(), typesOverride: null, actionsSinceSwitch: 0, lastMove: '', lastMoveTurn: -1,
				sleptByUs: false,
			};
			this.sides[side].mons.set(name, state);
		}
		return state;
	}

	protected monFromIdent(ident: string | undefined) {
		if (!ident) return null;
		const parsed = parseIdent(ident);
		if (!parsed) return null;
		return { ...parsed, state: this.mon(parsed.side, parsed.name) };
	}

	protected sideFromArg(arg: string | undefined): SideID | null {
		const match = /^(p[12])/.exec(arg || '');
		return match ? match[1] as SideID : null;
	}

	protected setHP(state: MonState, condition: string | undefined) {
		if (!condition) return;
		const parsed = parseHP(condition);
		state.hp = parsed.hp;
		if (parsed.maxhp && !condition.includes('/100')) state.maxhp = parsed.maxhp;
		if (parsed.fainted) {
			state.fainted = true;
			state.hp = 0;
		}
		state.status = parsed.fainted ? '' : parsed.status;
	}

	receiveLine(line: string) {
		if (!line.startsWith('|')) return;
		const args = line.slice(1).split('|');
		const cmd = args[0];
		switch (cmd) {
		case 'turn':
			this.turn = parseInt(args[1]) || this.turn;
			break;
		case 'switch': case 'drag': case 'replace': {
			const target = this.monFromIdent(args[1]);
			if (!target) break;
			const side = this.sides[target.side];
			const position = target.position ?? 0;
			const previous = side.active[position];
			if (cmd !== 'replace' && previous && previous !== target.name) {
				const old = side.mons.get(previous);
				if (old) this.resetVolatiles(old);
			}
			side.active[position] = target.name;
			target.state.species = args[2].split(',')[0];
			if (cmd !== 'replace') {
				this.resetVolatiles(target.state);
				this.setHP(target.state, args[3]);
			}
			break;
		}
		case 'swap': {
			// Ally Switch and friends: |swap|p1a: NAME|NEWPOSITION (the ident has the old position)
			const target = this.monFromIdent(args[1]);
			const newPosition = parseInt(args[2]);
			if (!target || target.position === null || isNaN(newPosition)) break;
			const side = this.sides[target.side];
			const other = side.active[newPosition] ?? null;
			side.active[newPosition] = target.name;
			side.active[target.position] = other;
			break;
		}
		case 'detailschange': case '-formechange': {
			const target = this.monFromIdent(args[1]);
			if (target) target.state.species = args[2].split(',')[0];
			break;
		}
		case 'faint': {
			const target = this.monFromIdent(args[1]);
			if (target) {
				target.state.fainted = true;
				target.state.hp = 0;
			}
			break;
		}
		case '-damage': case '-heal': case '-sethp': {
			const target = this.monFromIdent(args[1]);
			if (target) this.setHP(target.state, args[2]);
			break;
		}
		case '-status': {
			const target = this.monFromIdent(args[1]);
			if (target) {
				target.state.status = args[2];
				if (args[2] === 'slp' && target.side === this.foeSide && !line.includes('[from] move: Rest')) {
					target.state.sleptByUs = true;
				}
			}
			break;
		}
		case '-curestatus': {
			const target = this.monFromIdent(args[1]);
			if (target) {
				target.state.status = '';
				target.state.sleptByUs = false;
			}
			break;
		}
		case '-cureteam': {
			const side = this.sideFromArg(args[1]);
			if (side) for (const mon of this.sides[side].mons.values()) mon.status = '';
			break;
		}
		case '-boost': case '-unboost': {
			const target = this.monFromIdent(args[1]);
			if (!target) break;
			const stat = args[2] as BoostName;
			const amount = (parseInt(args[3]) || 0) * (cmd === '-boost' ? 1 : -1);
			target.state.boosts[stat] = Math.max(-6, Math.min(6, (target.state.boosts[stat] || 0) + amount));
			break;
		}
		case '-setboost': {
			const target = this.monFromIdent(args[1]);
			if (target) target.state.boosts[args[2] as BoostName] = parseInt(args[3]) || 0;
			break;
		}
		case '-clearboost': case '-clearallboost': {
			if (cmd === '-clearallboost') {
				for (const side of Object.values(this.sides)) {
					for (const mon of side.mons.values()) mon.boosts = {};
				}
			} else {
				const target = this.monFromIdent(args[1]);
				if (target) target.state.boosts = {};
			}
			break;
		}
		case '-clearnegativeboost': case '-clearpositiveboost': {
			const target = this.monFromIdent(args[1]);
			if (!target) break;
			for (const stat in target.state.boosts) {
				const value = target.state.boosts[stat as BoostName]!;
				if ((cmd === '-clearnegativeboost' && value < 0) || (cmd === '-clearpositiveboost' && value > 0)) {
					delete target.state.boosts[stat as BoostName];
				}
			}
			break;
		}
		case '-invertboost': {
			const target = this.monFromIdent(args[1]);
			if (!target) break;
			for (const stat in target.state.boosts) {
				target.state.boosts[stat as BoostName]! *= -1;
			}
			break;
		}
		case '-copyboost': {
			const source = this.monFromIdent(args[1]);
			const target = this.monFromIdent(args[2]);
			if (source && target) target.state.boosts = { ...source.state.boosts };
			break;
		}
		case '-terastallize': {
			const target = this.monFromIdent(args[1]);
			if (target) target.state.tera = args[2];
			break;
		}
		case '-start': {
			const target = this.monFromIdent(args[1]);
			if (!target) break;
			const effect = effectID(args[2]);
			if (effect === 'typechange') {
				target.state.typesOverride = args[3].split('/');
			} else {
				target.state.volatiles.add(effect);
			}
			break;
		}
		case '-end': {
			const target = this.monFromIdent(args[1]);
			if (target) target.state.volatiles.delete(effectID(args[2]));
			break;
		}
		case '-item': {
			const target = this.monFromIdent(args[1]);
			if (target) target.state.item = toID(args[2]);
			break;
		}
		case '-enditem': {
			const target = this.monFromIdent(args[1]);
			if (target) target.state.item = '';
			break;
		}
		case '-activate': {
			const target = this.monFromIdent(args[1]);
			if (target && effectID(args[2]) === 'disguise') target.state.volatiles.add('disguisebusted');
			break;
		}
		case '-weather':
			this.weather = args[1] === 'none' ? '' : toID(args[1]);
			break;
		case '-fieldstart': {
			const effect = effectID(args[1]);
			if (effect.endsWith('terrain')) this.terrain = effect;
			if (effect === 'trickroom') this.trickRoom = true;
			break;
		}
		case '-fieldend': {
			const effect = effectID(args[1]);
			if (effect === this.terrain) this.terrain = '';
			if (effect === 'trickroom') this.trickRoom = false;
			break;
		}
		case '-sidestart': {
			const side = this.sideFromArg(args[1]);
			if (!side) break;
			const effect = effectID(args[2]);
			const conditions = this.sides[side].conditions;
			conditions.set(effect, (conditions.get(effect) || 0) + 1);
			break;
		}
		case '-sideend': {
			const side = this.sideFromArg(args[1]);
			if (side) this.sides[side].conditions.delete(effectID(args[2]));
			break;
		}
		case 'move': case 'cant': {
			const target = this.monFromIdent(args[1]);
			if (!target) break;
			target.state.actionsSinceSwitch++;
			if (cmd === 'move') {
				target.state.lastMove = toID(args[2]);
				target.state.lastMoveTurn = this.turn;
			}
			break;
		}
		}
	}

	protected resetVolatiles(state: MonState) {
		state.boosts = {};
		state.volatiles = new Set(state.volatiles.has('disguisebusted') ? ['disguisebusted'] : []);
		state.typesOverride = null;
		state.actionsSinceSwitch = 0;
		state.lastMove = '';
	}

	// ---------------------------------------------------------------------------------------------
	// Building combatants
	// ---------------------------------------------------------------------------------------------

	protected calcStats(species: Species, set: PokemonSet): StatsTable {
		const nature = this.dex.natures.get(set.nature || 'Serious');
		const level = set.level || 50;
		const stats = {} as StatsTable;
		for (const stat of ['hp', 'atk', 'def', 'spa', 'spd', 'spe'] as const) {
			const base = species.baseStats[stat];
			const iv = set.ivs?.[stat] ?? 31;
			const ev = set.evs?.[stat] ?? 0;
			const core = Math.floor((2 * base + iv + Math.floor(ev / 4)) * level / 100);
			if (stat === 'hp') {
				stats.hp = species.maxHP || core + level + 10;
			} else {
				let value = core + 5;
				if (nature.plus === stat) value = Math.floor(value * 110 / 100);
				if (nature.minus === stat) value = Math.floor(value * 90 / 100);
				stats[stat] = value;
			}
		}
		return stats;
	}

	protected typesOf(state: MonState, species: Species) {
		if (state.tera && state.tera !== 'Stellar') return [state.tera];
		return state.typesOverride || [...species.types];
	}

	/** Our own active Pokémon, built from the request */
	protected ourCombatant(request: AnyObject, index: number): Combatant | null {
		const data = request.side.pokemon[index];
		if (!data) return null;
		const name = data.ident.slice(data.ident.indexOf(': ') + 2);
		const state = this.mon(this.side, name);
		const species = this.dex.species.get(data.details.split(',')[0]);
		const parsed = parseHP(data.condition);
		state.hp = parsed.hp;
		state.status = parsed.status;
		state.fainted = parsed.fainted;
		if (data.terastallized) state.tera = data.terastallized;
		const maxhp = parsed.maxhp || 100;
		const set: PokemonSet = {
			name, species: species.name, item: data.item, ability: data.ability || data.baseAbility,
			moves: data.moves, nature: '', evs: {} as StatsTable, ivs: {} as StatsTable, gender: '',
			teraType: data.teraType, level: 50,
		};
		return {
			state, species, set,
			stats: { hp: maxhp, ...data.stats },
			maxhp,
			types: this.typesOf(state, species),
			originalTypes: [...species.types],
			ability: toID(data.ability || data.baseAbility),
			item: toID(data.item),
			moves: (data.moves as string[]).map(m => this.dex.moves.get(m)),
			side: this.sides[this.side],
			isOurs: true,
		};
	}

	/** An opposing Pokémon, built from the set the factory told us about */
	protected foeCombatant(name: string): Combatant | null {
		const state = this.sides[this.foeSide].mons.get(name);
		const set = this.foeSets.get(name) || null;
		if (!state && !set) return null;
		const monState = state || this.mon(this.foeSide, name);
		const species = this.dex.species.get(monState.species !== name ? monState.species : set?.species || name);
		const fallbackSet: PokemonSet = {
			name, species: species.name, item: '', ability: species.abilities[0], moves: [], nature: 'Hardy',
			evs: { hp: 84, atk: 84, def: 84, spa: 84, spd: 84, spe: 84 }, ivs: {} as StatsTable, gender: '', level: 50,
		};
		const effectiveSet = set || fallbackSet;
		const stats = this.calcStats(species, effectiveSet);
		return {
			state: monState, species, set: effectiveSet,
			stats,
			maxhp: stats.hp,
			types: this.typesOf(monState, species),
			originalTypes: [...species.types],
			ability: toID(effectiveSet.ability),
			item: monState.item ?? toID(effectiveSet.item),
			moves: effectiveSet.moves.map(m => this.dex.moves.get(m)),
			side: this.sides[this.foeSide],
			isOurs: false,
		};
	}

	/** Same Pokémon, as if it had Terastallized into `teraType` */
	protected withTera(c: Combatant, teraType: string): Combatant {
		const state = { ...c.state, tera: teraType };
		return { ...c, state, types: teraType === 'Stellar' ? c.types : [teraType] };
	}

	/** Same Pokémon at a different HP fraction (e.g. after taking a hit on the switch) */
	protected atHP(c: Combatant, hp: number): Combatant {
		return { ...c, state: { ...c.state, hp: Math.max(0, hp) } };
	}

	// ---------------------------------------------------------------------------------------------
	// Damage estimation
	// ---------------------------------------------------------------------------------------------

	protected isGrounded(c: Combatant) {
		if (c.item === 'ironball') return true;
		if (c.types.includes('Flying')) return false;
		if (c.ability === 'levitate' || c.item === 'airballoon') return false;
		if (c.state.volatiles.has('magnetrise')) return false;
		return true;
	}

	protected moveType(att: Combatant, move: Move) {
		const id = move.id;
		if ((id === 'terablast' || id === 'terastarstorm') && att.state.tera && att.state.tera !== 'Stellar') {
			return att.state.tera;
		}
		if (id === 'weatherball') {
			if (['sunnyday', 'desolateland'].includes(this.weather)) return 'Fire';
			if (['raindance', 'primordialsea'].includes(this.weather)) return 'Water';
			if (this.weather === 'sandstorm') return 'Rock';
			if (this.weather === 'snowscape' || this.weather === 'snow') return 'Ice';
		}
		if (id === 'terrainpulse' && this.terrain && this.isGrounded(att)) {
			return ({
				electricterrain: 'Electric', grassyterrain: 'Grass', mistyterrain: 'Fairy', psychicterrain: 'Psychic',
			} as { [k: string]: string })[this.terrain] || 'Normal';
		}
		if (id === 'ivycudgel') {
			const forme = toID(att.species.forme);
			if (forme.startsWith('hearthflame')) return 'Fire';
			if (forme.startsWith('wellspring')) return 'Water';
			if (forme.startsWith('cornerstone')) return 'Rock';
		}
		if (id === 'ragingbull') {
			const forme = toID(att.species.forme);
			if (forme.includes('combat')) return 'Fighting';
			if (forme.includes('blaze')) return 'Fire';
			if (forme.includes('aqua')) return 'Water';
		}
		if (id === 'revelationdance') return att.types[0];
		if (move.type === 'Normal') {
			const ate: { [k: string]: string } = {
				aerilate: 'Flying', pixilate: 'Fairy', refrigerate: 'Ice', galvanize: 'Electric',
			};
			if (ate[att.ability]) return ate[att.ability];
		}
		if (att.ability === 'liquidvoice' && move.flags['sound']) return 'Water';
		if (att.ability === 'normalize') return 'Normal';
		return move.type;
	}

	protected moveCategory(att: Combatant, move: Move) {
		if (['terablast', 'photongeyser', 'shellsidearm', 'terastarstorm'].includes(move.id)) {
			const atk = att.stats.atk * boostMultiplier(att.state.boosts.atk);
			const spa = att.stats.spa * boostMultiplier(att.state.boosts.spa);
			if (move.id === 'terablast' && !att.state.tera) return move.category;
			return atk > spa ? 'Physical' : 'Special';
		}
		return move.category;
	}

	effectiveSpeed(c: Combatant) {
		let speed = c.stats.spe * boostMultiplier(c.state.boosts.spe);
		if (c.state.status === 'par' && c.ability !== 'quickfeet') speed *= 0.5;
		if (c.item === 'choicescarf') speed *= 1.5;
		if (c.item === 'ironball') speed *= 0.5;
		const weatherAbilities: { [k: string]: string[] } = {
			swiftswim: ['raindance', 'primordialsea'], chlorophyll: ['sunnyday', 'desolateland'],
			sandrush: ['sandstorm'], slushrush: ['snowscape', 'snow'],
		};
		if (weatherAbilities[c.ability]?.includes(this.weather)) speed *= 2;
		if (c.ability === 'surgesurfer' && this.terrain === 'electricterrain') speed *= 2;
		if (c.ability === 'quickfeet' && c.state.status) speed *= 1.5;
		if (c.ability === 'unburden' && c.state.item === '') speed *= 2;
		if (c.side.conditions.has('tailwind')) speed *= 2;
		if (['protosynthesis', 'quarkdrive'].includes(c.ability)) {
			const active = c.item === 'boosterenergy' ||
				(c.ability === 'protosynthesis' && this.weather === 'sunnyday') ||
				(c.ability === 'quarkdrive' && this.terrain === 'electricterrain');
			const { hp, ...rest } = c.stats;
			if (active && Math.max(...Object.values(rest)) === rest.spe) speed *= 1.5;
		}
		return speed;
	}

	protected priority(att: Combatant, def: Combatant | null, move: Move) {
		let priority = move.priority;
		if (att.ability === 'prankster' && move.category === 'Status') priority++;
		if (att.ability === 'galewings' && move.type === 'Flying' && att.state.hp >= 1) priority++;
		if (att.ability === 'triage' && move.flags['heal']) priority += 3;
		if (move.id === 'grassyglide' && this.terrain === 'grassyterrain' && this.isGrounded(att)) priority++;
		return priority;
	}

	/** Positive if `a` moves before `b` (given priorities), 0 for a speed tie */
	protected speedCompare(a: Combatant, aPriority: number, b: Combatant, bPriority: number) {
		if (aPriority !== bPriority) return aPriority - bPriority;
		const diff = this.effectiveSpeed(a) - this.effectiveSpeed(b);
		return this.trickRoom ? -diff : diff;
	}

	protected basePower(att: Combatant, def: Combatant, move: Move, attMovesFirst: boolean): number {
		const weight = (c: Combatant) => c.species.weighthg;
		switch (move.id) {
		case 'lowkick': case 'grassknot': {
			const w = weight(def);
			return w >= 2000 ? 120 : w >= 1000 ? 100 : w >= 500 ? 80 : w >= 250 ? 60 : w >= 100 ? 40 : 20;
		}
		case 'heavyslam': case 'heatcrash': {
			const ratio = weight(att) / weight(def);
			return ratio >= 5 ? 120 : ratio >= 4 ? 100 : ratio >= 3 ? 80 : ratio >= 2 ? 60 : 40;
		}
		case 'gyroball':
			return Math.min(150, Math.floor(25 * this.effectiveSpeed(def) / Math.max(1, this.effectiveSpeed(att))) + 1);
		case 'electroball': {
			const ratio = this.effectiveSpeed(att) / Math.max(1, this.effectiveSpeed(def));
			return ratio >= 4 ? 150 : ratio >= 3 ? 120 : ratio >= 2 ? 80 : ratio >= 1 ? 60 : 40;
		}
		case 'eruption': case 'waterspout': case 'dragonenergy':
			return Math.max(1, 150 * att.state.hp);
		case 'reversal': case 'flail': {
			const p = Math.floor(48 * att.state.hp);
			return p <= 1 ? 200 : p <= 4 ? 150 : p <= 9 ? 100 : p <= 16 ? 80 : p <= 32 ? 40 : 20;
		}
		case 'hex': case 'infernalparade': case 'bittermalice':
			return def.state.status ? move.basePower * 2 : move.basePower;
		case 'facade':
			return att.state.status ? 140 : 70;
		case 'acrobatics':
			return att.item ? 55 : 110;
		case 'knockoff':
			return def.item ? 97.5 : 65;
		case 'storedpower': case 'powertrip': {
			const positive = Object.values(att.state.boosts).reduce((sum, b) => sum + Math.max(0, b || 0), 0);
			return 20 + 20 * positive;
		}
		case 'lastrespects': {
			const fainted = [...att.side.mons.values()].filter(m => m.fainted).length;
			return 50 + 50 * fainted;
		}
		case 'boltbeak': case 'fishiousrend':
			return attMovesFirst ? 170 : 85;
		case 'payback':
			return attMovesFirst ? 50 : 100;
		case 'weatherball':
			return this.weather ? 100 : 50;
		case 'terrainpulse':
			return this.terrain && this.isGrounded(att) ? 100 : 50;
		case 'expandingforce':
			return this.terrain === 'psychicterrain' && this.isGrounded(att) ? 120 : 80;
		case 'risingvoltage':
			return this.terrain === 'electricterrain' && this.isGrounded(def) ? 140 : 70;
		case 'psyblade':
			return this.terrain === 'electricterrain' ? 120 : 80;
		case 'brine':
			return def.state.hp <= 0.5 ? 130 : 65;
		case 'hardpress':
			return Math.max(1, 100 * def.state.hp);
		case 'crushgrip': case 'wringout':
			return Math.max(1, 120 * def.state.hp);
		case 'tripleaxel':
			return 40;
		case 'triplekick':
			return 20;
		case 'terablast':
			return att.state.tera === 'Stellar' ? 100 : 80;
		}
		return move.basePower || 60;
	}

	protected hits(att: Combatant, move: Move) {
		if (!move.multihit) return 1;
		if (typeof move.multihit === 'number') {
			if (move.id === 'populationbomb') return att.item === 'loadeddice' ? 7 : att.ability === 'skilllink' ? 10 : 5;
			return move.multihit;
		}
		const [min, max] = move.multihit;
		if (att.ability === 'skilllink') return max;
		if (att.item === 'loadeddice') return max === 5 ? 4.5 : max;
		return min === 2 && max === 5 ? 3.1 : (min + max) / 2;
	}

	/** Is `def` immune to `move` because of its ability or item? */
	protected abilityImmune(att: Combatant, def: Combatant, move: Move, type: string) {
		const moldBreaker = ['moldbreaker', 'teravolt', 'turboblaze'].includes(att.ability) || move.ignoreAbility;
		if (!moldBreaker) {
			switch (def.ability) {
			case 'levitate': if (type === 'Ground' && move.id !== 'thousandarrows') return true; break;
			case 'flashfire': case 'wellbakedbody': if (type === 'Fire') return true; break;
			case 'waterabsorb': case 'stormdrain': case 'dryskin': if (type === 'Water') return true; break;
			case 'voltabsorb': case 'lightningrod': case 'motordrive': if (type === 'Electric') return true; break;
			case 'sapsipper': if (type === 'Grass') return true; break;
			case 'eartheater': if (type === 'Ground') return true; break;
			case 'windrider': if (move.flags['wind']) return true; break;
			case 'bulletproof': if (move.flags['bullet']) return true; break;
			case 'soundproof': if (move.flags['sound']) return true; break;
			case 'goodasgold': if (move.category === 'Status' && move.target !== 'self') return true; break;
			case 'wonderguard':
				if (move.category !== 'Status' && this.dex.getEffectiveness(type, def.types) <= 0) return true;
				break;
			}
		}
		if (type === 'Ground' && def.item === 'airballoon' && move.id !== 'thousandarrows') return true;
		const powderImmune = def.types.includes('Grass') || def.ability === 'overcoat' || def.item === 'safetygoggles';
		if (move.flags['powder'] && powderImmune) {
			return true;
		}
		return false;
	}

	/**
	 * Expected damage of `move` from `att` to `def`, as a fraction of `def`'s max HP (not capped at
	 * current HP). Returns 0 for status moves and immunities.
	 */
	estimateDamage(att: Combatant, def: Combatant, move: Move, attMovesFirst = true): number {
		if (move.category === 'Status') return 0;
		const type = this.moveType(att, move);
		const ignoresGhostImmunity = ['scrappy', 'mindseye'].includes(att.ability) && ['Normal', 'Fighting'].includes(type);
		const defTypes = ignoresGhostImmunity ? def.types.filter(t => t !== 'Ghost') : def.types;
		if (defTypes.length && !this.dex.getImmunity(type, defTypes)) return 0;
		if (type === 'Ground' && !this.isGrounded(def) && move.id !== 'thousandarrows') return 0;
		if (this.abilityImmune(att, def, move, type)) return 0;
		if (move.id === 'sheercold' && def.types.includes('Ice')) return 0;
		if (move.ohko) return def.state.hp;
		if (['psychicterrain'].includes(this.terrain) && this.priority(att, def, move) > 0 && this.isGrounded(def)) return 0;

		// fixed damage
		const level = att.set?.level || 50;
		if (move.damage === 'level') return level / def.maxhp;
		if (typeof move.damage === 'number') return move.damage / def.maxhp;
		if (['superfang', 'ruination', 'naturesmadness'].includes(move.id)) return def.state.hp / 2;
		if (move.id === 'finalgambit') return att.state.hp * att.maxhp / def.maxhp;
		if (move.id === 'endeavor') {
			return Math.max(0, def.state.hp - att.state.hp * att.maxhp / def.maxhp);
		}

		const category = this.moveCategory(att, move);
		const physical = category === 'Physical';
		let bp = this.basePower(att, def, move, attMovesFirst);
		if (att.ability === 'technician' && bp <= 60) bp *= 1.5;

		// attacking stat
		let attacker = att;
		let atkStat: 'atk' | 'def' | 'spa' = physical ? 'atk' : 'spa';
		if (move.id === 'foulplay') attacker = def;
		if (move.id === 'bodypress') atkStat = 'def';
		let attack = attacker.stats[atkStat];
		if (def.ability !== 'unaware') attack *= boostMultiplier(attacker.state.boosts[atkStat]);
		if (atkStat === 'atk') {
			if (['hugepower', 'purepower'].includes(att.ability)) attack *= 2;
			if (['hustle', 'gorillatactics'].includes(att.ability)) attack *= 1.5;
			if (att.ability === 'guts' && att.state.status) attack *= 1.5;
			if (att.item === 'choiceband') attack *= 1.5;
			if (att.ability === 'orichalcumpulse' && this.weather === 'sunnyday') attack *= 1.333;
			if (def.ability === 'tabletsofruin' && att.ability !== 'tabletsofruin') attack *= 0.75;
		} else if (atkStat === 'spa') {
			if (att.item === 'choicespecs') attack *= 1.5;
			if (att.ability === 'solarpower' && this.weather === 'sunnyday') attack *= 1.5;
			if (att.ability === 'hadronengine' && this.terrain === 'electricterrain') attack *= 1.333;
			if (def.ability === 'vesselofruin' && att.ability !== 'vesselofruin') attack *= 0.75;
		}

		// defending stat
		const defStat: 'def' | 'spd' = physical || ['psyshock', 'psystrike', 'secretsword'].includes(move.id) ? 'def' : 'spd';
		let defense = def.stats[defStat];
		if (att.ability !== 'unaware' && !move.ignoreDefensive) defense *= boostMultiplier(def.state.boosts[defStat]);
		if (defStat === 'def') {
			if (def.ability === 'furcoat') defense *= 2;
			if (this.weather.startsWith('snow') && def.types.includes('Ice')) defense *= 1.5;
			if (att.ability === 'swordofruin' && def.ability !== 'swordofruin') defense *= 0.75;
		} else {
			if (def.item === 'assaultvest') defense *= 1.5;
			if (this.weather === 'sandstorm' && def.types.includes('Rock')) defense *= 1.5;
			if (att.ability === 'beadsofruin' && def.ability !== 'beadsofruin') defense *= 0.75;
		}
		if (def.item === 'eviolite' && def.species.nfe) defense *= 1.5;

		let damage = Math.floor(Math.floor(2 * level / 5 + 2) * bp * attack / Math.max(1, defense) / 50) + 2;

		// weather & terrain
		if (['sunnyday', 'desolateland'].includes(this.weather)) {
			if (type === 'Fire') damage *= 1.5;
			if (type === 'Water' && move.id !== 'hydrosteam') damage *= 0.5;
		} else if (['raindance', 'primordialsea'].includes(this.weather)) {
			if (type === 'Water') damage *= 1.5;
			if (type === 'Fire') damage *= 0.5;
		}
		if (this.terrain && this.isGrounded(att)) {
			if (this.terrain === 'electricterrain' && type === 'Electric') damage *= 1.3;
			if (this.terrain === 'grassyterrain' && type === 'Grass') damage *= 1.3;
			if (this.terrain === 'psychicterrain' && type === 'Psychic') damage *= 1.3;
		}
		if (this.terrain === 'mistyterrain' && type === 'Dragon' && this.isGrounded(def)) damage *= 0.5;
		if (this.terrain === 'grassyterrain' && ['earthquake', 'bulldoze'].includes(move.id)) damage *= 0.5;

		damage *= 0.925; // average random roll
		if (this.isDoubles && ['allAdjacent', 'allAdjacentFoes'].includes(move.target)) damage *= 0.75;

		// STAB
		if (type !== '???') {
			const original = att.originalTypes.includes(type);
			const tera = att.state.tera === type;
			let stab = 1;
			if (original || tera) stab = att.ability === 'adaptability' ? 2 : 1.5;
			if (original && tera) stab = att.ability === 'adaptability' ? 2.25 : 2;
			if (att.state.tera === 'Stellar' && original) stab = 2;
			damage *= stab;
		}

		// type effectiveness
		let effectiveness = defTypes.length ? 2 ** this.dex.getEffectiveness(type, defTypes) : 1;
		if (move.id === 'freezedry' && def.types.includes('Water')) effectiveness *= 4;
		if (move.id === 'flyingpress') effectiveness *= 2 ** this.dex.getEffectiveness('Flying', def.types);
		damage *= effectiveness;
		if (['collisioncourse', 'electrodrift'].includes(move.id) && effectiveness > 1) damage *= 1.333;

		// burn
		if (physical && att.state.status === 'brn' && att.ability !== 'guts' && move.id !== 'facade') damage *= 0.5;

		// screens
		const screens = def.side.conditions;
		if (!['brickbreak', 'psychicfangs', 'ragingbull'].includes(move.id) && att.ability !== 'infiltrator') {
			if (screens.has('auroraveil') || (physical && screens.has('reflect')) || (!physical && screens.has('lightscreen'))) {
				damage *= 0.5;
			}
		}

		// attacker abilities
		const contact = !!move.flags['contact'];
		switch (att.ability) {
		case 'toughclaws': if (contact) damage *= 1.3; break;
		case 'sheerforce': if (move.secondaries) damage *= 1.3; break;
		case 'ironfist': if (move.flags['punch']) damage *= 1.2; break;
		case 'strongjaw': if (move.flags['bite']) damage *= 1.5; break;
		case 'megalauncher': if (move.flags['pulse']) damage *= 1.5; break;
		case 'sharpness': if (move.flags['slicing']) damage *= 1.5; break;
		case 'punkrock': if (move.flags['sound']) damage *= 1.3; break;
		case 'reckless': if (move.recoil || move.hasCrashDamage) damage *= 1.2; break;
		case 'aerilate': case 'pixilate': case 'refrigerate': case 'galvanize':
			if (move.type === 'Normal') damage *= 1.2;
			break;
		case 'tintedlens': if (effectiveness < 1) damage *= 2; break;
		case 'waterbubble': if (type === 'Water') damage *= 2; break;
		case 'transistor': if (type === 'Electric') damage *= 1.3; break;
		case 'dragonsmaw': if (type === 'Dragon') damage *= 1.5; break;
		case 'rockypayload': if (type === 'Rock') damage *= 1.5; break;
		case 'steelworker': case 'steelyspirit': if (type === 'Steel') damage *= 1.5; break;
		case 'neuroforce': if (effectiveness > 1) damage *= 1.25; break;
		case 'sandforce':
			if (this.weather === 'sandstorm' && ['Rock', 'Ground', 'Steel'].includes(type)) damage *= 1.3;
			break;
		case 'blaze': case 'torrent': case 'overgrow': case 'swarm': {
			const typeFor: { [k: string]: string } = { blaze: 'Fire', torrent: 'Water', overgrow: 'Grass', swarm: 'Bug' };
			if (type === typeFor[att.ability] && att.state.hp <= 1 / 3) damage *= 1.5;
			break;
		}
		case 'supremeoverlord': {
			const fainted = [...att.side.mons.values()].filter(m => m.fainted).length;
			damage *= 1 + 0.1 * Math.min(5, fainted);
			break;
		}
		}

		// defender abilities
		const moldBreaker = ['moldbreaker', 'teravolt', 'turboblaze'].includes(att.ability) || move.ignoreAbility;
		if (!moldBreaker) {
			switch (def.ability) {
			case 'multiscale': case 'shadowshield': if (def.state.hp >= 1) damage *= 0.5; break;
			case 'filter': case 'solidrock': case 'prismarmor': if (effectiveness > 1) damage *= 0.75; break;
			case 'thickfat': if (type === 'Fire' || type === 'Ice') damage *= 0.5; break;
			case 'heatproof': case 'waterbubble': if (type === 'Fire') damage *= 0.5; break;
			case 'purifyingsalt': if (type === 'Ghost') damage *= 0.5; break;
			case 'icescales': if (!physical) damage *= 0.5; break;
			case 'fluffy':
				if (contact) damage *= 0.5;
				if (type === 'Fire') damage *= 2;
				break;
			case 'punkrock': if (move.flags['sound']) damage *= 0.5; break;
			case 'dryskin': if (type === 'Fire') damage *= 1.25; break;
			case 'terashell': if (def.state.hp >= 1 && effectiveness > 0) damage *= 0.5 / Math.max(0.5, effectiveness); break;
			}
		}

		// items
		if (att.item === 'lifeorb') damage *= 1.3;
		if (att.item === 'expertbelt' && effectiveness > 1) damage *= 1.2;
		if (TYPE_BOOST_ITEMS[att.item] === type) damage *= 1.2;
		if (att.item === 'muscleband' && physical) damage *= 1.1;
		if (att.item === 'wiseglasses' && !physical) damage *= 1.1;
		if (att.item === 'punchingglove' && move.flags['punch']) damage *= 1.1;
		if (['hearthflamemask', 'wellspringmask', 'cornerstonemask'].includes(att.item)) damage *= 1.2;

		damage *= this.hits(att, move);
		if (move.id === 'dragondarts') damage *= 2;

		return damage / def.maxhp;
	}

	protected accuracy(att: Combatant, def: Combatant, move: Move) {
		if (move.accuracy === true) return 1;
		let acc = move.accuracy / 100;
		if (att.ability === 'compoundeyes') acc *= 1.3;
		if (att.ability === 'hustle' && move.category === 'Physical') acc *= 0.8;
		if (att.ability === 'noguard' || def.ability === 'noguard') return 1;
		if (move.id === 'blizzard' && this.weather.startsWith('snow')) return 1;
		if (['thunder', 'hurricane'].includes(move.id)) {
			if (this.weather === 'raindance') return 1;
			if (this.weather === 'sunnyday') acc = 0.5;
		}
		acc *= boostMultiplier(att.state.boosts.accuracy) / boostMultiplier(def.state.boosts.evasion);
		return Math.min(1, acc);
	}

	/** Damage cap from Focus Sash / Sturdy / Disguise (returns the most damage that can actually be dealt) */
	protected survivalCap(att: Combatant, def: Combatant, move: Move, damage: number) {
		const multiHit = !!move.multihit;
		if (def.state.hp >= 1 && !multiHit) {
			const moldBreaker = ['moldbreaker', 'teravolt', 'turboblaze'].includes(att.ability);
			if ((def.item === 'focussash') || (def.ability === 'sturdy' && !moldBreaker)) {
				damage = Math.min(damage, 1 - 1 / def.maxhp);
			}
		}
		if (def.ability === 'disguise' && toID(def.species.name) === 'mimikyu' && !def.state.volatiles.has('disguisebusted')) {
			return multiHit ? damage * 0.6 : 1 / 8;
		}
		return damage;
	}

	/** The foe's most damaging option against `def`, assuming it uses its best attack */
	protected bestAttack(att: Combatant, def: Combatant): { damage: number, move: Move | null, priority: number } {
		let best = { damage: 0, move: null as Move | null, priority: 0 };
		let moves = att.moves;
		// a choice-locked foe can only use the move it's locked into
		if (att.item.startsWith('choice') && att.state.lastMove && att.state.actionsSinceSwitch > 0) {
			const locked = moves.filter(m => m.id === att.state.lastMove);
			if (locked.length) moves = locked;
		}
		for (const move of moves) {
			if (move.category === 'Status') continue;
			if (move.id === 'fakeout' || move.id === 'firstimpression') {
				if (att.state.actionsSinceSwitch > 0) continue;
			}
			let damage = this.estimateDamage(att, def, move);
			damage = this.survivalCap(att, def, move, damage) * this.accuracy(att, def, move);
			if (move.flags['charge'] && att.item !== 'powerherb' && !(move.id.startsWith('solar') && this.weather === 'sunnyday')) {
				damage *= 0.5;
			}
			if (damage > best.damage) best = { damage, move, priority: this.priority(att, def, move) };
		}
		return best;
	}

	/** Damage including hazards taken when `c` switches in, as a fraction of max HP */
	protected hazardDamage(c: Combatant) {
		if (c.item === 'heavydutyboots' || c.ability === 'magicguard') return 0;
		const conditions = c.side.conditions;
		let damage = 0;
		if (conditions.has('stealthrock')) damage += 2 ** this.dex.getEffectiveness('Rock', c.types) / 8;
		if (this.isGrounded(c)) {
			const spikes = conditions.get('spikes') || 0;
			damage += [0, 1 / 8, 1 / 6, 1 / 4][Math.min(3, spikes)];
		}
		return damage;
	}

	/**
	 * Rough 1v1 matchup score in [-1, 1]: positive means `ours` beats `foe` if they just trade their
	 * best attacks.
	 */
	protected matchup(ours: Combatant, foe: Combatant) {
		if (ours.state.hp <= 0) return -1;
		const ourBest = this.bestAttack(ours, foe);
		const foeBest = this.bestAttack(foe, ours);
		const ourTurns = ourBest.damage > 0 ? Math.ceil(foe.state.hp / ourBest.damage - 1e-9) : 99;
		const foeTurns = foeBest.damage > 0 ? Math.ceil(ours.state.hp / foeBest.damage - 1e-9) : 99;
		const order = this.speedCompare(ours, ourBest.priority, foe, foeBest.priority);
		let score = foeTurns - ourTurns + (order > 0 ? 0.5 : order < 0 ? -0.5 : 0);
		if (ourTurns >= 99 && foeTurns >= 99) score = 0;
		return Math.max(-1, Math.min(1, score / 3));
	}

	// ---------------------------------------------------------------------------------------------
	// Option scoring
	// ---------------------------------------------------------------------------------------------

	protected foeBenchCount() {
		const foe = this.sides[this.foeSide];
		let count = 0;
		for (const set of this.foeSets.values()) {
			const name = set.name || set.species;
			if (foe.active.includes(name)) continue;
			if (foe.mons.get(name)?.fainted) continue;
			count++;
		}
		return count;
	}

	protected hasBoostingIntent(c: Combatant) {
		return c.moves.some(m => m.category === 'Status' && m.target === 'self' && m.boosts);
	}

	protected statusValue(
		me: Combatant, foe: Combatant, move: Move, foeBest: { damage: number, move: Move | null }
	): number {
		const id = move.id;
		const foeHasSub = foe.state.volatiles.has('substitute');
		const targetsFoe = !NON_FOE_TARGETS.includes(move.target);
		if (targetsFoe) {
			if (foeHasSub && !move.flags['bypasssub'] && me.ability !== 'infiltrator') return -0.3;
			if (this.abilityImmune(me, foe, move, move.type)) return -0.3;
			if (foe.ability === 'magicbounce' && move.flags['reflectable']) return -0.4;
			if (me.ability === 'prankster' && foe.types.includes('Dark')) return -0.3;
		}
		const safety = Math.max(0, 1 - foeBest.damage / Math.max(0.01, me.state.hp));
		const myBoosts = me.state.boosts;

		// status conditions
		const status = move.status || (id === 'yawn' ? 'slp' : '');
		if (status) {
			if (foe.state.status || foe.state.volatiles.has('yawn')) return -0.3;
			if (foe.ability === 'purifyingsalt' || foe.ability === 'comatose') return -0.3;
			if (this.terrain === 'mistyterrain' && this.isGrounded(foe)) return -0.3;
			let value = 0;
			const acc = this.accuracy(me, foe, move);
			const foeIsPhysical = foeBest.move?.category === 'Physical';
			switch (status) {
			case 'slp':
				if (['insomnia', 'vitalspirit', 'sweetveil'].includes(foe.ability)) return -0.3;
				if (this.terrain === 'electricterrain' && this.isGrounded(foe)) return -0.3;
				if (this.sleepClause && [...this.sides[this.foeSide].mons.values()].some(m => m.status === 'slp' && m.sleptByUs)) {
					return -0.3;
				}
				value = id === 'yawn' ? (this.foeBenchCount() ? 0.2 : 0.3) : 0.6;
				break;
			case 'par':
				if (foe.types.includes('Electric')) return -0.3;
				if (id === 'thunderwave' && !this.dex.getImmunity('Electric', foe.types)) return -0.3;
				if (foe.ability === 'limber') return -0.3;
				value = 0.2 + (this.effectiveSpeed(foe) > this.effectiveSpeed(me) && !this.trickRoom ? 0.2 : 0);
				break;
			case 'brn':
				if (foe.types.includes('Fire') || ['waterveil', 'waterbubble', 'thermalexchange'].includes(foe.ability)) return -0.3;
				if (['guts', 'flareboost'].includes(foe.ability)) return -0.3;
				value = 0.15 + (foeIsPhysical ? 0.35 : 0);
				break;
			case 'psn': case 'tox':
				if ((foe.types.includes('Poison') || foe.types.includes('Steel')) && me.ability !== 'corrosion') return -0.3;
				if (['immunity', 'pastelveil', 'poisonheal', 'toxicboost', 'guts', 'magicguard'].includes(foe.ability)) return -0.3;
				value = status === 'tox' ? 0.3 : 0.2;
				if (foe.moves.some(m => RECOVERY_MOVES.includes(m.id))) value += 0.1;
				break;
			default:
				value = 0.15;
			}
			if (['lumberry', 'chestoberry'].includes(foe.item)) value *= 0.3;
			if (foe.ability === 'synchronize' && ['brn', 'par', 'psn', 'tox'].includes(status) && !me.state.status) value *= 0.5;
			return value * acc;
		}

		// stat boosts for ourselves
		const selfBoosts = (move.target === 'self' || move.target === 'adjacentAllyOrSelf') ? move.boosts : move.self?.boosts;
		if (id === 'bellydrum') {
			if (me.state.hp <= 0.5 || (myBoosts.atk || 0) >= 6) return -0.5;
			return me.state.hp > 0.75 && safety > 0.6 ? 0.7 : 0.1;
		}
		if (selfBoosts && move.category === 'Status' && (move.target === 'self' || move.target === 'adjacentAllyOrSelf')) {
			const hasPhysical = me.moves.some(m => m.category === 'Physical');
			const hasSpecial = me.moves.some(m => m.category === 'Special');
			const foeFaster = this.speedCompare(foe, 0, me, 0) > 0;
			let gain = 0;
			for (const [stat, amount] of Object.entries(selfBoosts) as [BoostName, number][]) {
				const current = myBoosts[stat] || 0;
				const effective = Math.max(0, Math.min(amount, 6 - current));
				const diminishing = current >= 2 ? 0.5 : 1;
				let weight = 0;
				if (stat === 'atk') weight = hasPhysical ? 1 : 0;
				if (stat === 'spa') weight = hasSpecial ? 1 : 0;
				if (stat === 'spe') weight = foeFaster ? 0.8 : 0.2;
				if (stat === 'def') weight = foeBest.move?.category === 'Physical' ? 0.6 : 0.2;
				if (stat === 'spd') weight = foeBest.move?.category === 'Special' ? 0.6 : 0.2;
				if (stat === 'evasion') weight = 0.3;
				gain += effective * weight * diminishing;
				if (amount < 0) gain += amount * 0.1;
			}
			if (gain <= 0) return -0.2;
			let value = 0.16 * gain * safety;
			if (foe.ability === 'unaware' || foe.moves.some(m => BOOST_REMOVERS.includes(m.id))) {
				value *= 0.5;
			}
			if (id === 'shellsmash' && me.item === 'whiteherb') value *= 1.2;
			return value;
		}

		// healing
		if (RECOVERY_MOVES.includes(id) || id === 'strengthsap' || id === 'rest' || id === 'wish') {
			const missing = 1 - me.state.hp;
			if (missing < 0.2) return -0.2;
			if (id === 'rest') {
				if (me.state.status === 'slp') return -0.5;
				const wakesUp = me.item === 'chestoberry' || me.moves.some(m => m.id === 'sleeptalk');
				return missing * (foeBest.damage < 0.5 ? 0.8 : 0.3) - (wakesUp ? 0 : 0.15);
			}
			let heal = Math.min(0.5, missing);
			if (id === 'strengthsap') heal = Math.min(missing, foe.stats.atk * boostMultiplier(foe.state.boosts.atk) / me.maxhp);
			if (['moonlight', 'morningsun', 'synthesis'].includes(id)) {
				if (this.weather === 'sunnyday') heal = Math.min(missing, 2 / 3);
				else if (this.weather) heal = Math.min(missing, 0.25);
			}
			if (id === 'wish' && me.side.conditions.has('wish')) return -0.3;
			const outheals = foeBest.damage < heal;
			return heal * (outheals ? 1.1 : 0.35);
		}

		// hazards
		if (HAZARDS.includes(id)) {
			const bench = this.foeBenchCount();
			if (!bench) return 0;
			const layers = foe.side.conditions.get(id) || 0;
			const max = id === 'spikes' ? 3 : id === 'toxicspikes' ? 2 : 1;
			if (layers >= max) return -0.3;
			const perMon = HAZARD_VALUE[id] || 0.05;
			return perMon * bench * (this.turn <= 3 ? 1.3 : 1) * (0.5 + 0.5 * safety);
		}
		if (['defog', 'courtchange', 'tidyup'].includes(id)) {
			let layers = 0;
			for (const hazard of HAZARDS) layers += me.side.conditions.get(hazard) || 0;
			const ourBench = [...me.side.mons.values()].filter(m => !m.fainted && m.name !== me.state.name).length;
			return layers ? 0.1 * layers * ourBench : -0.1;
		}

		// protection
		if (move.stallingMove) {
			if (me.state.lastMove === id && me.state.lastMoveTurn === this.turn - 1) return -0.4;
			if (me.state.lastMove && this.dex.moves.get(me.state.lastMove).stallingMove &&
				me.state.lastMoveTurn === this.turn - 1) return -0.4;
			let value = 0.05;
			if (['psn', 'tox', 'brn'].includes(foe.state.status) || foe.state.volatiles.has('leechseed')) value += 0.2;
			if (me.ability === 'speedboost') value += 0.2;
			if (me.side.conditions.has('wish')) value += 0.25;
			return value;
		}

		switch (id) {
		case 'substitute':
			if (me.state.volatiles.has('substitute') || me.state.hp <= 0.3) return -0.3;
			return foeBest.damage < 0.25 ? 0.35 : 0.05;
		case 'leechseed':
			if (foe.types.includes('Grass') || foe.state.volatiles.has('leechseed')) return -0.3;
			return 0.25 * this.accuracy(me, foe, move);
		case 'taunt':
			if (foe.state.volatiles.has('taunt')) return -0.3;
			return foe.moves.filter(m => m.category === 'Status').length >= 2 ? 0.25 : 0.03;
		case 'encore':
			if (!foe.state.lastMove || foe.state.volatiles.has('encore')) return -0.2;
			return this.dex.moves.get(foe.state.lastMove).category === 'Status' ? 0.35 : 0.05;
		case 'trick': case 'switcheroo':
			if (!me.item || foe.item.startsWith('choice')) return -0.1;
			return me.item.startsWith('choice') || ['flameorb', 'toxicorb', 'laggingtail', 'ironball'].includes(me.item) ? 0.35 : 0;
		case 'haze': {
			const foeBoosts = Object.values(foe.state.boosts).reduce((sum, b) => sum + (b || 0), 0);
			return foeBoosts >= 2 ? 0.15 * foeBoosts : -0.1;
		}
		case 'whirlwind': case 'roar': {
			if (!this.foeBenchCount()) return -0.3;
			const foeBoosts = Object.values(foe.state.boosts).reduce((sum, b) => sum + Math.max(0, b || 0), 0);
			let hazards = 0;
			for (const hazard of HAZARDS) hazards += foe.side.conditions.get(hazard) || 0;
			return 0.15 * foeBoosts + 0.07 * hazards + (foe.ability === 'goodasgold' ? -1 : 0);
		}
		case 'painsplit': {
			const ours = me.state.hp * me.maxhp, theirs = foe.state.hp * foe.maxhp;
			return Math.max(-0.1, ((ours + theirs) / 2 - ours) / me.maxhp);
		}
		case 'trickroom': {
			const slower = this.effectiveSpeed(me) < this.effectiveSpeed(foe);
			if (this.trickRoom) return slower ? -0.5 : 0.1;
			return slower ? 0.35 : -0.2;
		}
		case 'tailwind':
			if (me.side.conditions.has('tailwind')) return -0.3;
			return this.effectiveSpeed(foe) > this.effectiveSpeed(me) ? 0.3 : 0.05;
		case 'reflect': case 'lightscreen': case 'auroraveil': {
			if (me.side.conditions.has(id)) return -0.3;
			if (id === 'auroraveil' && !this.weather.startsWith('snow')) return -0.3;
			const relevant = id === 'auroraveil' || (id === 'reflect') === (foeBest.move?.category === 'Physical');
			return relevant ? 0.25 : 0.05;
		}
		case 'sunnyday': case 'raindance': case 'sandstorm': case 'snowscape':
			return this.weather === id ? -0.3 : 0.1;
		case 'destinybond': {
			const foeFirst = this.speedCompare(foe, 0, me, 0) > 0;
			if (me.state.lastMove === 'destinybond') return -0.3;
			return foeBest.damage >= me.state.hp && !foeFirst ? 0.6 : 0.02;
		}
		case 'memento': case 'healingwish': case 'lunardance':
			return me.state.hp < 0.3 ? 0.3 : -0.2;
		case 'shedtail':
			return me.state.hp > 0.5 && [...me.side.mons.values()].some(m => !m.fainted && m.name !== me.state.name) ? 0.3 : -0.3;
		case 'sleeptalk':
			return me.state.status === 'slp' ? 0.5 : -0.5;
		case 'curse':
			return -0.1;
		}
		return 0.03;
	}

	/** Value of a damaging (or status) move from `me` into `foe` */
	protected moveValue(me: Combatant, foe: Combatant, move: Move): number {
		const id = move.id;
		const foeBest = this.bestAttack(foe, me);
		const myPriority = this.priority(me, foe, move);
		const order = this.speedCompare(me, myPriority, foe, foeBest.priority);
		const movesFirst = order > 0;
		const foeKOsFirst = !movesFirst && foeBest.damage >= me.state.hp &&
			!(me.state.hp >= 1 && (me.item === 'focussash' || me.ability === 'sturdy'));

		// conditions under which the move will simply fail
		if ((id === 'fakeout' || id === 'firstimpression') && me.state.actionsSinceSwitch > 0) return -0.5;
		if (id === 'dreameater' && foe.state.status !== 'slp') return -0.5;
		if (id === 'suckerpunch' || id === 'thunderclap') {
			if (!foeBest.move) return -0.3;
		}
		if (move.category === 'Status') {
			let value = this.statusValue(me, foe, move, foeBest);
			if (foeKOsFirst && myPriority <= foeBest.priority) value = Math.min(value, 0.02);
			return value;
		}

		const raw = this.estimateDamage(me, foe, move, movesFirst);
		let damage = this.survivalCap(me, foe, move, raw);
		if (foe.state.volatiles.has('substitute') && !move.flags['bypasssub'] && me.ability !== 'infiltrator') {
			damage = Math.min(damage, 0.25) * 0.8;
		}
		const acc = this.accuracy(me, foe, move);
		const foeHP = foe.state.hp;
		const ko = koChance(damage, foeHP);
		let value = acc * (Math.min(damage, foeHP) + ko * KO_BONUS);

		// it doesn't matter how good our attack is if we're knocked out before using it
		if (foeKOsFirst) value *= 0.15;

		// secondary effects
		for (const secondary of move.secondaries || []) {
			const chance = (secondary.chance || 100) / 100 * (me.ability === 'serenegrace' ? 2 : 1);
			if (secondary.status && !foe.state.status) value += Math.min(1, chance) * 0.15 * acc;
			if (secondary.volatileStatus === 'flinch' && movesFirst) value += Math.min(1, chance) * 0.1 * acc;
			if (secondary.boosts) value += Math.min(1, chance) * 0.05 * acc;
			if (secondary.self?.boosts) value += Math.min(1, chance) * 0.05 * acc;
		}
		if (move.self?.boosts && ko < 1) {
			for (const amount of Object.values(move.self.boosts)) value += (amount || 0) * 0.03;
		}
		if (move.recoil && ko < 1) value -= damage * move.recoil[0] / move.recoil[1] * 0.4;
		if (move.drain && me.state.hp < 1) value += Math.min(1 - me.state.hp, damage * move.drain[0] / move.drain[1]) * 0.3;
		if (move.selfdestruct) value -= me.state.hp * 0.7;
		if (move.mindBlownRecoil || id === 'steelbeam' || id === 'chloroblast') value -= 0.25;
		if (move.self?.volatileStatus === 'mustrecharge' && ko < 1) value *= 0.6;
		if (move.flags['charge'] && me.item !== 'powerherb' && !(id.startsWith('solar') && this.weather === 'sunnyday')) {
			value *= 0.45;
		}
		if (id === 'focuspunch') value *= foe.state.volatiles.has('substitute') ? 0.8 : 0.3;
		if (id === 'knockoff' && foe.item && foe.item !== 'boosterenergy') value += 0.08;
		if (['rapidspin', 'mortalspin'].includes(id)) {
			let layers = 0;
			for (const hazard of HAZARDS) layers += me.side.conditions.get(hazard) || 0;
			value += 0.06 * layers;
		}
		if (move.selfSwitch && [...me.side.mons.values()].some(m => !m.fainted && m.name !== me.state.name)) {
			value += Math.max(0, -this.matchup(me, foe)) * 0.15;
		}
		if (id === 'suckerpunch' && foe.moves.some(m => m.category === 'Status')) value *= 0.75;
		if (move.flags['contact'] && (foe.item === 'rockyhelmet' || ['roughskin', 'ironbarbs'].includes(foe.ability))) {
			value -= 0.05;
		}
		return value;
	}

	protected moveOptions(request: AnyObject, me: Combatant, foe: Combatant): Option[] {
		const active = request.active[0];
		const options: Option[] = [];
		const usable = (active.moves as AnyObject[])
			.map((m, i) => ({ data: m, slot: i + 1 }))
			.filter(m => !m.data.disabled && (m.data.pp === undefined || m.data.pp > 0 || m.data.maxpp === undefined));
		if (!usable.length) return [{ choice: 'move 1', value: 0, kind: 'move', label: 'struggle' }];
		if (usable.length === 1 && ['recharge', 'struggle'].includes(toID(usable[0].data.id || usable[0].data.move))) {
			return [{ choice: `move ${usable[0].slot}`, value: 0, kind: 'move', label: usable[0].data.move }];
		}
		const canTera: string | undefined = active.canTerastallize;
		const benchAlive = (request.side.pokemon as AnyObject[]).filter(p => !p.active && !p.condition.endsWith(' fnt')).length;
		const foeBestNow = this.bestAttack(foe, me);
		for (const { data, slot } of usable) {
			const move = this.dex.moves.get(data.id || data.move);
			const value = this.moveValue(me, foe, move);
			options.push({ choice: `move ${slot}`, value, kind: 'move', label: move.name });
			if (canTera) {
				const tera = this.withTera(me, canTera);
				let teraValue = this.moveValue(tera, foe, move);
				// defensive gain (or loss) from the new typing
				const foeBestTera = this.bestAttack(foe, tera);
				teraValue += 0.5 * (foeBestNow.damage - foeBestTera.damage);
				// Terastallization is a one-time resource; save it unless it's clearly worth it
				const wantsTera = move.id === 'terablast';
				teraValue -= wantsTera ? 0.02 : benchAlive ? 0.15 : 0.04;
				options.push({
					choice: `move ${slot} terastallize`, value: teraValue, kind: 'move', label: `${move.name} + Tera ${canTera}`,
				});
			}
		}
		return options;
	}

	protected switchOptions(request: AnyObject, me: Combatant | null, foe: Combatant | null, forced: boolean): Option[] {
		const options: Option[] = [];
		const team = request.side.pokemon as AnyObject[];
		const currentMatchup = me && foe ? this.matchup(me, foe) : 0;
		const foeBestVsMe = me && foe ? this.bestAttack(foe, me) : null;
		for (let i = 0; i < team.length; i++) {
			const data = team[i];
			if (data.active || data.condition.endsWith(' fnt')) continue;
			const candidate = this.ourCombatant(request, i);
			if (!candidate) continue;
			let hpAfter = candidate.state.hp - this.hazardDamage(candidate);
			if (!forced && foe && foeBestVsMe?.move) {
				// it takes the hit aimed at the current active Pokémon
				hpAfter -= this.survivalCap(foe, candidate, foeBestVsMe.move, this.estimateDamage(foe, candidate, foeBestVsMe.move));
			}
			let value: number;
			if (!foe) {
				value = candidate.state.hp;
			} else if (hpAfter <= 0) {
				value = -1;
			} else {
				const after = this.atHP(candidate, hpAfter);
				value = 0.5 * this.matchup(after, foe) + 0.15 * hpAfter;
				if (!forced) {
					value -= 0.5 * currentMatchup + SWITCH_COST;
					// worth preserving a Pokémon that's about to be knocked out without doing anything
					if (me && foeBestVsMe && foeBestVsMe.damage >= me.state.hp && this.speedCompare(foe, foeBestVsMe.priority, me, 0) > 0) {
						value += 0.1 * me.state.hp;
					}
				}
			}
			options.push({ choice: `switch ${i + 1}`, value, kind: 'switch', label: data.ident });
		}
		return options;
	}

	protected pick(options: Option[]): Option {
		if (options.length === 1) return options[0];
		const { temperature, randomChance } = this.skill;
		// rookies sometimes just do something random
		if (randomChance && this.prng.random() < randomChance) return this.prng.sample(options);
		const best = Math.max(...options.map(o => o.value));
		const weights = options.map(o => Math.exp((o.value - best) / temperature));
		const total = weights.reduce((a, b) => a + b, 0);
		let roll = this.prng.random() * total;
		for (let i = 0; i < options.length; i++) {
			roll -= weights[i];
			if (roll <= 0) return options[i];
		}
		return options[options.length - 1];
	}

	/**
	 * Decide on a choice for a request. Returns null for wait requests.
	 */
	chooseForRequest(request: AnyObject): string | null {
		this.request = request;
		if (request.wait) return null;
		if (request.teamPreview) return 'default';
		const foeName = this.sides[this.foeSide].active[0];
		const foeState = foeName ? this.sides[this.foeSide].mons.get(foeName) : null;
		const foe = foeName && foeState && !foeState.fainted ? this.foeCombatant(foeName) : null;

		if (request.forceSwitch) {
			if (!request.forceSwitch[0]) return 'pass';
			// Revival Blessing: bring back the healthiest fainted ally
			if (request.side.pokemon[0].reviving) {
				const fainted = (request.side.pokemon as AnyObject[])
					.map((p, i) => ({ p, i })).filter(({ p }) => p.condition.endsWith(' fnt'));
				return fainted.length ? `switch ${fainted[0].i + 1}` : 'pass';
			}
			const options = this.switchOptions(request, null, foe, true);
			if (!options.length) return 'pass';
			// forced switches are always made sensibly (even rookies don't send in a doomed Pokémon on purpose)
			const choice = this.skill.bestForcedSwitch ?
				options.reduce((a, b) => (b.value > a.value ? b : a)) : this.pick(options);
			this.debug(`force switch`, options, choice);
			return choice.choice;
		}

		const turn = this.turnOptions(request, this.skill);
		if (!turn) return 'default';
		const choice = this.pick(turn.options);
		this.debug(`turn ${this.turn}: ${turn.label}`, turn.options, choice);
		return choice.choice;
	}

	/** The scored options for a move request, with the switches this skill level would consider */
	protected turnOptions(request: AnyObject, skill: Pick<AISkill, 'switching' | 'switchMargin'>) {
		if (!request.active) return null;
		const foeName = this.sides[this.foeSide].active[0];
		const foeState = foeName ? this.sides[this.foeSide].mons.get(foeName) : null;
		const foe = foeName && foeState && !foeState.fainted ? this.foeCombatant(foeName) : null;
		const activeIndex = (request.side.pokemon as AnyObject[]).findIndex(p => p.active);
		const me = this.ourCombatant(request, Math.max(0, activeIndex));
		if (!me || !foe) return null;
		this.sides[this.side].active[0] = me.state.name;

		const options = this.moveOptions(request, me, foe);
		const { switching, switchMargin } = skill;
		if (!request.active[0].trapped && switching !== 'never') {
			const switches = this.switchOptions(request, me, foe, false);
			// mid-level trainers only switch when it's clearly right
			const bestMove = Math.max(...options.map(o => o.value));
			for (const option of switches) {
				if (switching === 'all' || option.value > bestMove + switchMargin) options.push(option);
			}
		}
		return { options, label: `${me.species.name} vs ${foe.species.name}` };
	}

	/**
	 * Every option for a move request (switches included), scored by this AI's heuristics, best
	 * first. Null for any other kind of request. The lookahead uses this to pick candidate choices
	 * for both sides.
	 */
	rankChoices(request: AnyObject | null): RankedChoice[] | null {
		if (!request || request.wait || request.teamPreview || request.forceSwitch || !request.active) return null;
		const turn = this.turnOptions(request, { switching: 'all', switchMargin: 0 });
		if (!turn) return null;
		return turn.options.map(o => ({ choice: o.choice, value: o.value, label: o.label }))
			.sort((a, b) => b.value - a.value);
	}

	protected debug(header: string, options: Option[], choice: Option) {
		if (!this.debugLog) return;
		const sorted = [...options].sort((a, b) => b.value - a.value);
		this.debugLog(`[FactoryAI ${this.side} d${this.difficulty}] ${header}\n` + sorted.map(o =>
			`  ${o === choice ? '>' : ' '} ${o.value.toFixed(3)} ${o.label} (${o.choice})`
		).join('\n'));
	}
}

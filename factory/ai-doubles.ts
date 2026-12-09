/**
 * Battle Factory trainer AI for double battles.
 *
 * Builds on the singles AI's protocol tracking and damage estimates. Each turn it:
 *
 * 1. Works out the threats: how hard each opposing Pokémon can hit each of ours, and how likely it
 *    is to go for each one (a foe that can knock something out tends to try).
 * 2. Scores every option for each of its two Pokémon: each move against each target (with and
 *    without Terastallization), and switches. Damage is kept separate from everything else so that
 *    the two choices can be combined properly.
 * 3. Scores every *pair* of options, which is where doubles-specific play comes from: two attacks
 *    into the same foe add up to a knockout, overkill is wasted, a spread move that hits our partner
 *    costs us, Helping Hand boosts the partner's attack, only one Pokémon can Terastallize, and
 *    the two shouldn't both use Trick Room or switch to the same Pokémon.
 * 4. Samples a pair (less randomly at higher difficulty).
 */

import { toID } from '../sim/dex';
import {
	FactoryAI, KO_BONUS, SWITCH_COST, koChance, type AISkill, type Combatant, type RankedChoice,
} from './ai';

/** Damage an option does to one opposing Pokémon */
interface Hit {
	/** Opposing position (0 or 1) */
	pos: number;
	/** Fraction of the target's max HP, if it hits */
	damage: number;
	/** Chance it lands at all (accuracy, not being knocked out first, ...) */
	weight: number;
}

interface SlotOption {
	choice: string;
	label: string;
	kind: 'move' | 'switch' | 'pass';
	/** Value not covered by `hits` and `allyHit` */
	base: number;
	hits: Hit[];
	/** Damage to our own partner (Earthquake and friends) */
	allyHit: { damage: number, weight: number } | null;
	tera: boolean;
	/** Team index of the Pokémon switched in, or -1 */
	switchTo: number;
	protects: boolean;
	/** Multiplier on the partner's damage (Helping Hand) */
	boostsPartner: number;
	/** Draws attacks away from the partner (Follow Me, Rage Powder) */
	redirects: boolean;
	moveid: string;
	/** Target location of a move ('' if none); used to spot two Pokémon doing the same redundant thing */
	target: string;
	/** Value on its own, for debugging and switch thresholds */
	value: number;
}

interface Threat {
	/** Expected damage (already accounting for accuracy and Focus Sash and the like) */
	damage: number;
	priority: number;
	/** Hits both of our Pokémon */
	spread: boolean;
	move: Move | null;
}

/** Everything the per-slot scoring needs to know about this turn */
interface TurnContext {
	ours: (Combatant | null)[];
	foes: (Combatant | null)[];
	/** threats[foe][ours] */
	threats: (Threat | null)[][];
	/** odds[foe][ours]: chance that foe aims at that Pokémon of ours */
	odds: number[][];
}

const CHOOSABLE = ['normal', 'any', 'adjacentFoe'];
const SPREAD = ['allAdjacent', 'allAdjacentFoes'];
/** Moves whose second use in the same turn by our side does nothing */
const FIELD_TARGETS = ['all', 'allySide', 'foeSide', 'allyTeam'];

function makeOption(partial: Partial<SlotOption> & { choice: string, label: string }): SlotOption {
	return {
		kind: 'move', base: 0, hits: [], allyHit: null, tera: false, switchTo: -1, protects: false, boostsPartner: 1,
		redirects: false, moveid: '', target: '', value: 0, ...partial,
	};
}

export class DoublesFactoryAI extends FactoryAI {
	override readonly isDoubles = true;
	override readonly sleepClause = false;

	override chooseForRequest(request: AnyObject): string | null {
		this.request = request;
		if (request.wait) return null;
		if (request.teamPreview) return 'default';
		if (request.forceSwitch) return this.chooseForcedSwitches(request);
		if (!request.active) return 'default';
		return this.chooseTurn(request);
	}

	// ---------------------------------------------------------------------------------------------
	// The field
	// ---------------------------------------------------------------------------------------------

	private ourActives(request: AnyObject): (Combatant | null)[] {
		const result: (Combatant | null)[] = [];
		const slots = (request.active || request.forceSwitch || []).length;
		for (let i = 0; i < slots; i++) {
			const data = request.side.pokemon[i];
			if (!data?.active || data.condition.endsWith(' fnt')) {
				result.push(null);
				continue;
			}
			const combatant = this.ourCombatant(request, i);
			if (combatant) this.sides[this.side].active[i] = combatant.state.name;
			result.push(combatant);
		}
		return result;
	}

	private foeActives(): (Combatant | null)[] {
		const side = this.sides[this.foeSide];
		return [0, 1].map(i => {
			const name = side.active[i];
			const state = name ? side.mons.get(name) : null;
			return name && state && !state.fainted ? this.foeCombatant(name) : null;
		});
	}

	private threat(foe: Combatant, me: Combatant): Threat {
		const best = this.bestAttack(foe, me);
		return {
			damage: best.damage, priority: best.priority, move: best.move,
			spread: !!best.move && SPREAD.includes(best.move.target),
		};
	}

	private buildContext(request: AnyObject): TurnContext {
		const ours = this.ourActives(request);
		const foes = this.foeActives();
		const threats = foes.map(foe => ours.map(me => (foe && me ? this.threat(foe, me) : null)));
		const odds = foes.map((foe, j) => this.targetOdds(ours, threats[j]));
		return { ours, foes, threats, odds };
	}

	/**
	 * How likely a foe is to aim at each of our Pokémon. Trainers (and people) go for knockouts, so
	 * the odds lean heavily toward whichever of ours it hurts most relative to its remaining HP.
	 */
	private targetOdds(ours: (Combatant | null)[], threats: (Threat | null)[]) {
		const weights = ours.map((me, i) => {
			const threat = threats[i];
			if (!me || !threat) return 0;
			return Math.min(1, threat.damage / Math.max(0.05, me.state.hp)) ** 2 + 0.05;
		});
		const total = weights.reduce((a, b) => a + b, 0);
		return weights.map((w, i) => {
			if (!total) return 0;
			// a spread move hits everyone
			if (threats[i]?.spread) return 1;
			return w / total;
		});
	}

	/** Expected damage coming at our Pokémon in slot `i` this turn (fraction of max HP) */
	private incoming(ctx: TurnContext, i: number, me: Combatant | null = ctx.ours[i]) {
		let total = 0;
		ctx.foes.forEach((foe, j) => {
			if (!foe || !me) return;
			const damage = me === ctx.ours[i] ? (ctx.threats[j][i]?.damage ?? 0) : this.threat(foe, me).damage;
			total += ctx.odds[j][i] * Math.min(damage, me.state.hp);
		});
		return total;
	}

	/** How much damage a foe is expected to deal this turn, if left alone */
	private foeOutput(ctx: TurnContext, j: number) {
		let total = 0;
		ctx.ours.forEach((me, i) => {
			const threat = ctx.threats[j][i];
			if (me && threat) total += ctx.odds[j][i] * Math.min(threat.damage, me.state.hp);
		});
		return total;
	}

	/**
	 * Chance that our Pokémon in slot `i` is knocked out before it gets to use a move with priority
	 * `priority` (pass -99 for "this turn at all"). Considers both foes, alone and together.
	 */
	private koRisk(ctx: TurnContext, i: number, me: Combatant, priority: number) {
		const attackers: { odds: number, damage: number }[] = [];
		ctx.foes.forEach((foe, j) => {
			if (!foe) return;
			const threat = me === ctx.ours[i] ? ctx.threats[j][i] : this.threat(foe, me);
			if (!threat || threat.damage <= 0) return;
			if (this.speedCompare(foe, threat.priority, me, priority) <= 0) return;
			attackers.push({ odds: ctx.odds[j][i], damage: threat.damage });
		});
		let risk = 0;
		for (let mask = 1; mask < (1 << attackers.length); mask++) {
			let chance = 1, damage = 0;
			attackers.forEach((attacker, k) => {
				if (mask & (1 << k)) {
					chance *= attacker.odds;
					damage += attacker.damage;
				} else {
					chance *= 1 - attacker.odds;
				}
			});
			if (damage >= me.state.hp) risk += chance;
		}
		return Math.min(1, risk);
	}

	private averageMatchup(me: Combatant, ctx: TurnContext) {
		const foes = ctx.foes.filter(Boolean) as Combatant[];
		if (!foes.length) return 0;
		return foes.reduce((sum, foe) => sum + this.matchup(me, foe), 0) / foes.length;
	}

	/** Speed comparisons across the field: how many (ours, theirs) pairings each side wins */
	private speedPairs(ctx: TurnContext, ourMultiplier = 1) {
		let oursFaster = 0, foesFaster = 0;
		for (const me of ctx.ours) {
			for (const foe of ctx.foes) {
				if (!me || !foe) continue;
				const diff = this.effectiveSpeed(me) * ourMultiplier - this.effectiveSpeed(foe);
				if (diff > 0) oursFaster++;
				if (diff < 0) foesFaster++;
			}
		}
		return { oursFaster, foesFaster };
	}

	// ---------------------------------------------------------------------------------------------
	// Options for one Pokémon
	// ---------------------------------------------------------------------------------------------

	private slotOptions(
		request: AnyObject, ctx: TurnContext, i: number, skill: Pick<AISkill, 'switching' | 'switchMargin'> = this.skill
	): SlotOption[] {
		const me = ctx.ours[i];
		const active = request.active[i];
		const data = request.side.pokemon[i];
		if (!me || !active || data?.commanding) return [makeOption({ choice: 'pass', label: 'pass', kind: 'pass' })];

		const usable = (active.moves as AnyObject[])
			.map((m, k) => ({ data: m, slot: k + 1 }))
			.filter(m => !m.data.disabled && (m.data.pp === undefined || m.data.pp > 0 || m.data.maxpp === undefined));
		if (!usable.length) return [makeOption({ choice: 'move 1', label: 'Struggle' })];
		if (usable.length === 1 && ['recharge', 'struggle'].includes(toID(usable[0].data.id || usable[0].data.move))) {
			return [makeOption({ choice: `move ${usable[0].slot}`, label: usable[0].data.move })];
		}

		const options: SlotOption[] = [];
		const canTera: string | undefined = active.canTerastallize;
		const allyIndex = 1 - i;
		const foePositions = [0, 1].filter(j => ctx.foes[j]);
		for (const { data: moveData, slot } of usable) {
			const move = this.dex.moves.get(moveData.id || moveData.move);
			// moves we're locked into (Outrage, the second turn of Shadow Force...) come without a target type, and
			// keep their original target
			const targetType: string = moveData.target || 'self';
			// [location to send, opposing position aimed at]
			let targets: [number, number | null][];
			if (CHOOSABLE.includes(targetType)) {
				targets = foePositions.length ? foePositions.map(j => [j + 1, j]) : [[1, null]];
			} else if (targetType === 'adjacentAlly') {
				if (!ctx.ours[allyIndex]) continue;
				targets = [[-(allyIndex + 1), null]];
			} else if (targetType === 'adjacentAllyOrSelf') {
				targets = [[-(i + 1), null]];
			} else {
				targets = [[0, null]];
			}
			for (const [loc, foePos] of targets) {
				const choice = `move ${slot}${loc ? ` ${loc > 0 ? '+' : ''}${loc}` : ''}`;
				const label = `${move.name}${foePos !== null ? ` → ${ctx.foes[foePos]!.species.name}` : ''}`;
				options.push(this.moveOption(ctx, i, me, move, foePos, choice, label, String(loc)));
				if (canTera) {
					const tera = this.withTera(me, canTera);
					const option = this.moveOption(ctx, i, tera, move, foePos, `${choice} terastallize`,
						`${label} + Tera ${canTera}`, String(loc));
					option.tera = true;
					// defensive gain (or loss) from the new typing, and the cost of spending Tera now
					option.base += 0.5 * (this.incoming(ctx, i) - this.incoming(ctx, i, tera));
					const benchAlive = (request.side.pokemon as AnyObject[])
						.filter(p => !p.active && !p.condition.endsWith(' fnt')).length;
					option.base -= move.id === 'terablast' ? 0.02 : benchAlive ? 0.15 : 0.05;
					option.value = this.standalone(option, ctx, i);
					options.push(option);
				}
			}
		}
		if (!options.length) return [makeOption({ choice: 'default', label: 'default' })];

		const { switching, switchMargin } = skill;
		if (!active.trapped && switching !== 'never') {
			const switches = this.doublesSwitchOptions(request, ctx, i);
			const bestMove = Math.max(...options.map(o => o.value));
			const threshold = switching === 'all' ? -Infinity : switchMargin;
			options.push(...switches.filter(option => option.value > bestMove + threshold));
		}
		return options;
	}

	private moveOption(
		ctx: TurnContext, i: number, me: Combatant, move: Move, foePos: number | null,
		choice: string, label: string, target: string
	): SlotOption {
		const option = makeOption({ choice, label, moveid: move.id, target });
		const id = move.id;
		const priority = this.priority(me, null, move);
		const risk = this.koRisk(ctx, i, me, priority);
		const survive = 1 - risk;

		if ((id === 'fakeout' || id === 'firstimpression') && me.state.actionsSinceSwitch > 0) {
			option.base = -0.5;
			return option;
		}

		if (move.category !== 'Status') {
			this.scoreAttack(option, ctx, i, me, move, foePos, priority, survive);
		} else {
			option.base = this.scoreStatus(option, ctx, i, me, move, foePos, survive);
		}
		option.value = this.standalone(option, ctx, i);
		return option;
	}

	private scoreAttack(
		option: SlotOption, ctx: TurnContext, i: number, me: Combatant, move: Move, foePos: number | null,
		priority: number, survive: number
	) {
		const id = move.id;
		const alive = [0, 1].filter(j => ctx.foes[j]);
		let targets: number[];
		let share = 1;
		if (SPREAD.includes(move.target)) {
			targets = alive;
		} else if (move.target === 'randomNormal') {
			targets = alive;
			share = alive.length ? 1 / alive.length : 1;
		} else {
			targets = foePos !== null ? [foePos] : alive.slice(0, 1);
		}

		// Lightning Rod and Storm Drain pull single-target moves of their type in and absorb them
		if (targets.length === 1 && !SPREAD.includes(move.target) && !['stalwart', 'propellertail'].includes(me.ability)) {
			const other = ctx.foes[1 - targets[0]];
			const type = this.moveType(me, move);
			if (other && ((type === 'Electric' && other.ability === 'lightningrod') ||
				(type === 'Water' && other.ability === 'stormdrain'))) {
				option.base -= 0.15;
				return;
			}
		}

		let weightFactor = share * survive;
		if (move.flags['charge'] && me.item !== 'powerherb' && !(id.startsWith('solar') && this.weather === 'sunnyday')) {
			weightFactor *= 0.45;
		}
		if (id === 'focuspunch') weightFactor *= 0.3;

		let dealt = 0;
		for (const pos of targets) {
			const foe = ctx.foes[pos]!;
			const foeThreat = ctx.threats[pos][i];
			const movesFirst = this.speedCompare(me, priority, foe, foeThreat?.priority ?? 0) > 0;
			if ((id === 'suckerpunch' || id === 'thunderclap') && !foeThreat?.move) continue;
			let damage = this.survivalCap(me, foe, move, this.estimateDamage(me, foe, move, movesFirst));
			if (foe.state.volatiles.has('substitute') && !move.flags['bypasssub'] && me.ability !== 'infiltrator') {
				damage = Math.min(damage, 0.25) * 0.8;
			}
			if (damage <= 0) continue;
			const weight = this.accuracy(me, foe, move) * weightFactor;
			option.hits.push({ pos, damage, weight });
			dealt += Math.min(damage, foe.state.hp) * weight;

			// effects on the target
			for (const secondary of move.secondaries || []) {
				if (['shielddust'].includes(foe.ability) || foe.item === 'covertcloak') break;
				const chance = Math.min(1, (secondary.chance || 100) / 100 * (me.ability === 'serenegrace' ? 2 : 1));
				if (secondary.status && !foe.state.status) option.base += chance * 0.15 * weight;
				if (secondary.volatileStatus === 'flinch' && movesFirst) {
					// Fake Out is all about the flinch: it takes the foe out of the turn entirely
					const flinchValue = id === 'fakeout' ?
						(foe.ability === 'innerfocus' ? 0 : 0.05 + 0.6 * this.foeOutput(ctx, pos)) : 0.1;
					option.base += chance * flinchValue * weight;
				}
				if (secondary.boosts) {
					// Icy Wind and Electroweb are speed control in doubles
					const speedDrop = (secondary.boosts.spe || 0) < 0 && this.speedCompare(foe, 0, me, 0) > 0;
					option.base += chance * (speedDrop ? 0.1 : 0.05) * weight;
				}
				if (secondary.self?.boosts) option.base += chance * 0.05 * weight;
			}
			if (id === 'knockoff' && foe.item && foe.item !== 'boosterenergy') option.base += 0.08 * weight;
			if (move.flags['contact'] && (foe.item === 'rockyhelmet' || ['roughskin', 'ironbarbs'].includes(foe.ability))) {
				option.base -= 0.05;
			}
			// Sucker Punch fails if the foe doesn't attack
			if (id === 'suckerpunch' && foe.moves.some(m => m.category === 'Status')) {
				option.hits[option.hits.length - 1].weight *= 0.75;
			}
		}

		// Earthquake, Surf, Discharge... also hit our partner
		const ally = ctx.ours[1 - i];
		if (ally && move.target === 'allAdjacent') {
			const damage = this.survivalCap(me, ally, move, this.estimateDamage(me, ally, move, true));
			option.allyHit = { damage, weight: this.accuracy(me, ally, move) * survive };
		}

		// effects on ourselves
		if (move.self?.boosts && dealt < 1) {
			for (const amount of Object.values(move.self.boosts)) option.base += (amount || 0) * 0.03;
		}
		if (move.recoil) option.base -= dealt * move.recoil[0] / move.recoil[1] * 0.4;
		if (move.drain && me.state.hp < 1) {
			option.base += Math.min(1 - me.state.hp, dealt * move.drain[0] / move.drain[1]) * 0.3;
		}
		if (move.selfdestruct) option.base -= me.state.hp * 0.7;
		if (move.mindBlownRecoil || id === 'steelbeam' || id === 'chloroblast') option.base -= 0.25;
		if (move.self?.volatileStatus === 'mustrecharge') option.base -= 0.15;
		if (move.selfSwitch && [...me.side.mons.values()].some(m => !m.fainted && !me.side.active.includes(m.name))) {
			option.base += Math.max(0, -this.averageMatchup(me, ctx)) * 0.15;
		}
	}

	private scoreStatus(
		option: SlotOption, ctx: TurnContext, i: number, me: Combatant, move: Move, foePos: number | null, survive: number
	): number {
		const id = move.id;
		const allyIndex = 1 - i;
		const ally = ctx.ours[allyIndex];
		const incoming = this.incoming(ctx, i, me);
		const usedLastTurn = (moveid: string) => me.state.lastMove === moveid && me.state.lastMoveTurn === this.turn - 1;
		const anyFoeHas = (test: (threat: Threat) => boolean) => ctx.threats.some(row => row.some(t => t && test(t)));

		switch (id) {
		case 'helpinghand':
			if (!ally) return -0.5;
			option.boostsPartner = 1.5;
			return 0;
		case 'followme': case 'ragepowder': {
			if (!ally) return -0.5;
			option.redirects = true;
			// how much of the attacks aimed at our partner would come to us instead
			let protectedDamage = 0, extraOnUs = 0;
			ctx.foes.forEach((foe, j) => {
				if (!foe) return;
				if (id === 'ragepowder' && (foe.types.includes('Grass') || foe.ability === 'overcoat' ||
					foe.item === 'safetygoggles')) return;
				const atAlly = ctx.threats[j][allyIndex];
				const atUs = ctx.threats[j][i];
				if (!atAlly || atAlly.spread) return;
				protectedDamage += ctx.odds[j][allyIndex] * Math.min(atAlly.damage, ally.state.hp);
				extraOnUs += ctx.odds[j][allyIndex] * (atUs?.damage ?? 0);
			});
			return 0.6 * protectedDamage - 0.4 * Math.max(0, Math.min(incoming + extraOnUs, me.state.hp) - incoming);
		}
		case 'wideguard':
			if (usedLastTurn(id)) return -0.3;
			return anyFoeHas(t => t.spread && t.damage > 0.2) ? 0.2 : -0.1;
		case 'quickguard':
			if (usedLastTurn(id)) return -0.3;
			return anyFoeHas(t => t.priority > 0 && t.damage > 0.2) ? 0.2 : -0.1;
		case 'tailwind': {
			if (me.side.conditions.has('tailwind')) return -0.3;
			if (this.trickRoom) return -0.2;
			const now = this.speedPairs(ctx), after = this.speedPairs(ctx, 2);
			return 0.03 + 0.1 * (now.foesFaster - after.foesFaster);
		}
		case 'trickroom': {
			const { oursFaster, foesFaster } = this.speedPairs(ctx);
			// using it while it's up ends it
			return 0.1 * (this.trickRoom ? oursFaster - foesFaster : foesFaster - oursFaster);
		}
		case 'allyswitch':
			return 0.02;
		case 'haze': {
			let boosts = 0;
			for (const foe of ctx.foes) {
				if (foe) boosts += Object.values(foe.state.boosts).reduce((sum, b) => sum + (b || 0), 0);
			}
			return boosts >= 2 ? 0.15 * boosts : -0.1;
		}
		}

		if (move.stallingMove) {
			option.protects = true;
			if (me.state.lastMove && this.dex.moves.get(me.state.lastMove).stallingMove &&
				me.state.lastMoveTurn === this.turn - 1) return -0.4;
			const riskThisTurn = this.koRisk(ctx, i, me, -99);
			let value = 0.03 + 0.25 * incoming + 0.15 * riskThisTurn;
			// a foe that can still Fake Out will probably do it
			const fakeOutComing = ctx.foes.some(foe => (
				foe?.moves.some(m => m.id === 'fakeout') && foe.state.actionsSinceSwitch === 0
			));
			if (fakeOutComing) value += 0.1;
			if (ctx.foes.some(foe => foe && (['psn', 'tox', 'brn'].includes(foe.state.status) ||
				foe.state.volatiles.has('leechseed')))) value += 0.1;
			if (me.ability === 'speedboost') value += 0.2;
			if (me.side.conditions.has('wish')) value += 0.25;
			return value;
		}

		// everything else: reuse the singles heuristics against the most relevant foe
		// (the foe we're aiming at, or else the one that threatens us most)
		let foe = foePos !== null ? ctx.foes[foePos] : null;
		let strongest: Threat | null = null;
		for (let j = 0; j < ctx.foes.length; j++) {
			const threat = ctx.threats[j][i];
			if (!ctx.foes[j] || !threat) continue;
			if (!strongest || threat.damage > strongest.damage) {
				strongest = threat;
				if (foePos === null) foe = ctx.foes[j];
			}
		}
		foe ||= ctx.foes.find(Boolean) || null;
		if (!foe) return 0;
		let value = this.statusValue(me, foe, move, { damage: incoming, move: strongest?.move ?? null });
		if (value > 0) value *= survive;
		return value;
	}

	private doublesSwitchOptions(request: AnyObject, ctx: TurnContext, i: number): SlotOption[] {
		const me = ctx.ours[i];
		if (!me) return [];
		const options: SlotOption[] = [];
		const team = request.side.pokemon as AnyObject[];
		const current = this.averageMatchup(me, ctx);
		const riskThisTurn = this.koRisk(ctx, i, me, -99);
		for (let k = 0; k < team.length; k++) {
			const data = team[k];
			if (data.active || data.condition.endsWith(' fnt')) continue;
			const candidate = this.ourCombatant(request, k);
			if (!candidate) continue;
			// it takes the hits aimed at the Pokémon it replaces
			let hpAfter = candidate.state.hp - this.hazardDamage(candidate);
			ctx.foes.forEach((foe, j) => {
				const threat = ctx.threats[j][i];
				if (!foe || !threat?.move) return;
				const damage = this.survivalCap(foe, candidate, threat.move, this.estimateDamage(foe, candidate, threat.move));
				hpAfter -= ctx.odds[j][i] * damage;
			});
			let base: number;
			if (hpAfter <= 0) {
				base = -1;
			} else {
				base = 0.5 * this.averageMatchup(this.atHP(candidate, hpAfter), ctx) + 0.15 * hpAfter -
					0.5 * current - SWITCH_COST;
				if (riskThisTurn > 0.5) base += 0.1 * me.state.hp;
			}
			options.push(makeOption({
				choice: `switch ${k + 1}`, label: `switch to ${candidate.species.name}`, kind: 'switch',
				base, value: base, switchTo: k,
			}));
		}
		return options;
	}

	// ---------------------------------------------------------------------------------------------
	// Combining the two Pokémon's options
	// ---------------------------------------------------------------------------------------------

	/** Value of all the hits landing on one foe this turn */
	private damageValue(ctx: TurnContext, pos: number, hits: Hit[]) {
		const foe = ctx.foes[pos];
		if (!foe || !hits.length) return 0;
		const hp = foe.state.hp;
		const expected = hits.reduce((sum, hit) => sum + hit.damage * hit.weight, 0);
		// knockout chance over every combination of hits landing (one attack can back up another that misses)
		let ko = 0;
		for (let mask = 1; mask < (1 << hits.length); mask++) {
			let chance = 1, damage = 0;
			hits.forEach((hit, k) => {
				if (mask & (1 << k)) {
					chance *= hit.weight;
					damage += hit.damage;
				} else {
					chance *= 1 - hit.weight;
				}
			});
			ko += chance * koChance(damage, hp);
		}
		// knocking out the foe that was about to do the most damage matters most
		return Math.min(expected, hp) + ko * KO_BONUS * (0.7 + 0.6 * this.foeOutput(ctx, pos));
	}

	private allyPenalty(ctx: TurnContext, allyIndex: number, hit: SlotOption['allyHit'], allyOption: SlotOption | null) {
		const ally = ctx.ours[allyIndex];
		if (!hit || !ally || hit.damage <= 0) return 0;
		if (allyOption?.protects) return 0;
		// a partner switching out passes the hit to whatever comes in; call it half
		const scale = allyOption?.kind === 'switch' ? 0.5 : 1;
		const ko = koChance(hit.damage, ally.state.hp) * hit.weight;
		return scale * (Math.min(hit.damage, ally.state.hp) * hit.weight * 1.2 + ko * KO_BONUS * 1.5);
	}

	/** An option's value assuming its partner does nothing relevant */
	private standalone(option: SlotOption, ctx: TurnContext, i: number) {
		let value = option.base - this.allyPenalty(ctx, 1 - i, option.allyHit, null);
		for (const pos of [0, 1]) value += this.damageValue(ctx, pos, option.hits.filter(hit => hit.pos === pos));
		return value;
	}

	private pairValue(ctx: TurnContext, a: SlotOption, b: SlotOption): number | null {
		if (a.tera && b.tera) return null;
		if (a.switchTo >= 0 && a.switchTo === b.switchTo) return null;
		let value = a.base + b.base;
		const boost = (hits: Hit[], factor: number) => hits.map(hit => ({ ...hit, damage: hit.damage * factor }));
		const hits = [...boost(a.hits, b.boostsPartner), ...boost(b.hits, a.boostsPartner)];
		for (const pos of [0, 1]) value += this.damageValue(ctx, pos, hits.filter(hit => hit.pos === pos));
		value -= this.allyPenalty(ctx, 1, a.allyHit, b) + this.allyPenalty(ctx, 0, b.allyHit, a);
		// the same status move twice: the second one is wasted (Trick Room would even undo the first)
		if (a.moveid && a.moveid === b.moveid && !a.hits.length && !b.hits.length &&
			(a.target === b.target || FIELD_TARGETS.includes(this.dex.moves.get(a.moveid).target))) {
			value -= Math.max(0, Math.min(a.base, b.base)) + 0.1;
			if (a.moveid === 'trickroom') value -= Math.max(a.base, b.base);
		}
		if (a.protects && b.protects) value -= 0.05;
		// redirection lets the partner set up in peace
		for (const [x, y] of [[a, b], [b, a]]) {
			if (x.redirects && y.kind === 'move' && !y.hits.length && !y.protects && y.base > 0.1) value += 0.1;
		}
		return value;
	}

	/**
	 * Every option for a move request, as whole-side choices, scored and best first (see
	 * FactoryAI.rankChoices). Pairs come from the best few options for each slot.
	 */
	override rankChoices(request: AnyObject | null): RankedChoice[] | null {
		if (!request || request.wait || request.teamPreview || request.forceSwitch || !request.active) return null;
		const ctx = this.buildContext(request);
		if (!ctx.foes.some(Boolean)) return null;
		const all = { switching: 'all', switchMargin: 0 } as const;
		const perSlot: SlotOption[][] = [];
		for (let i = 0; i < request.active.length; i++) {
			perSlot.push(this.slotOptions(request, ctx, i, all).sort((x, y) => y.value - x.value).slice(0, 8));
		}
		if (perSlot.length === 1) return perSlot[0].map(o => ({ choice: o.choice, value: o.value, label: o.label }));
		const ranked: RankedChoice[] = [];
		for (const a of perSlot[0]) {
			for (const b of perSlot[1]) {
				const value = this.pairValue(ctx, a, b);
				if (value !== null) ranked.push({ choice: `${a.choice}, ${b.choice}`, value, label: `${a.label} | ${b.label}` });
			}
		}
		return ranked.sort((x, y) => y.value - x.value);
	}

	private chooseTurn(request: AnyObject): string {
		const ctx = this.buildContext(request);
		if (!ctx.foes.some(Boolean)) return 'default';
		const slots = request.active.length;
		const perSlot: SlotOption[][] = [];
		for (let i = 0; i < slots; i++) perSlot.push(this.slotOptions(request, ctx, i));
		if (slots === 1) {
			const choice = this.softmax(perSlot[0], o => o.value);
			return choice.choice;
		}

		const pairs: { a: SlotOption, b: SlotOption, value: number }[] = [];
		for (const a of perSlot[0]) {
			for (const b of perSlot[1]) {
				const value = this.pairValue(ctx, a, b);
				if (value !== null) pairs.push({ a, b, value });
			}
		}
		if (!pairs.length) return 'default';
		const chosen = this.softmax(pairs, p => p.value);
		if (this.debugLog) {
			const names = (side: (Combatant | null)[]) => side.map(c => c?.species.name || '-').join(' + ');
			const lines = [`[FactoryAI ${this.side} d${this.difficulty} doubles] turn ${this.turn}: ` +
				`${names(ctx.ours)} vs ${names(ctx.foes)}`];
			perSlot.forEach((options, i) => {
				lines.push(`  slot ${i + 1}:`);
				for (const option of [...options].sort((x, y) => y.value - x.value).slice(0, 8)) {
					lines.push(`    ${option.value.toFixed(3)} ${option.label} (${option.choice})`);
				}
			});
			const top = [...pairs].sort((x, y) => y.value - x.value).slice(0, 5);
			lines.push('  best pairs:');
			for (const pair of top) {
				lines.push(`  ${pair === chosen ? '>' : ' '} ${pair.value.toFixed(3)} ${pair.a.label} | ${pair.b.label}`);
			}
			if (!top.includes(chosen)) lines.push(`  > ${chosen.value.toFixed(3)} ${chosen.a.label} | ${chosen.b.label}`);
			this.debugLog(lines.join('\n'));
		}
		return `${chosen.a.choice}, ${chosen.b.choice}`;
	}

	private chooseForcedSwitches(request: AnyObject): string {
		const forced = request.forceSwitch as boolean[];
		const ctx = this.buildContext(request);
		const team = request.side.pokemon as AnyObject[];
		const taken = new Set<number>();
		const parts: string[] = [];
		forced.forEach((mustSwitch, i) => {
			if (!mustSwitch) {
				parts.push('pass');
				return;
			}
			// Revival Blessing: bring back the healthiest fainted Pokémon
			if (team[i]?.reviving) {
				const fainted = team.map((p, k) => ({ p, k })).filter(({ p, k }) => p.condition.endsWith(' fnt') && !taken.has(k));
				if (!fainted.length) return parts.push('pass');
				taken.add(fainted[0].k);
				return parts.push(`switch ${fainted[0].k + 1}`);
			}
			const options: { k: number, value: number }[] = [];
			team.forEach((data, k) => {
				if (data.active || data.condition.endsWith(' fnt') || taken.has(k)) return;
				const candidate = this.ourCombatant(request, k);
				if (!candidate) return;
				const hp = candidate.state.hp - this.hazardDamage(candidate);
				const value = ctx.foes.some(Boolean) ? 0.5 * this.averageMatchup(this.atHP(candidate, hp), ctx) + 0.15 * hp : hp;
				options.push({ k, value });
			});
			if (!options.length) return parts.push('pass');
			const choice = this.skill.bestForcedSwitch ? options.reduce((x, y) => (y.value > x.value ? y : x)) :
				this.softmax(options, o => o.value);
			taken.add(choice.k);
			parts.push(`switch ${choice.k + 1}`);
		});
		// "pass" for a slot with nothing left to send in is only allowed if nothing else is
		return parts.join(', ');
	}

	private softmax<T>(items: T[], value: (item: T) => number): T {
		if (items.length === 1) return items[0];
		const { temperature, randomChance } = this.skill;
		if (randomChance && this.prng.random() < randomChance) return this.prng.sample(items);
		const best = Math.max(...items.map(value));
		const weights = items.map(item => Math.exp((value(item) - best) / temperature));
		let roll = this.prng.random() * weights.reduce((a, b) => a + b, 0);
		for (let k = 0; k < items.length; k++) {
			roll -= weights[k];
			if (roll <= 0) return items[k];
		}
		return items[items.length - 1];
	}
}

/** The right AI for a format's game type */
export function createFactoryAI(
	gameType: string, side: 'p1' | 'p2', options: ConstructorParameters<typeof FactoryAI>[1] = {}
): FactoryAI {
	return gameType === 'doubles' ? new DoublesFactoryAI(side, options) : new FactoryAI(side, options);
}

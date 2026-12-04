/**
 * Battle Factory: a single-player, Battle Frontier-style challenge, in single or double battles.
 *
 * - Rent 3 of 6 random Pokémon (in doubles too, like the original: two lead and one waits in the back).
 * - Battle a series of AI trainers. Each round is 7 battles; after each win you may swap one of your
 *   Pokémon for one of the defeated trainer's.
 * - Each new round you rent a fresh team from a stronger pool (singles: PU -> NU -> RU -> UU -> OU ->
 *   Uber; doubles: Class E -> D -> C -> B -> A -> S), and the trainers get smarter. The Factory Head
 *   waits at battles 21 and 42.
 * - One loss ends the run. Your best streak is recorded, separately for singles and doubles.
 *
 * Use /factory to open the Battle Factory page.
 */

import { FS, Utils } from '../../../lib';
import { Dex, toID } from '../../../sim/dex';
import { PRNG } from '../../../sim/prng';
import { createFactoryBattle } from './battle';
import {
	BATTLES_PER_ROUND, FORMAT_ID, MODES, RENTAL_COUNT, type FactoryMode, type FactoryTrainer, describeTeamStyle,
	generateTrainer, HEAD_BATTLES, roundForBattle, sampleSets, tierForRound, tierLabel,
} from './sets';

const DATA_FILE = 'config/chat-plugins/battle-factory.json';
const PAGE_ID = 'battlefactory';
const dex = Dex.forFormat(FORMAT_ID);

type Phase = 'rent' | 'prep' | 'battle' | 'swap' | 'over';

interface FactoryRun {
	userid: ID;
	name: string;
	/** Missing in runs saved before doubles existed */
	mode?: FactoryMode;
	phase: Phase;
	/** Battles won in this run */
	wins: number;
	/** Rental choices on offer (rent phase) */
	rentals: PokemonSet[];
	/** Indices into `rentals` picked so far, in pick order */
	picks: number[];
	/** The current team; the first Pokémon (first two in doubles) lead */
	team: PokemonSet[];
	/** The next (or current) opponent */
	trainer: FactoryTrainer | null;
	/** The trainer just defeated; their team is available for a swap */
	defeated: FactoryTrainer | null;
	/** Which of our Pokémon is selected to be swapped out */
	swapOut: number | null;
	battleRoomid: RoomID | null;
	swaps: number;
	/** Shown on the page once, then cleared */
	notice: string;
	lostTo: string | null;
	startedAt: number;
}

interface FactoryRecord {
	name: string;
	best: number;
	runs: number;
	lastRun: number;
	/** Earned by beating the Factory Head at battle 21 (silver) and 42 (gold) */
	symbols?: ('silver' | 'gold')[];
}

interface FactoryData {
	runs: { [userid: string]: FactoryRun };
	/** Singles records */
	records: { [userid: string]: FactoryRecord };
	doublesRecords: { [userid: string]: FactoryRecord };
}

let data: FactoryData = { runs: {}, records: {}, doublesRecords: {} };
try {
	data = JSON.parse(FS(DATA_FILE).readIfExistsSync() || '{}');
	data.runs ||= {};
	data.records ||= {};
	data.doublesRecords ||= {};
} catch {
	data = { runs: {}, records: {}, doublesRecords: {} };
}

function modeOf(run: FactoryRun): FactoryMode {
	return run.mode || 'singles';
}

function recordsFor(mode: FactoryMode) {
	return mode === 'doubles' ? data.doublesRecords : data.records;
}

function parseMode(target: string): FactoryMode | null {
	const id = toID(target);
	if (!id || id === 'singles' || id === 'single') return 'singles';
	if (id === 'doubles' || id === 'double') return 'doubles';
	return null;
}

function save() {
	FS(DATA_FILE).writeUpdate(() => JSON.stringify(data));
}

const prng = new PRNG();

// ---------------------------------------------------------------------------------------------
// Run logic
// ---------------------------------------------------------------------------------------------

function currentRound(run: FactoryRun) {
	return roundForBattle(run.wins + 1);
}

function currentTier(run: FactoryRun) {
	return tierForRound(currentRound(run), modeOf(run));
}

function newRentals(run: FactoryRun) {
	run.rentals = sampleSets(currentTier(run), RENTAL_COUNT, [], prng);
	run.picks = [];
	run.team = [];
	run.phase = 'rent';
}

function startRun(user: User, mode: FactoryMode): FactoryRun {
	const run: FactoryRun = {
		userid: user.id, name: user.name, mode, phase: 'rent', wins: 0, rentals: [], picks: [], team: [],
		trainer: null, defeated: null, swapOut: null, battleRoomid: null, swaps: 0, notice: '', lostTo: null,
		startedAt: Date.now(),
	};
	newRentals(run);
	data.runs[user.id] = run;
	const record = getRecord(user, mode);
	record.runs++;
	record.lastRun = Date.now();
	save();
	return run;
}

function getRecord(user: User, mode: FactoryMode) {
	const records = recordsFor(mode);
	let record = records[user.id];
	if (!record) record = records[user.id] = { name: user.name, best: 0, runs: 0, lastRun: 0 };
	record.name = user.name;
	return record;
}

function prepareNextTrainer(run: FactoryRun) {
	run.trainer = generateTrainer(run.wins + 1, run.team.map(set => set.species), prng, modeOf(run));
	run.defeated = null;
	run.swapOut = null;
	run.phase = 'prep';
}

function getRun(user: User) {
	const run = data.runs[user.id];
	if (run?.phase === 'battle' && (!run.battleRoomid || !Rooms.get(run.battleRoomid)?.battle)) {
		// the battle room is gone (e.g. server restart): let the player retry the same trainer
		run.phase = 'prep';
		run.battleRoomid = null;
		run.notice = `Your last battle was interrupted, so you can battle ${run.trainer?.name || 'the trainer'} again.`;
		save();
	}
	return run;
}

function onBattleFinished(run: FactoryRun, won: boolean) {
	const trainer = run.trainer!;
	run.battleRoomid = null;
	if (!won) {
		run.phase = 'over';
		run.lostTo = trainer.name;
		run.notice = '';
		recordStreak(run);
		save();
		return;
	}
	run.wins++;
	recordStreak(run);
	if (trainer.isHead) {
		const record = recordsFor(modeOf(run))[run.userid];
		const symbol = run.wins >= HEAD_BATTLES[1] ? 'gold' : 'silver';
		if (record) {
			record.symbols ||= [];
			if (!record.symbols.includes(symbol)) record.symbols.push(symbol);
		}
	}
	if (run.wins % BATTLES_PER_ROUND === 0) {
		const round = currentRound(run);
		const headWin = trainer.isHead ?
			`<strong>You defeated the Factory Head</strong> and earned the ${run.wins >= HEAD_BATTLES[1] ? 'Gold' : 'Silver'} Symbol! ` : '';
		run.notice = `${headWin}<strong>Round ${round - 1} cleared!</strong> ` +
			`You return your rental Pokémon and choose new ones for round ${round} (${tierLabel(currentTier(run))}).`;
		run.trainer = null;
		run.defeated = null;
		newRentals(run);
	} else {
		run.notice = trainer.isHead ?
			`<strong>You defeated the Factory Head!</strong>` :
			`You defeated ${Utils.escapeHTML(trainer.name)}!`;
		run.defeated = trainer;
		run.swapOut = null;
		run.phase = 'swap';
	}
	save();
}

function recordStreak(run: FactoryRun) {
	const record = recordsFor(modeOf(run))[run.userid] ||= { name: run.name, best: 0, runs: 1, lastRun: Date.now() };
	if (run.wins > record.best) record.best = run.wins;
}

/** Refresh the factory page on every connection of `user` that has it open */
function refreshPage(user: User | null | undefined) {
	if (!user) return;
	for (const connection of user.connections) {
		if (connection.openPages?.has(PAGE_ID)) void Chat.parse(`/join view-${PAGE_ID}`, null, user, connection);
	}
}

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

function statLine(set: PokemonSet) {
	const names: { [k: string]: string } = { hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe' };
	const evs = Object.entries(set.evs || {}).filter(([, v]) => v).map(([k, v]) => `${v} ${names[k]}`).join(' / ');
	return `${Utils.escapeHTML(set.nature || 'Hardy')}${evs ? ` &middot; ${evs}` : ''}`;
}

interface SetCardOptions {
	selected?: boolean;
	buttons?: string;
	badge?: string;
	dim?: boolean;
}

function renderSet(set: PokemonSet, options: SetCardOptions = {}) {
	const species = dex.species.get(set.species);
	const item = dex.items.get(set.item);
	const border = options.selected ? '2px solid #4a90e2' : '1px solid #8888';
	const background = options.selected ? 'background:rgba(74,144,226,0.15);' : '';
	let buf = `<div style="display:inline-block;vertical-align:top;width:230px;min-height:250px;margin:4px;padding:8px;` +
		`border:${border};border-radius:8px;${background}${options.dim ? 'opacity:0.55;' : ''}">`;
	buf += `<div style="float:right;text-align:right">` +
		`<img src="https://play.pokemonshowdown.com/sprites/gen5${set.shiny ? '-shiny' : ''}/${species.spriteid}.png" ` +
		`width="64" height="64" alt="" style="image-rendering:pixelated" /></div>`;
	buf += `<strong style="font-size:11pt">${Utils.escapeHTML(species.name)}</strong>`;
	if (options.badge) buf += ` <small style="color:#4a90e2"><strong>${options.badge}</strong></small>`;
	buf += `<br />${species.types.map(type => `<psicon type="${type}" />`).join(' ')}`;
	buf += `<br /><small><psicon item="${Utils.escapeHTML(item.name)}" />${Utils.escapeHTML(item.name || 'No item')}</small>`;
	buf += `<br /><small>${Utils.escapeHTML(set.ability)} &middot; Tera <psicon type="${set.teraType || '???'}" /></small>`;
	buf += `<div style="clear:both"></div>`;
	buf += `<ul style="list-style:none;margin:6px 0;padding:0">`;
	for (const moveName of set.moves) {
		const move = dex.moves.get(moveName);
		buf += `<li style="margin:2px 0"><psicon type="${move.type}" /> ${Utils.escapeHTML(move.name)}` +
			`${move.category !== 'Status' ? ` <small style="opacity:0.7">${move.basePower || '—'}</small>` : ''}</li>`;
	}
	buf += `</ul><small style="opacity:0.8">${statLine(set)}</small>`;
	if (options.buttons) buf += `<div style="margin-top:6px">${options.buttons}</div>`;
	buf += `</div>`;
	return buf;
}

function button(command: string, label: string, opts: { disabled?: boolean, primary?: boolean } = {}) {
	const style = opts.primary ? ' style="font-weight:bold"' : '';
	return `<button class="button${opts.disabled ? ' disabled' : ''}" name="send" value="/factory ${command}"` +
		`${opts.disabled ? ' disabled' : ''}${style}>${label}</button>`;
}

function renderHeader(run: FactoryRun | undefined) {
	let buf = `<h2 style="margin-top:0">Battle Factory</h2>`;
	if (!run || run.phase === 'over') return buf;
	const battleNumber = run.wins + 1;
	const round = currentRound(run);
	const inRound = ((battleNumber - 1) % BATTLES_PER_ROUND) + 1;
	buf += `<p>${MODES[modeOf(run)].name} &middot; Round <strong>${round}</strong> (${tierLabel(currentTier(run))}) &middot; ` +
		`Battle <strong>${inRound}</strong> of ${BATTLES_PER_ROUND} &middot; ` +
		`Win streak: <strong>${run.wins}</strong></p>`;
	return buf;
}

function renderSymbols(record: FactoryRecord) {
	return (record.symbols || []).map(symbol => (
		`<span title="${symbol === 'gold' ? 'Gold' : 'Silver'} Symbol" style="color:${symbol === 'gold' ? '#d4a017' : '#999'}">&#9670;</span>`
	)).join(' ');
}

function renderLeaderboard(mode: FactoryMode) {
	const top = Object.values(recordsFor(mode)).filter(r => r.best > 0).sort((a, b) => b.best - a.best).slice(0, 10);
	if (!top.length) return '';
	let buf = `<h3>Best ${MODES[mode].name.toLowerCase()} streaks</h3><table style="border-spacing:8px 2px">`;
	top.forEach((record, i) => {
		buf += `<tr><td>${i + 1}.</td><td><strong>${Utils.escapeHTML(record.name)}</strong></td>` +
			`<td>${record.best}</td><td>${renderSymbols(record)}</td></tr>`;
	});
	return buf + `</table>`;
}

function renderStart(user: User, run: FactoryRun | undefined) {
	let buf = '';
	if (run?.phase === 'over') {
		buf += `<div class="infobox"><h3 style="margin-top:0">Your challenge is over</h3>`;
		buf += `<p>You were defeated by <strong>${Utils.escapeHTML(run.lostTo || 'a trainer')}</strong> ` +
			`with a streak of <strong>${run.wins}</strong> win${run.wins === 1 ? '' : 's'}.</p>`;
		if (run.team.length) buf += `<p>Final team: ${run.team.map(s => `<psicon pokemon="${s.species}" />`).join('')}</p>`;
		buf += `</div>`;
	}
	buf += `<p>Rent Pokémon and see how many trainers you can beat in a row. ` +
		`Every ${BATTLES_PER_ROUND} wins, you rent a fresh team from a stronger pool. ` +
		`After each win you may trade one of your Pokémon for one of your opponent's. ` +
		`The Factory Head waits at battles 21 and 42. One loss ends the challenge.</p>`;
	buf += `<p>` + (['singles', 'doubles'] as const).map(mode => {
		const { name, teamSize } = MODES[mode];
		return button(`start ${mode}`, `${name} challenge`, { primary: true }) +
			` <small>(${name.toLowerCase()} battles with ${teamSize} rental Pokémon)</small>`;
	}).join('<br />') + `</p>`;
	for (const mode of ['singles', 'doubles'] as const) {
		const record = recordsFor(mode)[user.id];
		if (!record?.best) continue;
		const runs = `${record.runs} challenge${record.runs === 1 ? '' : 's'}`;
		buf += `<p>Your best ${mode} streak: <strong>${record.best}</strong> (${runs}) ${renderSymbols(record)}</p>`;
	}
	const boards = (['singles', 'doubles'] as const).map(renderLeaderboard).filter(Boolean);
	if (boards.length) {
		buf += `<div>${boards.map(board => `<div style="display:inline-block;vertical-align:top;margin-right:24px">${board}</div>`).join('')}</div>`;
	}
	return buf;
}

function renderRent(run: FactoryRun) {
	const { teamSize, leads } = MODES[modeOf(run)];
	let buf = '';
	buf += `<p>Choose <strong>${teamSize}</strong> rental Pokémon. ` +
		`The first ${leads === 1 ? 'one' : 'two'} you pick will lead (you can reorder before battling).</p>`;
	buf += `<div>`;
	run.rentals.forEach((set, i) => {
		const pickIndex = run.picks.indexOf(i);
		const picked = pickIndex >= 0;
		const buttons = picked ?
			button(`rent ${i}`, 'Return') :
			button(`rent ${i}`, 'Rent', { disabled: run.picks.length >= teamSize });
		buf += renderSet(set, { selected: picked, buttons, badge: picked ? `#${pickIndex + 1}` : '' });
	});
	buf += `</div>`;
	buf += `<p>${button('confirm', `Confirm team (${run.picks.length}/${teamSize})`, { disabled: run.picks.length !== teamSize, primary: true })}</p>`;
	return buf;
}

function renderPrep(run: FactoryRun) {
	const trainer = run.trainer!;
	let buf = '';
	const headline = trainer.isHead ?
		`<strong style="color:#c0392b">The Factory Head, ${Utils.escapeHTML(trainer.name.replace(/^Factory Head /, ''))}, has appeared!</strong>` :
		`Next opponent: <strong>${Utils.escapeHTML(trainer.name)}</strong>`;
	buf += `<div class="infobox">${headline}<br />${describeTeamStyle(trainer.team)}</div>`;
	const { leads } = MODES[modeOf(run)];
	buf += `<h3>Your team</h3>`;
	if (leads > 1) buf += `<p><small>Your first two Pokémon lead. "Make lead" moves a Pokémon to the front.</small></p>`;
	buf += `<div>`;
	run.team.forEach((set, i) => {
		const buttons = i === 0 ? '' : button(`lead ${i}`, 'Make lead');
		buf += renderSet(set, { badge: i < leads ? 'Lead' : '', buttons });
	});
	buf += `</div>`;
	buf += `<p>${button('battle', trainer.isHead ? 'Challenge the Factory Head!' : 'Battle!', { primary: true })} ` +
		`${button('abandon', 'Give up', {})}</p>`;
	return buf;
}

function renderBattle(run: FactoryRun) {
	let buf = `<div class="infobox">You're battling <strong>${Utils.escapeHTML(run.trainer?.name || '')}</strong>.</div>`;
	if (run.battleRoomid) {
		buf += `<p><button class="button" name="joinRoom" value="${run.battleRoomid}"><strong>Go to battle</strong></button></p>`;
	}
	buf += `<h3>Your team</h3><div>${run.team.map(set => renderSet(set)).join('')}</div>`;
	return buf;
}

function renderSwap(run: FactoryRun) {
	const defeated = run.defeated!;
	let buf = `<p>You may trade one of your Pokémon for one of ${Utils.escapeHTML(defeated.name)}'s. ` +
		`First pick the Pokémon to let go, then the one to take.</p>`;
	buf += `<h3>Your team</h3><div>`;
	run.team.forEach((set, i) => {
		const selected = run.swapOut === i;
		buf += renderSet(set, {
			selected,
			badge: selected ? 'Trading away' : '',
			buttons: selected ? button(`release cancel`, 'Keep') : button(`release ${i}`, 'Trade away'),
		});
	});
	buf += `</div><h3>${Utils.escapeHTML(defeated.name)}'s team</h3><div>`;
	const teamSpecies = run.team
		.filter((_, i) => i !== run.swapOut)
		.map(set => toID(dex.species.get(set.species).baseSpecies));
	defeated.team.forEach((set, i) => {
		const duplicate = teamSpecies.includes(toID(dex.species.get(set.species).baseSpecies));
		buf += renderSet(set, {
			dim: run.swapOut === null || duplicate,
			buttons: button(`take ${i}`, 'Take', { disabled: run.swapOut === null || duplicate }),
		});
	});
	buf += `</div><p>${button('keep', 'Keep my team', { primary: true })}</p>`;
	return buf;
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

function requireRun(user: User, phase?: Phase | Phase[]) {
	const run = getRun(user);
	if (!run || run.phase === 'over') {
		throw new Chat.ErrorMessage(`You don't have a Battle Factory challenge in progress. Use /factory start.`);
	}
	if (phase && !(Array.isArray(phase) ? phase : [phase]).includes(run.phase)) {
		throw new Chat.ErrorMessage(`You can't do that right now.`);
	}
	return run;
}

/** Save, then show the updated page on the connection that sent the command and any other open copies */
function update(context: Chat.CommandContext, user: User) {
	save();
	context.parse(`/join view-${PAGE_ID}`);
	for (const connection of user.connections) {
		if (connection !== context.connection && connection.openPages?.has(PAGE_ID)) {
			void Chat.parse(`/join view-${PAGE_ID}`, null, user, connection);
		}
	}
}

export const commands: Chat.ChatCommands = {
	bf: 'factory',
	battlefactory: 'factory',
	factory: {
		''(target, room, user) {
			this.parse(`/join view-${PAGE_ID}`);
		},

		start(target, room, user) {
			if (!user.named) throw new Chat.ErrorMessage(`Choose a name before starting a Battle Factory challenge.`);
			const run = getRun(user);
			if (run && run.phase !== 'over') {
				throw new Chat.ErrorMessage(`You already have a challenge in progress. Use /factory abandon first, or /factory to continue.`);
			}
			const mode = parseMode(target);
			if (!mode) throw new Chat.ErrorMessage(`Usage: /factory start [singles|doubles]`);
			startRun(user, mode);
			update(this, user);
		},

		rent(target, room, user) {
			const run = requireRun(user, 'rent');
			const { teamSize } = MODES[modeOf(run)];
			const index = parseInt(target);
			if (isNaN(index) || !run.rentals[index]) throw new Chat.ErrorMessage(`Invalid rental.`);
			const existing = run.picks.indexOf(index);
			if (existing >= 0) {
				run.picks.splice(existing, 1);
			} else {
				if (run.picks.length >= teamSize) throw new Chat.ErrorMessage(`You've already picked ${teamSize} Pokémon.`);
				run.picks.push(index);
			}
			update(this, user);
		},

		confirm(target, room, user) {
			const run = requireRun(user, 'rent');
			const { teamSize } = MODES[modeOf(run)];
			if (run.picks.length !== teamSize) throw new Chat.ErrorMessage(`Pick ${teamSize} Pokémon first.`);
			run.team = run.picks.map(i => run.rentals[i]);
			run.rentals = [];
			run.picks = [];
			run.notice = '';
			prepareNextTrainer(run);
			update(this, user);
		},

		lead(target, room, user) {
			const run = requireRun(user, 'prep');
			const index = parseInt(target);
			if (isNaN(index) || !run.team[index]) throw new Chat.ErrorMessage(`Invalid team slot.`);
			const [set] = run.team.splice(index, 1);
			run.team.unshift(set);
			update(this, user);
		},

		battle(target, room, user) {
			const run = requireRun(user, 'prep');
			const trainer = run.trainer!;
			const battleNumber = run.wins + 1;
			run.notice = '';
			const battleRoom = createFactoryBattle(
				user, run.team, trainer, `Battle Factory #${battleNumber}: ${user.name} vs. ${trainer.name}`, modeOf(run)
			);
			run.battleRoomid = battleRoom.roomid;
			run.phase = 'battle';
			const intro = trainer.isHead ?
				`The Factory Head is here! Battle ${battleNumber} of your streak.` :
				`Battle ${battleNumber} of your ${modeOf(run)} streak (round ${roundForBattle(battleNumber)}, ${tierLabel(trainer.tier)}).`;
			battleRoom.add(`|html|<div class="broadcast-blue"><strong>Battle Factory</strong>: ${intro}</div>`).update();
			update(this, user);
		},

		release(target, room, user) {
			const run = requireRun(user, 'swap');
			if (toID(target) === 'cancel') {
				run.swapOut = null;
			} else {
				const index = parseInt(target);
				if (isNaN(index) || !run.team[index]) throw new Chat.ErrorMessage(`Invalid team slot.`);
				run.swapOut = index;
			}
			update(this, user);
		},

		take(target, room, user) {
			const run = requireRun(user, 'swap');
			if (run.swapOut === null) throw new Chat.ErrorMessage(`First choose which of your Pokémon to trade away.`);
			const index = parseInt(target);
			const incoming = run.defeated?.team[index];
			if (!incoming) throw new Chat.ErrorMessage(`Invalid Pokémon.`);
			const baseid = toID(dex.species.get(incoming.species).baseSpecies);
			if (run.team.some((set, i) => i !== run.swapOut && toID(dex.species.get(set.species).baseSpecies) === baseid)) {
				throw new Chat.ErrorMessage(`You already have that Pokémon.`);
			}
			const outgoing = run.team[run.swapOut];
			// the new Pokémon takes the old one's place in the lineup
			run.team[run.swapOut] = { ...incoming };
			run.swaps++;
			prepareNextTrainer(run);
			run.notice = `You traded ${Utils.escapeHTML(dex.species.get(outgoing.species).name)} for ${Utils.escapeHTML(dex.species.get(incoming.species).name)}.`;
			update(this, user);
		},

		keep(target, room, user) {
			const run = requireRun(user, 'swap');
			prepareNextTrainer(run);
			run.notice = '';
			update(this, user);
		},

		abandon(target, room, user) {
			const run = requireRun(user);
			if (run.phase === 'battle') {
				throw new Chat.ErrorMessage(`You're in a battle; use /forfeit in the battle room to give up.`);
			}
			if (toID(target) !== 'confirm') {
				return this.sendReplyBox(
					`Give up your Battle Factory challenge? Your streak of ${run.wins} will end here.<br />` +
					`<button class="button" name="send" value="/factory abandon confirm">Yes, give up</button>`
				);
			}
			run.phase = 'over';
			run.lostTo = 'giving up';
			recordStreak(run);
			update(this, user);
		},

		records: 'leaderboard',
		leaderboard(target, room, user) {
			const modes: FactoryMode[] = toID(target) ? [parseMode(target)!].filter(Boolean) : ['singles', 'doubles'];
			if (!modes.length) throw new Chat.ErrorMessage(`Usage: /factory leaderboard [singles|doubles]`);
			if (!this.runBroadcast()) return;
			const html = modes.map(renderLeaderboard).join('');
			if (!html) return this.sendReply(`Nobody has won a Battle Factory battle yet.`);
			this.sendReplyBox(html);
		},

		help() {
			this.parse('/help factory');
		},
	},
	factoryhelp: [
		`/factory - Open the Battle Factory, a single-player Battle Frontier-style challenge against AI trainers.`,
		`/factory start [singles|doubles] - Start a new challenge (singles if not specified).`,
		`/factory abandon - Give up your current challenge.`,
		`/factory leaderboard [singles|doubles] - Show the best win streaks. !factory leaderboard to broadcast.`,
		`Everything else (renting, ordering and swapping Pokémon) is done with the buttons on the Battle Factory page.`,
	],
};

export const pages: Chat.PageTable = {
	battlefactory(query, user) {
		this.title = 'Battle Factory';
		if (!user.named) {
			return `<div class="pad">${renderHeader(undefined)}<p>Choose a name (top right) to play the Battle Factory.</p></div>`;
		}
		const run = getRun(user);
		let buf = `<div class="pad">${renderHeader(run)}`;
		if (run?.notice && run.phase !== 'over') buf += `<div class="infobox">${run.notice}</div>`;
		switch (run?.phase) {
		case 'rent': buf += renderRent(run); break;
		case 'prep': buf += renderPrep(run); break;
		case 'battle': buf += renderBattle(run); break;
		case 'swap': buf += renderSwap(run); break;
		default: buf += renderStart(user, run);
		}
		return buf + `</div>`;
	},
};

export const handlers: Chat.Handlers = {
	onBattleEnd(battle, winner) {
		if (!Object.values(MODES).some(mode => mode.formatid === battle.format)) return;
		const run = Object.values(data.runs).find(r => r.phase === 'battle' && r.battleRoomid === battle.roomid);
		if (!run) return;
		const won = !!winner && winner !== toID(battle.p2.name);
		onBattleFinished(run, won);
		const nextUp = won ?
			(run.phase === 'rent' ? `Round cleared! Rent your new team.` : `Victory! You may now trade for one of their Pokémon.`) :
			`Your challenge ended with a streak of ${run.wins}.`;
		battle.room.add(
			`|html|<div class="broadcast-blue"><strong>Battle Factory</strong>: ${nextUp} ` +
			`<button class="button" name="joinRoom" value="view-${PAGE_ID}">Return to the Battle Factory</button></div>`
		).update();
		refreshPage(Users.get(run.userid));
	},
};

export const destroy = () => save();

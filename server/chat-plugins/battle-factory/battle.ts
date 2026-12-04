/**
 * A RoomBattle where player 2 is a Battle Factory trainer controlled by FactoryAI.
 *
 * The battle is an ordinary battle room as far as the client is concerned; the
 * only difference is that p2 has no user. Instead, p2's requests are answered
 * by the AI, which also watches the battle log.
 */

import { RoomBattle, type RoomBattleOptions, type RoomBattlePlayer } from '../../room-battle';
import { RoomGame } from '../../room-game';
import { Teams } from '../../../sim/teams';
import type { FactoryAI } from './ai';
import { createFactoryAI } from './ai-doubles';
import { MODES, type FactoryMode, type FactoryTrainer } from './sets';

interface FactoryBattleOptions extends RoomBattleOptions {
	trainerAvatar: string;
}

export class FactoryBattle extends RoomBattle {
	readonly ai: FactoryAI;
	readonly trainer: FactoryTrainer;
	private choiceTimer: NodeJS.Timeout | null = null;

	constructor(
		room: GameRoom, options: FactoryBattleOptions, user: User, trainer: FactoryTrainer, playerTeam: PokemonSet[]
	) {
		super(room, options);
		this.trainer = trainer;
		this.ai = createFactoryAI(this.gameType || 'singles', 'p2', { difficulty: trainer.difficulty, foeTeam: playerTeam });
		if (Config.factoryaidebug) this.ai.debugLog = message => Monitor.debug(message);

		// the trainer is always "here"
		this.p2.active = true;
		this.p2.knownActive = true;

		// `delayedStart` skipped the usual start bookkeeping because p2 has no user; do it now.
		// (Not via `Rooms.global.onCreateBattleRoom`, which would also announce a one-player battle in the lobby.)
		if (user.statusType === 'idle') user.setStatusType('online');
		Chat.runHandlers('onBattleStart', user, room);
		Chat.runHandlers('onBattleCreate', this, [user.id]);
		this.started = true;
		this.checkActive();
	}

	/** p2 is created from a plain name (no user), so give it the trainer's avatar */
	override addPlayer(user: User | string | null, playerOpts?: RoomBattleOptions['players'][number] | null) {
		if (typeof user !== 'string') return super.addPlayer(user, playerOpts);
		const player = RoomGame.prototype.addPlayer.call(this, user) as RoomBattlePlayer | null;
		if (!player) return null;
		this[player.slot] = player;
		const options = {
			name: player.name,
			avatar: (this.options as FactoryBattleOptions).trainerAvatar,
			team: playerOpts?.team || undefined,
		};
		void this.stream.write(`>player ${player.slot} ${JSON.stringify(options)}`);
		player.hasTeam = true;
		return player;
	}

	override receive(lines: string[]) {
		super.receive(lines);
		if (!this.ai || this.ended) return;
		if (lines[0] === 'update') {
			this.ai.receiveLog(lines.slice(1));
		} else if (lines[0] === 'sideupdate' && lines[1] === 'p2') {
			if (lines[2].startsWith('|request|')) {
				this.scheduleChoice();
			} else if (lines[2].startsWith('|error|[Invalid choice]')) {
				// shouldn't happen, but never leave the player waiting on a confused AI
				Monitor.debug(`Battle Factory AI made an invalid choice in ${this.roomid}: ${lines[2]}`);
				this.makeChoice('default');
			}
		}
	}

	private scheduleChoice() {
		if (this.choiceTimer) clearTimeout(this.choiceTimer);
		// a short pause so the trainer doesn't feel like it answers before the turn has even rendered
		const delay = 400 + Math.floor(Math.random() * 500);
		this.choiceTimer = setTimeout(() => {
			this.choiceTimer = null;
			const request = this.p2.request;
			if (this.ended || request.isWait !== false || !request.request) return;
			let choice: string | null = 'default';
			try {
				choice = this.ai.chooseForRequest(JSON.parse(request.request));
			} catch (err: any) {
				Monitor.crashlog(err, 'The Battle Factory AI', { roomid: this.roomid });
			}
			if (choice) this.makeChoice(choice);
		}, delay);
	}

	private makeChoice(choice: string) {
		const request = this.p2.request;
		if (this.ended) return;
		request.isWait = true;
		request.choice = choice;
		void this.stream.write(`>p2 ${choice}`);
	}

	override joinGame(user: User) {
		user.popup(`This is a Battle Factory battle; the other side is played by the factory's trainer.`);
		return false;
	}

	override leaveGame(user: User) {
		user.popup(`You can't leave a Battle Factory battle. Use /forfeit if you want to give up (it ends your streak).`);
		return false;
	}

	override destroy() {
		if (this.choiceTimer) clearTimeout(this.choiceTimer);
		super.destroy();
	}
}

/** Create a battle room for `user` against `trainer`, and send the user into it. */
export function createFactoryBattle(
	user: User, playerTeam: PokemonSet[], trainer: FactoryTrainer, title: string, mode: FactoryMode = 'singles'
) {
	const formatid = MODES[mode].formatid;
	const roomid = Rooms.global.prepBattleRoom(formatid);
	const options: FactoryBattleOptions = {
		format: formatid,
		players: [
			{ user, team: Teams.pack(playerTeam) },
			// p2 has no user: a plain name makes an unowned player slot
			{ user: trainer.name as any, team: Teams.pack(trainer.team) },
		],
		delayedStart: true,
		rated: 0,
		challengeType: 'challenge',
		trainerAvatar: trainer.avatar,
	};
	const room = Rooms.createGameRoom(roomid, title, { ...options, isPersonal: true });
	const battle = new FactoryBattle(room, options, user, trainer, playerTeam);
	room.game = battle;
	user.joinRoom(room);
	return room;
}

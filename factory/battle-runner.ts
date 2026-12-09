/**
 * Runs one Battle Factory battle in-process: the player is p1, and the factory's trainer (p2) is played
 * by FactoryAI. Works anywhere the simulator does (Node or a browser worker).
 *
 * The player's side of the battle comes out of `onPlayerOutput` exactly as a client's battle room would
 * receive it (log lines plus `|request|` messages), and choices go back in with `choose`.
 */

import { BattleStream, getPlayerStreams } from '../sim/battle-stream';
import type { PRNGSeed } from '../sim/prng';
import { Teams } from '../sim/teams';
import { MAX_AI_SKILL, type FactoryAI } from './ai';
import { createFactoryAI } from './ai-doubles';
import { lookahead } from './lookahead';
import { MODES, teamWithIVs, type FactoryMode, type FactoryTrainer } from './sets';

export interface FactoryBattleOptions {
	mode: FactoryMode;
	playerName: string;
	playerAvatar?: string;
	playerTeam: PokemonSet[];
	trainer: FactoryTrainer;
	seed?: PRNGSeed;
	/** Battle output for the player: log lines and `|request|`/`|error|` messages, one chunk at a time */
	onPlayerOutput: (chunk: string) => void;
	/** Called once, when the battle ends */
	onEnd: (won: boolean) => void;
	/** How long (ms) the trainer "thinks" before choosing, as [min, max]. Default [400, 900] */
	aiDelay?: [number, number];
	/** Called if the AI throws or makes an invalid choice (it falls back to a default choice) */
	onAIError?: (message: string) => void;
	debugLog?: (message: string) => void;
}

export class FactoryBattleRunner {
	readonly ai: FactoryAI;
	/**
	 * For trainers who look ahead: the same heuristics from the player's side, to suggest the player's
	 * likely replies
	 */
	readonly playerModel: FactoryAI | null = null;
	readonly playerName: string;
	ended = false;
	private readonly options: FactoryBattleOptions;
	private readonly stream: BattleStream;
	private readonly streams: ReturnType<typeof getPlayerStreams>;
	private aiRequest: AnyObject | null = null;
	private choiceTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(options: FactoryBattleOptions) {
		this.options = options;
		const { mode, playerTeam, trainer } = options;
		// the winner is announced by name, so the names must differ
		this.playerName = options.playerName === trainer.name ? `${options.playerName} (you)` : options.playerName;
		this.ai = createFactoryAI(mode === 'doubles' ? 'doubles' : 'singles', 'p2', {
			difficulty: trainer.difficulty, foeTeam: playerTeam,
		});
		if (options.debugLog) this.ai.debugLog = options.debugLog;
		if (this.ai.skill.lookahead) {
			this.playerModel = createFactoryAI(mode === 'doubles' ? 'doubles' : 'singles', 'p1', {
				difficulty: MAX_AI_SKILL, foeTeam: trainer.team,
			});
		}

		this.stream = new BattleStream();
		this.streams = getPlayerStreams(this.stream);
		void this.readOmniscient();
		void this.readPlayer();
		void this.readTrainer();

		const start: AnyObject = { formatid: MODES[mode].formatid };
		if (options.seed) start.seed = options.seed;
		const p1: AnyObject = { name: this.playerName, team: Teams.pack(playerTeam) };
		if (options.playerAvatar) p1.avatar = options.playerAvatar;
		// trainers' Pokémon battle with the IVs for this point of the run; the sets they show stay as they are
		const p2Team = Teams.pack(teamWithIVs(trainer.team, trainer.ivs));
		const p2 = { name: trainer.name, avatar: trainer.avatar, team: p2Team };
		void this.streams.omniscient.write(
			`>start ${JSON.stringify(start)}\n>player p1 ${JSON.stringify(p1)}\n>player p2 ${JSON.stringify(p2)}`
		);
	}

	/** Make a choice for the player, e.g. `move 1, switch 3` or `undo` */
	choose(choice: string) {
		if (this.ended) return;
		void this.streams.p1.write(choice);
	}

	forfeit() {
		if (this.ended) return;
		void this.streams.omniscient.write(`>forcelose p1`);
	}

	destroy() {
		if (this.choiceTimer) clearTimeout(this.choiceTimer);
		this.choiceTimer = null;
		this.ended = true;
		void this.stream.writeEnd();
	}

	private async readOmniscient() {
		for await (const chunk of this.streams.omniscient) {
			const lines = chunk.split('\n');
			this.ai.receiveLog(lines);
			this.playerModel?.receiveLog(lines);
		}
	}

	private async readPlayer() {
		for await (const chunk of this.streams.p1) {
			this.options.onPlayerOutput(chunk);
			// the end is read from the player's own output, so `onEnd` comes after they've seen the last turn
			for (const line of chunk.split('\n')) {
				if (line.startsWith('|win|')) this.end(line.slice(5) === this.playerName);
				else if (line === '|tie') this.end(false);
			}
		}
	}

	private async readTrainer() {
		for await (const chunk of this.streams.p2) {
			for (const line of chunk.split('\n')) {
				if (line.startsWith('|request|')) {
					this.aiRequest = JSON.parse(line.slice(9));
					this.scheduleChoice();
				} else if (line.startsWith('|error|[Invalid choice]')) {
					// shouldn't happen, but never leave the player waiting on a confused AI
					this.options.onAIError?.(`The trainer AI made an invalid choice: ${line}`);
					void this.streams.p2.write('default');
				}
			}
		}
	}

	private scheduleChoice() {
		if (this.choiceTimer) clearTimeout(this.choiceTimer);
		const [min, max] = this.options.aiDelay || [400, 900];
		// a short pause so the trainer doesn't feel like it answers before the turn has even rendered
		// (always async, so the AI has read this turn's log first)
		const delay = min + Math.floor(Math.random() * (max - min + 1));
		this.choiceTimer = setTimeout(() => {
			this.choiceTimer = null;
			const request = this.aiRequest;
			this.aiRequest = null;
			if (this.ended || !request || request.wait) return;
			let choice: string | null = 'default';
			try {
				choice = this.lookaheadChoice(request) ?? this.ai.chooseForRequest(request);
			} catch (err: any) {
				this.options.onAIError?.(`The trainer AI crashed: ${err?.stack || err}`);
			}
			if (choice) void this.streams.p2.write(choice);
		}, delay);
	}

	/** The Head's choice from playing out its options (see lookahead.ts), or null to use the heuristic */
	private lookaheadChoice(request: AnyObject): string | null {
		const battle = this.stream.battle;
		if (!this.playerModel || !battle) return null;
		const ours = this.ai.rankChoices(request);
		if (!ours) return null;
		// the player's current request, straight from the battle (never their choice, if they've made one)
		const theirs = this.playerModel.rankChoices(battle.p1.activeRequest);
		const result = lookahead(battle, 'p2', ours, theirs, this.ai.prng);
		if (result && this.ai.debugLog) {
			const pct = (p: number) => `${Math.round(100 * p)}%`.padStart(4);
			this.ai.debugLog([
				`[lookahead p2] turn ${battle.turn}: ${result.playouts} playouts`,
				...result.ours.map(o => `  ${o.choice === result.choice ? '>' : ' '} ${pct(o.probability)} ` +
					`${o.value.toFixed(2).padStart(6)} ${o.label} (${o.choice})`),
				`  player: ${result.theirs.filter(o => o.probability >= 0.05)
					.map(o => `${pct(o.probability).trim()} ${o.label}`).join(', ')}`,
			].join('\n'));
		}
		return result?.choice ?? null;
	}

	private end(won: boolean) {
		if (this.ended) return;
		this.ended = true;
		if (this.choiceTimer) clearTimeout(this.choiceTimer);
		this.options.onEnd(won);
	}
}

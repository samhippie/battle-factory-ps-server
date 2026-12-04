/**
 * The Battle Factory behind a message protocol, for running in a web worker: the page sends
 * `FactoryRequest`s and gets `FactoryResponse`s back. The worker owns the challenge state machine and
 * the battle; the page only renders, and stores the save it's sent (plain JSON) wherever it likes.
 *
 * `createFactoryHost` is plain code so it can be tested in Node; `factory/browser-worker.ts` wires it
 * to `self.onmessage`.
 */

import { FactoryBattleRunner } from './battle-runner';
import {
	battleInRound, currentRound, currentTier, FactoryChallenge, FactoryError, loadSave, type FactoryBattleSetup,
	type FactorySave,
} from './run';
import { BATTLES_PER_ROUND, describeTeamStyle, MODES, tierLabel } from './sets';

/** The `FactoryChallenge` methods the page may call */
export const FACTORY_ACTIONS = [
	'start', 'toggleRental', 'confirmTeam', 'moveToLead', 'startBattle', 'selectSwapOut', 'takeFromDefeated',
	'keepTeam', 'abandon',
] as const;
export type FactoryAction = typeof FACTORY_ACTIONS[number];

export interface FactoryPlayer {
	name: string;
	avatar: string;
}

export type FactoryRequest =
	/** Load a save (anything, e.g. parsed JSON; null for a new player). Answered with `state`. */
	{ type: 'init', save: unknown, player: FactoryPlayer } |
	{ type: 'setPlayer', player: FactoryPlayer } |
	{ type: 'action', action: FactoryAction, args: (number | string | null)[] } |
	/** A battle choice, e.g. `move 1, switch 3`, or `undo` */
	{ type: 'choose', choice: string } |
	{ type: 'forfeit' };

/** Facts about the current run that the page shows but that come from the factory's rules */
export interface FactoryRunInfo {
	modeName: string;
	round: number;
	/** e.g. "UU tier" or "Class C" */
	tierLabel: string;
	/** 1-7: which battle of the round is next */
	battleInRound: number;
	battlesPerRound: number;
	teamSize: number;
	/** How many Pokémon lead: 1 in singles, 2 in doubles */
	leads: number;
}

export type FactoryResponse =
	/**
	 * The whole save, after every change. `error` is a message for the player if the action failed;
	 * `trainerStyle` hints at the next opponent's team, e.g. "Their team looks fast and hard-hitting."
	 */
	{ type: 'state', save: FactorySave, info?: FactoryRunInfo, trainerStyle?: string, error?: string } |
	{ type: 'battleStart', setup: FactoryBattleSetup, playerName: string } |
	/** Battle output for the player, one chunk (several lines) at a time */
	{ type: 'battle', chunk: string } |
	/** Sent after the last `battle` chunk; a `state` with the result follows */
	{ type: 'battleEnd', won: boolean } |
	/** Something went wrong that the player doesn't need to know about */
	{ type: 'log', message: string };

export function createFactoryHost(post: (response: FactoryResponse) => void, options: {
	/** Passed to the battle runner; mostly for tests */
	aiDelay?: [number, number],
} = {}) {
	let challenge = new FactoryChallenge();
	let player: FactoryPlayer = { name: 'Player', avatar: '' };
	let runner: FactoryBattleRunner | null = null;

	const sendState = (error?: string) => {
		const response: FactoryResponse = { type: 'state', save: challenge.save };
		const run = challenge.run;
		if (run) {
			const { name, teamSize, leads } = MODES[run.mode];
			response.info = {
				modeName: name, round: currentRound(run), tierLabel: tierLabel(currentTier(run)),
				battleInRound: battleInRound(run), battlesPerRound: BATTLES_PER_ROUND, teamSize, leads,
			};
			if (run.trainer) response.trainerStyle = describeTeamStyle(run.trainer.team);
		}
		if (error) response.error = error;
		post(response);
	};

	function startBattle(setup: FactoryBattleSetup) {
		runner?.destroy();
		const battle: FactoryBattleRunner = new FactoryBattleRunner({
			mode: setup.mode,
			playerName: player.name || 'Player',
			playerAvatar: player.avatar || undefined,
			playerTeam: setup.team,
			trainer: setup.trainer,
			aiDelay: options.aiDelay,
			onPlayerOutput: chunk => post({ type: 'battle', chunk }),
			onEnd: won => {
				if (runner !== battle) return;
				runner = null;
				battle.destroy();
				post({ type: 'battleEnd', won });
				challenge.finishBattle(won);
				sendState();
			},
			onAIError: message => post({ type: 'log', message }),
		});
		runner = battle;
		post({ type: 'battleStart', setup, playerName: battle.playerName });
	}

	function receive(request: FactoryRequest) {
		switch (request.type) {
		case 'init':
			runner?.destroy();
			runner = null;
			player = request.player;
			challenge = new FactoryChallenge(loadSave(request.save));
			// a battle can't survive a reload; let the player retry it
			challenge.interruptBattle();
			sendState();
			break;
		case 'setPlayer':
			player = request.player;
			break;
		case 'action': {
			if (!FACTORY_ACTIONS.includes(request.action)) {
				sendState(`Unknown action: ${request.action}`);
				break;
			}
			let setup: FactoryBattleSetup | undefined;
			try {
				const result = (challenge as any)[request.action](...request.args);
				if (request.action === 'startBattle') setup = result;
			} catch (err: any) {
				if (!(err instanceof FactoryError)) post({ type: 'log', message: err?.stack || String(err) });
				sendState(err?.message || String(err));
				break;
			}
			sendState();
			if (setup) startBattle(setup);
			break;
		}
		case 'choose':
			runner?.choose(request.choice);
			break;
		case 'forfeit':
			runner?.forfeit();
			break;
		}
	}

	return { receive };
}

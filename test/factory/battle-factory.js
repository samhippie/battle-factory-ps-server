/**
 * Tests for the single-player Battle Factory: sets, trainer AI, the challenge itself and the battle runner.
 */
'use strict';

const assert = require('assert').strict;

describe('Battle Factory', () => {
	let Sets, createFactoryAI, BattleStream, getPlayerStreams, Teams, PRNG, Dex, Factory;
	before(() => {
		Factory = require('../../dist/factory');
		Sets = require('../../dist/factory/sets');
		({ createFactoryAI } = require('../../dist/factory/ai-doubles'));
		({ Dex } = require('../../dist/sim/dex'));
		({ BattleStream, getPlayerStreams } = require('../../dist/sim/battle-stream'));
		({ Teams } = require('../../dist/sim/teams'));
		({ PRNG } = require('../../dist/sim/prng'));
	});

	describe('rounds', () => {
		it('should step up a tier every 7 battles and stay at Uber', () => {
			assert.equal(Sets.tierForRound(Sets.roundForBattle(1)), 'PU');
			assert.equal(Sets.tierForRound(Sets.roundForBattle(7)), 'PU');
			assert.equal(Sets.tierForRound(Sets.roundForBattle(8)), 'NU');
			assert.equal(Sets.tierForRound(Sets.roundForBattle(36)), 'Uber');
			assert.equal(Sets.tierForRound(Sets.roundForBattle(400)), 'Uber');
		});

		it('should send out the Factory Head at battles 21 and 42 with a stronger team', () => {
			const prng = new PRNG([1, 2, 3, 4]);
			assert(!Sets.isHeadBattle(20));
			const head = Sets.generateTrainer(21, [], prng);
			assert(head.isHead);
			assert.equal(head.tier, 'UU');
			assert.equal(head.difficulty, Sets.HEAD_SKILL);
			assert.equal(head.ivs, 15);
			assert(Sets.generateTrainer(42, [], prng).isHead);
			assert(!Sets.generateTrainer(22, [], prng).isHead);
		});

		it('should scale trainer skill and IVs by round, with a step up for the 7th battle of each round', () => {
			const prng = new PRNG([1, 2, 3, 4]);
			assert.deepEqual([1, 6, 7, 8, 14].map(Sets.difficultyForBattle), [1, 1, 2, 2, 3]);
			assert.deepEqual([1, 6, 7, 8, 14].map(Sets.ivsForBattle), [3, 3, 6, 6, 9]);
			// the Head at 21 and 42 plays at the top level with IVs from two rounds ahead
			assert.equal(Sets.difficultyForBattle(21), Sets.HEAD_SKILL);
			assert.equal(Sets.ivsForBattle(42), 31);
			// late rounds level off
			assert.equal(Sets.difficultyForBattle(400), 4);
			assert.equal(Sets.difficultyForBattle(399), 5);
			assert.equal(Sets.ivsForBattle(400), 31);
			const trainer = Sets.generateTrainer(7, [], prng);
			assert.equal(trainer.difficulty, 2);
			assert.equal(trainer.ivs, 6);
		});

		it('should lower trainer IVs in battle without raising deliberate zeros', () => {
			const set = { species: 'Hatterene', ivs: { hp: 31, atk: 0, def: 31, spa: 31, spd: 31, spe: 0 } };
			const [capped] = Sets.teamWithIVs([set], 9);
			assert.deepEqual(capped.ivs, { hp: 9, atk: 0, def: 9, spa: 9, spd: 9, spe: 0 });
			assert.equal(set.ivs.hp, 31, 'the stored set is unchanged');
			assert.equal(Sets.teamWithIVs([set], undefined)[0], set);
		});

		it('should use doubles classes and teams of 3 in doubles', () => {
			const prng = new PRNG([1, 2, 3, 4]);
			assert.equal(Sets.tierForRound(1, 'doubles'), 'E');
			assert.equal(Sets.tierForRound(6, 'doubles'), 'S');
			assert.equal(Sets.tierForRound(60, 'doubles'), 'S');
			const trainer = Sets.generateTrainer(1, [], prng, 'doubles');
			assert.equal(trainer.team.length, 3);
			assert.equal(trainer.tier, 'E');
			const head = Sets.generateTrainer(21, [], prng, 'doubles');
			assert(head.isHead);
			assert.equal(head.tier, 'B');
		});
	});

	describe('sets', () => {
		it('should generate valid, distinct level 50 sets from every tier', () => {
			const prng = new PRNG([5, 6, 7, 8]);
			const dex = require('../../dist/sim/dex').Dex.forFormat(Sets.FORMAT_ID);
			for (const tier of Sets.ROUND_TIERS) {
				for (let i = 0; i < 5; i++) {
					const sets = Sets.sampleSets(tier, Sets.RENTAL_COUNT, [], prng);
					assert.equal(sets.length, Sets.RENTAL_COUNT);
					const bases = sets.map(set => dex.species.get(set.species).baseSpecies);
					assert.equal(new Set(bases).size, bases.length, `duplicate species in ${bases}`);
					for (const set of sets) {
						assert.equal(set.level, 50);
						assert(dex.species.get(set.species).exists, set.species);
						assert(set.moves.length >= 1 && set.moves.length <= 4);
						assert.equal(new Set(set.moves).size, set.moves.length, `duplicate move on ${set.species}`);
						for (const move of set.moves) assert(dex.moves.get(move).exists, move);
					}
				}
			}
		});

		it('should generate valid, distinct level 50 doubles sets from every class', () => {
			const prng = new PRNG([2, 7, 1, 8]);
			const dex = Dex.forFormat(Sets.DOUBLES_FORMAT_ID);
			for (const tier of Sets.DOUBLES_CLASSES) {
				for (let i = 0; i < 5; i++) {
					const sets = Sets.sampleSets(tier, Sets.RENTAL_COUNT, [], prng);
					assert.equal(sets.length, Sets.RENTAL_COUNT);
					const bases = sets.map(set => dex.species.get(set.species).baseSpecies);
					assert.equal(new Set(bases).size, bases.length, `duplicate species in ${bases}`);
					for (const set of sets) {
						assert.equal(set.level, 50);
						assert(dex.species.get(set.species).exists, set.species);
						assert(dex.natures.get(set.nature).exists, `${set.species}: ${set.nature}`);
						assert(set.moves.length >= 1 && set.moves.length <= 4);
						for (const move of set.moves) assert(dex.moves.get(move).exists, move);
						const evs = Object.values(set.evs);
						assert(evs.every(ev => ev <= 252) && evs.reduce((a, b) => a + b) <= 510, `${set.species} EVs`);
					}
				}
			}
		});

		it('should respect excluded species', () => {
			const prng = new PRNG([9, 9, 9, 9]);
			const first = Sets.sampleSets('Uber', 3, [], prng);
			const second = Sets.sampleSets('Uber', 3, first.map(set => set.species), prng);
			for (const set of second) {
				assert(!first.some(other => other.species === set.species));
			}
		});
	});

	describe('challenge', () => {
		function newChallenge(seed = [1, 2, 3, 4]) {
			return new Factory.FactoryChallenge(null, new PRNG(seed));
		}
		/** Rent the first team on offer and go to the prep screen */
		function rentFirst(challenge) {
			const size = Sets.MODES[challenge.run.mode].teamSize;
			for (let i = 0; i < size; i++) challenge.toggleRental(i);
			challenge.confirmTeam();
		}
		/** Win battles (keeping the same team) until `wins` is reached */
		function winUntil(challenge, wins) {
			while (challenge.run.wins < wins) {
				if (challenge.run.phase === 'rent') rentFirst(challenge);
				if (challenge.run.phase === 'swap') challenge.keepTeam();
				challenge.startBattle();
				challenge.finishBattle(true);
			}
		}

		it('should go through renting, a battle and a swap', () => {
			const challenge = newChallenge();
			const run = challenge.start('singles');
			assert.equal(run.phase, 'rent');
			assert.equal(run.rentals.length, Sets.RENTAL_COUNT);
			challenge.toggleRental(0);
			challenge.toggleRental(0);
			assert.deepEqual(run.picks, []);
			assert.throws(() => challenge.confirmTeam(), Factory.FactoryError);
			// the team battles in pick order, so the first pick leads
			const rentals = run.rentals;
			for (const i of [4, 1, 2]) challenge.toggleRental(i);
			challenge.confirmTeam();
			assert.equal(run.phase, 'prep');
			assert.deepEqual(run.team, [rentals[4], rentals[1], rentals[2]]);
			assert(run.trainer && !run.trainer.isHead);

			const setup = challenge.startBattle();
			assert.equal(setup.battleNumber, 1);
			assert.equal(setup.formatid, Sets.FORMAT_ID);
			assert.throws(() => challenge.abandon(), Factory.FactoryError);
			const firstTrainer = run.trainer;
			challenge.finishBattle(true);
			assert.equal(run.phase, 'swap');
			assert.equal(run.wins, 1);
			// the next opponent is already chosen, so the swap screen can hint at it
			assert.equal(run.defeated, firstTrainer);
			assert(run.trainer && run.trainer !== firstTrainer);
			const nextTrainer = run.trainer;

			assert.throws(() => challenge.takeFromDefeated(0), Factory.FactoryError);
			challenge.selectSwapOut(1);
			const takeable = run.defeated.team.findIndex((_, i) => challenge.canTake(i));
			assert(takeable >= 0);
			const incoming = run.defeated.team[takeable];
			challenge.takeFromDefeated(takeable);
			assert.equal(run.team[1].species, incoming.species);
			assert.equal(run.swaps, 1);
			assert.equal(run.phase, 'prep');
			assert.equal(run.trainer, nextTrainer);
			assert.equal(challenge.save.records.singles.best, 1);
		});

		it('should hand out new rentals each round and a symbol for beating the Head', () => {
			const challenge = newChallenge([4, 3, 2, 1]);
			challenge.start('singles');
			winUntil(challenge, 7);
			assert.equal(challenge.run.phase, 'rent');
			assert(challenge.run.notice.includes('Round 1 cleared'));
			assert.equal(Factory.currentTier(challenge.run), 'NU');
			winUntil(challenge, 20);
			if (challenge.run.phase === 'swap') challenge.keepTeam();
			assert(challenge.run.trainer.isHead);
			challenge.startBattle();
			challenge.finishBattle(true);
			assert.equal(challenge.run.symbolEarned, 'silver');
			assert.deepEqual(challenge.save.records.singles.symbols, ['silver']);
			assert.equal(challenge.run.phase, 'rent');
		});

		it('should end the run on a loss and keep the best streak', () => {
			const challenge = newChallenge();
			challenge.start('doubles');
			rentFirst(challenge);
			assert.equal(challenge.run.team.length, 3);
			assert.equal(challenge.startBattle().formatid, Sets.DOUBLES_FORMAT_ID);
			challenge.finishBattle(true);
			challenge.keepTeam();
			const trainer = challenge.run.trainer.name;
			challenge.startBattle();
			challenge.finishBattle(false);
			assert.equal(challenge.run.phase, 'over');
			assert.equal(challenge.run.lostTo, trainer);
			assert.equal(challenge.save.records.doubles.best, 1);
			assert.equal(challenge.save.records.doubles.runs, 1);
			assert.equal(challenge.save.records.singles.runs, 0);
			// a finished run can be replaced by a new one
			challenge.start('singles');
			assert.equal(challenge.run.phase, 'rent');
		});

		it('should send an interrupted battle back to prep and survive a JSON round trip', () => {
			const challenge = newChallenge();
			challenge.start('singles');
			rentFirst(challenge);
			const trainer = challenge.run.trainer;
			challenge.startBattle();
			const saved = JSON.parse(JSON.stringify(challenge.save));
			const reloaded = new Factory.FactoryChallenge(Factory.loadSave(saved), new PRNG([1, 1, 1, 1]));
			reloaded.interruptBattle();
			assert.equal(reloaded.run.phase, 'prep');
			assert.deepEqual(reloaded.run.trainer, trainer);
			assert(reloaded.run.notice.includes('interrupted'));

			// a save from before the next trainer was picked at the swap gets one when the swap ends
			reloaded.startBattle();
			reloaded.finishBattle(true);
			const old = JSON.parse(JSON.stringify(reloaded.save));
			old.run.trainer = old.run.defeated;
			const migrated = new Factory.FactoryChallenge(Factory.loadSave(old), new PRNG([2, 2, 2, 2]));
			assert.equal(migrated.run.trainer, null);
			migrated.keepTeam();
			assert.equal(migrated.run.phase, 'prep');
			assert(migrated.run.trainer && migrated.run.trainer.name !== old.run.defeated.name);

			// a trainer saved before IVs scaled gets this battle's skill and IVs
			const unscaled = JSON.parse(JSON.stringify(migrated.save));
			delete unscaled.run.trainer.ivs;
			unscaled.run.trainer.difficulty = 4;
			const rescaled = Factory.loadSave(unscaled).run.trainer;
			assert.equal(rescaled.ivs, Sets.ivsForBattle(unscaled.run.wins + 1));
			assert.equal(rescaled.difficulty, Sets.difficultyForBattle(unscaled.run.wins + 1));

			assert.deepEqual(Factory.loadSave('garbage'), Factory.emptySave());
			assert.deepEqual(Factory.loadSave({ run: { mode: 'nonsense' } }).run, null);
		});
	});

	describe('battle runner', () => {
		/** Run a factory battle with the player played by a second AI */
		function runBattle(mode, options = {}) {
			const prng = new PRNG([6, 2, 8, 3]);
			const tier = mode === 'doubles' ? 'C' : 'RU';
			const playerTeam = Sets.sampleSets(tier, 3, [], prng);
			const trainer = Sets.generateTrainer(options.battleNumber || 3, playerTeam.map(s => s.species), prng, mode);
			const debug = [];
			const playerAI = createFactoryAI(mode, 'p1', { difficulty: 2, foeTeam: trainer.team, seed: [1, 2, 3, 4] });
			const output = [];
			const errors = [];
			return new Promise((resolve, reject) => {
				const runner = new Factory.FactoryBattleRunner({
					mode, playerName: trainer.name, playerTeam, trainer, seed: [1, 2, 3, 4], aiDelay: [0, 0],
					debugLog: message => debug.push(message),
					onPlayerOutput(chunk) {
						output.push(chunk);
						const lines = chunk.split('\n');
						playerAI.receiveLog(lines);
						for (const line of lines) {
							if (line.startsWith('|request|')) {
								if (options.forfeit) {
									runner.forfeit();
									return;
								}
								const choice = playerAI.chooseForRequest(JSON.parse(line.slice(9)));
								if (choice) runner.choose(choice);
							} else if (line.startsWith('|error|')) {
								errors.push(line);
							}
						}
					},
					onEnd(won) {
						runner.destroy();
						resolve({ won, output: output.join('\n'), errors, runner, debug });
					},
					onAIError: reject,
				});
			});
		}

		for (const mode of ['singles', 'doubles']) {
			it(`should play a ${mode} battle to the end`, async () => {
				const { won, output, errors, runner } = await runBattle(mode);
				assert.deepEqual(errors, []);
				assert.equal(typeof won, 'boolean');
				// the player and the trainer had the same name, so the player's got changed
				assert(runner.playerName.endsWith(' (you)'));
				assert(output.includes(`|gametype|${mode}`));
				assert(output.includes('|win|'));
			});
		}

		for (const mode of ['singles', 'doubles']) {
			it(`should let the Factory Head look ahead in a ${mode} battle`, async function () {
				// the lookahead plays out a few hundred turns per choice
				this.timeout(30000);
				const { output, errors, runner, debug } = await runBattle(mode, { battleNumber: 21 });
				assert.deepEqual(errors, []);
				assert(runner.playerModel, 'the Head has a model of the player');
				assert(output.includes('|win|'));
				assert(debug.some(line => line.startsWith('[lookahead p2]')), 'the Head used the lookahead');
			});
		}

		it('should lose when the player forfeits', async () => {
			const { won } = await runBattle('singles', { forfeit: true });
			assert.equal(won, false);
		});
	});

	describe('worker host', () => {
		it('should run a challenge and a battle through messages', async () => {
			const { createFactoryHost } = require('../../dist/factory/worker');
			const responses = [];
			let playerAI = null;
			let host = null;
			const ended = new Promise((resolve, reject) => {
				host = createFactoryHost(response => {
					responses.push(response);
					if (response.type === 'battleStart') {
						playerAI = createFactoryAI('singles', 'p1', {
							difficulty: 2, foeTeam: response.setup.trainer.team, seed: [1, 2, 3, 4],
						});
					} else if (response.type === 'battle') {
						const lines = response.chunk.split('\n');
						playerAI.receiveLog(lines);
						for (const line of lines) {
							if (!line.startsWith('|request|')) continue;
							const choice = playerAI.chooseForRequest(JSON.parse(line.slice(9)));
							if (choice) host.receive({ type: 'choose', choice });
						}
					} else if (response.type === 'state' && responses.some(r => r.type === 'battleEnd')) {
						resolve(response);
					} else if (response.type === 'log') {
						reject(new Error(response.message));
					}
				}, { aiDelay: [0, 0] });
			});
			const lastState = () => responses.filter(r => r.type === 'state').pop();

			host.receive({ type: 'init', save: null, player: { name: 'Tester', avatar: 'lucas' } });
			assert.equal(lastState().save.run, null);
			host.receive({ type: 'action', action: 'start', args: ['singles'] });
			assert.equal(lastState().save.run.phase, 'rent');
			host.receive({ type: 'action', action: 'confirmTeam', args: [] });
			assert(lastState().error.includes('Pick 3'));
			host.receive({ type: 'action', action: 'nonsense', args: [] });
			assert(lastState().error.includes('Unknown action'));
			for (const i of [0, 1, 2]) host.receive({ type: 'action', action: 'toggleRental', args: [i] });
			host.receive({ type: 'action', action: 'confirmTeam', args: [] });
			assert.equal(lastState().save.run.phase, 'prep');
			host.receive({ type: 'action', action: 'startBattle', args: [] });
			assert.equal(lastState().save.run.phase, 'battle');
			assert.equal(responses[responses.length - 1].type, 'battleStart');

			const final = await ended;
			const won = responses.find(r => r.type === 'battleEnd').won;
			assert.equal(final.save.run.phase, won ? 'swap' : 'over');
			assert(responses.some(r => r.type === 'battle' && r.chunk.includes('|player|p1|Tester|lucas')));

			// a reload mid-battle comes back to prep
			host.receive({ type: 'init', save: { ...final.save, run: { ...final.save.run, phase: 'battle' } }, player: { name: 'Tester', avatar: '' } });
			assert.equal(lastState().save.run.phase, 'prep');
		});
	});

	describe('trainer AI', () => {
		/** Play a full battle between two factory AIs; returns the winner, any errors, and every choice made */
		async function playBattle(p1team, p2team, options = {}) {
			const stream = new BattleStream();
			const streams = getPlayerStreams(stream);
			const gameType = options.doubles ? 'doubles' : 'singles';
			const formatid = options.doubles ? Sets.DOUBLES_FORMAT_ID : Sets.FORMAT_ID;
			const ais = {
				p1: createFactoryAI(gameType, 'p1', { difficulty: options.p1difficulty ?? 3, foeTeam: p2team, seed: [1, 2, 3, 4] }),
				p2: createFactoryAI(gameType, 'p2', { difficulty: options.p2difficulty ?? 3, foeTeam: p1team, seed: [5, 6, 7, 8] }),
			};
			const errors = [];
			const choices = { p1: [], p2: [] };
			let winner = null;
			const omniscient = (async () => {
				for await (const chunk of streams.omniscient) {
					const lines = chunk.split('\n');
					ais.p1.receiveLog(lines);
					ais.p2.receiveLog(lines);
					for (const line of lines) {
						if (line.startsWith('|win|')) winner = line.slice(5);
						if (line === '|tie') winner = '';
					}
				}
			})();
			for (const side of ['p1', 'p2']) {
				void (async () => {
					for await (const chunk of streams[side]) {
						for (const line of chunk.split('\n')) {
							if (line.startsWith('|request|')) {
								const choice = ais[side].chooseForRequest(JSON.parse(line.slice(9)));
								if (choice) {
									choices[side].push(choice);
									void streams[side].write(choice);
								}
							} else if (line.startsWith('|error|')) {
								errors.push(line);
							}
						}
					}
				})();
			}
			void streams.omniscient.write(
				`>start ${JSON.stringify({ formatid, seed: [1, 1, 1, 1] })}\n` +
				`>player p1 ${JSON.stringify({ name: 'P1', team: Teams.pack(p1team) })}\n` +
				`>player p2 ${JSON.stringify({ name: 'P2', team: Teams.pack(p2team) })}`
			);
			await omniscient;
			return { winner, errors, choices };
		}

		function set(species, moves, extra = {}) {
			return {
				name: species, species, item: '', ability: '', moves, nature: 'Hardy', gender: '',
				evs: { hp: 84, atk: 84, def: 84, spa: 84, spd: 84, spe: 84 }, ivs: {}, level: 50, ...extra,
			};
		}

		it('should finish battles between random factory teams without making invalid choices', async () => {
			const prng = new PRNG([3, 1, 4, 1]);
			for (const tier of Sets.ROUND_TIERS) {
				const p1team = Sets.sampleSets(tier, 3, [], prng);
				const p2team = Sets.sampleSets(tier, 3, p1team.map(s => s.species), prng);
				const result = await playBattle(p1team, p2team, { p1difficulty: 1, p2difficulty: 4 });
				assert.deepEqual(result.errors, [], `${tier}: ${result.errors.join('; ')}`);
				assert(result.winner !== null, `${tier} battle didn't finish`);
			}
		});

		it('should not use a move the target is immune to', async () => {
			const p1team = [set('Rotom-Wash', ['Hydro Pump', 'Volt Switch'], { ability: 'Levitate' })];
			const p2team = [set('Garchomp', ['Earthquake', 'Dragon Claw'], { ability: 'Rough Skin' })];
			const { choices } = await playBattle(p1team, p2team, { p2difficulty: 4 });
			assert.equal(choices.p2[0].split(' ').slice(0, 2).join(' '), 'move 2');
		});

		it('should go for a KO with a super-effective move', async () => {
			const p1team = [set('Gholdengo', ['Shadow Ball', 'Make It Rain'], { ability: 'Good as Gold' })];
			const p2team = [set('Arcanine', ['Flare Blitz', 'Wild Charge', 'Howl'], { ability: 'Intimidate', item: 'Choice Band' })];
			const { choices } = await playBattle(p1team, p2team, { p2difficulty: 4 });
			assert.equal(choices.p2[0].split(' ').slice(0, 2).join(' '), 'move 1');
		});

		it('should finish doubles battles between random factory teams without making invalid choices', async () => {
			const prng = new PRNG([2, 7, 1, 8]);
			for (const tier of Sets.DOUBLES_CLASSES) {
				const p1team = Sets.sampleSets(tier, 3, [], prng);
				const p2team = Sets.sampleSets(tier, 3, p1team.map(s => s.species), prng);
				const result = await playBattle(p1team, p2team, { doubles: true, p1difficulty: 1, p2difficulty: 4 });
				assert.deepEqual(result.errors, [], `${tier}: ${result.errors.join('; ')}`);
				assert(result.winner !== null, `Class ${tier} battle didn't finish`);
			}
		});

		it('should not knock out its own partner with a spread move', async () => {
			// Earthquake would knock out Magnezone, but also our own Heatran
			const p1team = [
				set('Magnezone', ['Flash Cannon'], { ability: 'Magnet Pull' }),
				set('Corviknight', ['Brave Bird'], { ability: 'Pressure' }),
			];
			const p2team = [
				set('Garchomp', ['Earthquake', 'Dragon Claw'], { ability: 'Rough Skin' }),
				set('Heatran', ['Flash Cannon'], { ability: 'Flash Fire' }),
			];
			const { choices, errors } = await playBattle(p1team, p2team, { doubles: true, p2difficulty: 4 });
			assert.deepEqual(errors, []);
			const garchomp = choices.p2[0].split(',')[0].trim();
			assert(garchomp.startsWith('move 2'), `Garchomp chose ${garchomp}`);
		});

		describe('lookahead', () => {
			let Battle;
			before(() => {
				({ Battle } = require('../../dist/sim/battle'));
			});
			const ranked = (...choices) => choices.map(choice => ({ choice, value: 0, label: choice }));
			function startBattle(p1team, p2team) {
				const battle = new Battle({
					formatid: Sets.FORMAT_ID, seed: [1, 2, 3, 4],
					p1: { name: 'Player', team: p1team }, p2: { name: 'Head', team: p2team },
				});
				if (battle.requestState === 'teampreview') battle.makeChoices('default', 'default');
				assert.equal(battle.requestState, 'move');
				return battle;
			}

			it('should solve matrix games', () => {
				const rps = Factory.solveMatrixGame([[0, -1, 1], [1, 0, -1], [-1, 1, 0]], 3000);
				for (const p of [...rps.rowStrategy, ...rps.colStrategy]) assert(Math.abs(p - 1 / 3) < 0.02, `${p}`);
				// the second row is better whatever the column player does
				const dominated = Factory.solveMatrixGame([[1, 0], [2, 1]], 1000);
				assert(dominated.rowStrategy[1] > 0.99);
				assert(dominated.colStrategy[1] > 0.99);
			});

			it('should take a knockout it can see', () => {
				const battle = startBattle(
					[set('Gholdengo', ['Shadow Ball', 'Make It Rain'], { ability: 'Good as Gold' })],
					[set('Arcanine', ['Flare Blitz', 'Wild Charge', 'Howl'], { ability: 'Intimidate', item: 'Choice Band' })]
				);
				const result = Factory.lookahead(
					battle, 'p2', ranked('move 2', 'move 3', 'move 1'), ranked('move 1', 'move 2'), new PRNG([1, 1, 1, 1])
				);
				assert.equal(result.choice, 'move 1');
				assert(result.ours.find(o => o.choice === 'move 1').probability > 0.9);
			});

			it('should leave the real battle alone and not see the player\'s choice', () => {
				const battle = startBattle(
					[set('Gholdengo', ['Shadow Ball', 'Make It Rain'], { ability: 'Good as Gold' })],
					[set('Arcanine', ['Flare Blitz', 'Wild Charge'], { ability: 'Intimidate' })]
				);
				battle.choose('p1', 'move 2');
				const before = JSON.stringify(battle.toJSON());
				const result = Factory.lookahead(
					battle, 'p2', ranked('move 1', 'move 2'), ranked('move 1', 'move 2'), new PRNG([2, 2, 2, 2])
				);
				assert(result.playouts > 0);
				assert.equal(JSON.stringify(battle.toJSON()), before);
				assert.equal(battle.p1.choice.actions[0].moveid, 'makeitrain');
				// with the player's choice cleared in the copies, both of the player's moves were considered
				assert.equal(result.theirs.length, 2);
			});
		});
	});
});

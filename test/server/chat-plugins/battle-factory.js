/**
 * Tests for the single-player Battle Factory (sets + trainer AI).
 */
'use strict';

const assert = require('assert').strict;

describe('Battle Factory', () => {
	let Sets, createFactoryAI, BattleStream, getPlayerStreams, Teams, PRNG, Dex;
	before(() => {
		Sets = require('../../../dist/server/chat-plugins/battle-factory/sets');
		({ createFactoryAI } = require('../../../dist/server/chat-plugins/battle-factory/ai-doubles'));
		({ Dex } = require('../../../dist/sim/dex'));
		({ BattleStream, getPlayerStreams } = require('../../../dist/sim/battle-stream'));
		({ Teams } = require('../../../dist/sim/teams'));
		({ PRNG } = require('../../../dist/sim/prng'));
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
			assert.equal(head.difficulty, 4);
			assert(Sets.generateTrainer(42, [], prng).isHead);
			assert(!Sets.generateTrainer(22, [], prng).isHead);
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
			const dex = require('../../../dist/sim/dex').Dex.forFormat(Sets.FORMAT_ID);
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
	});
});

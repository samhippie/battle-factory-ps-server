'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;
const trappers = ['Block', 'Mean Look', 'Spider Web', 'Thousand Waves', 'Anchor Shot', 'Spirit Shackle'];
const partialtrappers = ['Bind', 'Clamp', 'Fire Spin', 'Infestation', 'Magma Storm', 'Sand Tomb', 'Whirlpool', 'Wrap'];

describe('Trapping Moves', () => {
	afterEach(() => {
		battle.destroy();
	});

	for (const move of trappers) {
		it('should prevent Pokemon from switching out normally', () => {
			battle = common.createBattle([[
				{ species: "Smeargle", ability: 'prankster', moves: [toID(move)] },
			], [
				{ species: "Tangrowth", ability: 'leafguard', moves: ['swordsdance'] },
				{ species: "Starmie", ability: 'illuminate', moves: ['reflecttype'] },
			]]);
			battle.makeChoices('move ' + toID(move), 'move swordsdance');
			assert.trapped(() => battle.makeChoices('move ' + toID(move), 'switch 2'));
			assert.equal(battle.p2.active[0].species.id, 'tangrowth');
		});

		it('should not prevent Pokemon from switching out using moves', () => {
			battle = common.createBattle([[
				{ species: "Smeargle", ability: 'prankster', moves: [toID(move)] },
			], [
				{ species: "Tangrowth", ability: 'leafguard', moves: ['batonpass'] },
				{ species: "Starmie", ability: 'illuminate', moves: ['reflecttype'] },
			]]);
			battle.makeChoices('move ' + toID(move), 'move batonpass');
			battle.makeChoices('', 'switch 2');
			assert.equal(battle.p2.active[0].species.id, 'starmie');
		});

		it('should not prevent Pokemon immune to trapping from switching out', () => {
			battle = common.createBattle([[
				{ species: "Smeargle", ability: 'prankster', moves: [toID(move)] },
			], [
				{ species: "Gourgeist", ability: 'insomnia', moves: ['synthesis'] },
				{ species: "Starmie", ability: 'illuminate', moves: ['reflecttype'] },
			]]);
			battle.makeChoices('move ' + toID(move), 'move synthesis');
			battle.makeChoices('move ' + toID(move), 'switch 2');
			assert.equal(battle.p2.active[0].species.id, 'starmie');
		});

		it('should stop trapping the Pokemon if the user is no longer active', () => {
			battle = common.createBattle([[
				{ species: "Smeargle", ability: 'prankster', moves: [toID(move)] },
				{ species: "Kyurem", ability: 'pressure', moves: ['rest'] },
			], [
				{ species: "Tangrowth", ability: 'leafguard', moves: ['roar'] },
				{ species: "Starmie", ability: 'illuminate', moves: ['reflecttype'] },
			]]);
			battle.makeChoices('move ' + toID(move), 'move roar');
			battle.makeChoices('move rest', 'switch 2');
			assert.equal(battle.p2.active[0].species.id, 'starmie');
		});

		it('should free all trapped Pokemon if the user is no longer active', () => {
			battle = common.createBattle({ gameType: 'doubles' }, [[
				{ species: "Smeargle", ability: 'prankster', moves: [toID(move)] },
				{ species: "Cobalion", ability: 'justified', item: 'laggingtail', moves: ['swordsdance', 'closecombat'] },
			], [
				{ species: "Tangrowth", ability: 'leafguard', moves: ['synthesis'] },
				{ species: "Starmie", ability: 'illuminate', moves: ['recover'] },
				{ species: "Cradily", ability: 'suctioncups', moves: ['recover'] },
				{ species: "Hippowdon", ability: 'sandstream', moves: ['slackoff'] },
			]]);
			if (move !== 'Thousand Waves') {
				battle.makeChoices('move ' + toID(move) + ' 1, move swordsdance', 'move synthesis, move recover');
				battle.makeChoices('move ' + toID(move) + ' 2, move closecombat -1', 'move synthesis, move recover');
			} else {
				battle.makeChoices('move ' + toID(move) + ', move closecombat -1', 'move synthesis, move recover');
			}
			battle.makeChoices('move swordsdance', 'switch 3, switch 4');
			assert.equal(battle.p2.active[0].species.id, 'cradily');
			assert.equal(battle.p2.active[1].species.id, 'hippowdon');
		});
	}
});

describe('Partial Trapping Moves', () => {
	afterEach(() => {
		battle.destroy();
	});

	for (const move of partialtrappers) {
		it('should deal 1/8 HP per turn', () => {
			battle = common.createBattle([[
				{ species: "Smeargle", ability: 'noguard', moves: [toID(move), 'rest'] },
			], [
				{ species: "Blissey", ability: 'naturalcure', moves: ['healbell'] },
			]]);
			battle.makeChoices('move ' + toID(move), 'move healbell');
			const pokemon = battle.p2.active[0];
			pokemon.heal(pokemon.maxhp);
			battle.makeChoices('move rest', 'move healbell');
			assert.equal(pokemon.maxhp - pokemon.hp, battle.modify(pokemon.maxhp, 1 / 8));
		});

		it('should prevent Pokemon from switching out normally', () => {
			battle = common.createBattle([[
				{ species: "Smeargle", ability: 'noguard', moves: [toID(move)] },
			], [
				{ species: "Blissey", ability: 'naturalcure', moves: ['healbell'] },
				{ species: "Starmie", ability: 'illuminate', moves: ['reflecttype'] },
			]]);
			battle.makeChoices('move ' + toID(move), 'move healbell');
			assert.trapped(() => battle.makeChoices('move ' + toID(move), 'switch 2'));
			assert.equal(battle.p2.active[0].species.id, 'blissey');
		});

		it('should not prevent Pokemon from switching out using moves', () => {
			battle = common.createBattle([[
				{ species: "Smeargle", ability: 'noguard', moves: [toID(move)] },
			], [
				{ species: "Blissey", ability: 'naturalcure', moves: ['batonpass'] },
				{ species: "Starmie", ability: 'illuminate', moves: ['reflecttype'] },
			]]);
			battle.makeChoices('move ' + toID(move), 'move batonpass');
			battle.makeChoices('', 'switch 2');
			assert.equal(battle.p2.active[0].species.id, 'starmie');
		});

		it('should not prevent Pokemon immune to trapping from switching out', () => {
			battle = common.createBattle([[
				{ species: "Smeargle", ability: 'noguard', moves: [toID(move)] },
			], [
				{ species: "Dusknoir", ability: 'frisk', moves: ['sleeptalk'] },
				{ species: "Starmie", ability: 'illuminate', moves: ['reflecttype'] },
			]]);
			battle.makeChoices('move ' + toID(move), 'move sleeptalk');
			battle.makeChoices('move ' + toID(move), 'switch 2');
			assert.equal(battle.p2.active[0].species.id, 'starmie');
		});

		it('should stop trapping the Pokemon if the user is no longer active', () => {
			battle = common.createBattle([[
				{ species: "Smeargle", ability: 'noguard', moves: [toID(move)] },
				{ species: "Kyurem", ability: 'pressure', moves: ['rest'] },
			], [
				{ species: "Blissey", ability: 'naturalcure', moves: ['roar'] },
				{ species: "Starmie", ability: 'illuminate', moves: ['reflecttype'] },
			]]);
			battle.makeChoices('move ' + toID(move), 'move roar');
			battle.makeChoices('move rest', 'switch 2');
			assert.equal(battle.p2.active[0].species.id, 'starmie');
		});

		it('should stop trapping the Pokemon if the target uses Rapid Spin', () => {
			battle = common.createBattle([[
				{ species: "Smeargle", ability: 'noguard', moves: [toID(move)] },
				{ species: "Kyurem", ability: 'pressure', moves: ['rest'] },
			], [
				{ species: "Blissey", ability: 'naturalcure', moves: ['rapidspin'] },
				{ species: "Starmie", ability: 'illuminate', moves: ['reflecttype'] },
			]]);
			battle.makeChoices('move ' + toID(move), 'move rapidspin');
			battle.makeChoices('move ' + toID(move), 'switch 2');
			assert.equal(battle.p2.active[0].species.id, 'starmie');
		});
	}
});

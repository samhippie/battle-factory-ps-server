'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Heal Bell', () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should heal the major status conditions of the user's team`, () => {
		battle = common.createBattle([[
			{ species: 'Dunsparce', moves: ['sleeptalk'] },
			{ species: 'Chansey', moves: ['healbell'] },
		], [
			{ species: 'Nidoking', moves: ['toxic', 'glare'] },
		]]);

		battle.makeChoices('auto', 'move glare');
		battle.makeChoices('switch chansey', 'auto');
		battle.makeChoices();
		assert.equal(battle.p1.pokemon[0].status, '');
		assert.equal(battle.p1.pokemon[1].status, '');
	});

	it(`should not heal the major status conditions of a Pokemon with Soundproof`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: 'Kommo-o', ability: 'soundproof', moves: ['sleeptalk'] },
			{ species: 'Chansey', moves: ['sleeptalk', 'healbell'] },
		], [
			{ species: 'Nidoking', moves: ['sleeptalk', 'toxic'] },
			{ species: 'Wynaut', moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('auto', 'move toxic 1, move sleeptalk');
		battle.makeChoices('move sleeptalk, move healbell', 'auto');
		assert.equal(battle.p1.pokemon[0].status, 'tox');
	});

	it(`with Mold Breaker should heal the major status conditions of a Pokemon with Soundproof`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: 'Kommo-o', ability: 'soundproof', moves: ['sleeptalk'] },
			{ species: 'Excadrill', ability: 'moldbreaker', moves: ['healbell'] },
		], [
			{ species: 'Nidoking', moves: ['sleeptalk', 'toxic'] },
			{ species: 'Wynaut', moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('auto', 'move toxic 1, move sleeptalk');
		battle.makeChoices('move sleeptalk, move healbell', 'auto');
		assert.equal(battle.p1.pokemon[0].status, '');
	});

	it(`in a Free-For-All, should heal the major status conditions of the user's team, and not any opposing teams`, () => {
		battle = common.createBattle({ gameType: 'freeforall' }, [[
			{ species: 'Machamp', ability: 'noguard', moves: ['poisongas'] },
		], [
			{ species: 'Marowak', moves: ['sleeptalk'] },
		], [
			{ species: 'Cubone', moves: ['sleeptalk'] },
		], [
			{ species: 'Wynaut', moves: ['healbell'] },
		]]);

		battle.makeChoices();
		assert.equal(battle.p2.active[0].status, 'psn');
		assert.equal(battle.p3.active[0].status, 'psn');
		assert.equal(battle.p4.active[0].status, '');
	});
});

'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe("OHKO moves", () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should faint the target`, () => {
		battle = common.createBattle({ forceRandomChance: true }, [[
			{ species: 'Rhydon', moves: ['horndrill'] },
		], [
			{ species: 'Breloom', moves: ['sleeptalk'] },
		]]);
		battle.makeChoices();
		assert.fainted(battle.p2.active[0]);
	});

	it(`should faint the target's substitute`, () => {
		battle = common.createBattle({ forceRandomChance: true }, [[
			{ species: 'Rhydon', moves: ['horndrill'] },
		], [
			{ species: 'Breloom', moves: ['substitute'] },
		]]);
		for (let i = 0; i < 4; i++) {
			battle.makeChoices();
		}
		const breloom = battle.p2.active[0];
		assert.equal(breloom.hp, 1);
		assert.false(breloom.volatiles['substitute']);
	});
});

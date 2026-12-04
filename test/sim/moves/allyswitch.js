'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe(`Ally Switch`, () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should cause the Pokemon to switch sides in a double battle`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: 'Primeape', moves: ['sleeptalk'] },
			{ species: 'Wynaut', moves: ['allyswitch'] },
		], [
			{ species: 'Dreepy', moves: ['sleeptalk'] },
			{ species: 'Pichu', moves: ['sleeptalk'] },
		]]);

		let wynaut = battle.p1.active[1];
		assert.species(wynaut, 'Wynaut');
		battle.makeChoices();

		wynaut = battle.p1.active[0];
		assert.species(wynaut, 'Wynaut');
	});

	it(`should have a chance to fail when used successively`, () => {
		battle = common.createBattle({ gameType: 'doubles', forceRandomChance: false }, [[
			{ species: 'Primeape', moves: ['sleeptalk'] },
			{ species: 'Wynaut', moves: ['allyswitch'] },
		], [
			{ species: 'Dreepy', moves: ['sleeptalk'] },
			{ species: 'Pichu', moves: ['sleeptalk'] },
		]]);

		battle.makeChoices();
		battle.makeChoices();

		const wynaut = battle.p1.active[0];
		assert.species(wynaut, 'Wynaut');
	});

	it(`should not use the protection counter when determining if the move should fail`, () => {
		battle = common.createBattle({ gameType: 'doubles', forceRandomChance: false }, [[
			{ species: 'Primeape', moves: ['calmmind'] },
			{ species: 'Wynaut', moves: ['allyswitch', 'protect'] },
		], [
			{ species: 'Dreepy', moves: ['calmmind'] },
			{ species: 'Pichu', moves: ['calmmind'] },
		]]);

		battle.makeChoices('move calmmind, move allyswitch', 'auto');
		battle.makeChoices('move protect, move calmmind', 'auto');
		battle.makeChoices('move allyswitch, move calmmind', 'auto');
		battle.makeChoices('move calmmind, move protect', 'auto');

		assert.false.log(battle, '|-fail');
	});
});

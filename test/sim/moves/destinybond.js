'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe(`Destiny Bond`, () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should fail if used consecutively`, () => {
		battle = common.createBattle([[
			{ species: "Gastly", ability: 'levitate', moves: ['destinybond'] },
			{ species: "Clefable", ability: 'unaware', moves: ['calmmind'] },
		], [
			{ species: "Metagross", ability: 'clearbody', moves: ['psychic', 'calmmind'] },
			{ species: "Clefable", ability: 'unaware', moves: ['calmmind'] },
		]]);
		battle.makeChoices('move destinybond', 'move calmmind');
		battle.makeChoices('move destinybond', 'move psychic');
		assert.fainted(battle.p1.active[0]);
		assert.false.fainted(battle.p2.active[0]);

		battle.destroy();
		battle = common.createBattle([[
			{ species: "Gastly", ability: 'levitate', moves: ['destinybond'] },
			{ species: "Clefable", ability: 'unaware', moves: ['calmmind'] },
		], [
			{ species: "Metagross", ability: 'clearbody', moves: ['psychic', 'calmmind'] },
			{ species: "Clefable", ability: 'unaware', moves: ['calmmind'] },
		]]);
		battle.makeChoices('move destinybond', 'move calmmind');
		battle.makeChoices('move destinybond', 'move psychic');
		assert.fainted(battle.p1.active[0]);
		assert.false.fainted(battle.p2.active[0]);
	});

	it(`should not fail after Protect usage`, () => {
		battle = common.createBattle([[
			{ species: "Gastly", ability: 'levitate', moves: ['destinybond', 'protect'] },
			{ species: "Clefable", ability: 'unaware', moves: ['calmmind'] },
		], [
			{ species: "Metagross", ability: 'clearbody', moves: ['psychic', 'calmmind'] },
			{ species: "Clefable", ability: 'unaware', moves: ['calmmind'] },
		]]);
		battle.makeChoices('move protect', 'move calmmind');
		battle.makeChoices('move destinybond', 'move psychic');
		assert.fainted(battle.p1.active[0]);
		assert.fainted(battle.p2.active[0]);
	});

	it(`should be removed the next turn if a fast user is asleep`, () => {
		battle = common.createBattle([[
			{ species: "Gastly", ability: 'levitate', item: '', moves: ['destinybond', 'spite'] },
			{ species: "Clefable", ability: 'unaware', moves: ['calmmind'] },
		], [
			{ species: "Hypno", ability: 'insomnia', item: 'laggingtail', moves: ['psychic', 'hypnosis'] },
			{ species: "Clefable", ability: 'unaware', moves: ['calmmind'] },
		]]);
		battle.makeChoices('move destinybond', 'move hypnosis');
		battle.makeChoices('move destinybond', 'move psychic');
		assert.fainted(battle.p1.active[0]);
		assert.false.fainted(battle.p2.active[0]);
	});
});

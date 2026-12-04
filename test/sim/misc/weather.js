'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Weather damage calculation', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should multiply the damage (not the basePower) in favorable weather', () => {
		battle = common.createBattle([[
			{ species: 'Ninetales', ability: 'drought', moves: ['incinerate'] },
		], [
			{ species: 'Cryogonal', ability: 'levitate', moves: ['splash'] },
		]]);
		battle.randomizer = dmg => dmg; // max damage
		const attacker = battle.p1.active[0];
		const defender = battle.p2.active[0];
		assert.hurtsBy(defender, 152, () => battle.makeChoices('move incinerate', 'move splash'));
		const move = Dex.moves.get('incinerate');
		const basePower = battle.runEvent('BasePower', attacker, defender, move, move.basePower, true);
		assert.equal(basePower, move.basePower);
	});

	it('should reduce the damage (not the basePower) in unfavorable weather', () => {
		battle = common.createBattle([[
			{ species: 'Ninetales', ability: 'drizzle', moves: ['incinerate'] },
		], [
			{ species: 'Cryogonal', ability: 'levitate', moves: ['splash'] },
		]]);
		battle.randomizer = dmg => dmg; // max damage
		const attacker = battle.p1.active[0];
		const defender = battle.p2.active[0];
		assert.hurtsBy(defender, 50, () => battle.makeChoices('move incinerate', 'move splash'));
		const move = Dex.moves.get('incinerate');
		const basePower = battle.runEvent('BasePower', attacker, defender, move, move.basePower, true);
		assert.equal(basePower, move.basePower);
	});

	it(`should wear off on the final turn before weather effects are applied`, () => {
		battle = common.createBattle([[
			{ species: 'Tyranitar', ability: 'sandstream', moves: ['sleeptalk'] },
		], [
			{ species: 'Wynaut', moves: ['sleeptalk'] },
		]]);

		for (let i = 0; i < 5; i++) battle.makeChoices();
		const wynaut = battle.p2.active[0];
		assert.equal(wynaut.hp, wynaut.maxhp - (Math.floor(wynaut.maxhp / 16) * 4));
	});

	it(`should wear off before future attacks`, () => {
		battle = common.createBattle([[
			{ species: 'Tyranitar', ability: 'sandstream', moves: ['doomdesire', 'soak'] },
		], [
			{ species: 'Roggenrola', moves: ['sleeptalk'] },
		]]);

		battle.makeChoices();
		battle.makeChoices();
		battle.makeChoices('move soak', 'auto');
		assert.logOrder(battle, [
			'[from] Sandstorm',
			'|-end|p2a: Roggenrola|move: Doom Desire',
		]);
	});

	it(`should run residual weather effects in order of Speed`, () => {
		battle = common.createBattle([[
			{ species: 'Sunkern', ability: 'solarpower', moves: ['sunnyday'] },
		], [
			{ species: 'Charizard', ability: 'dryskin', moves: ['sleeptalk'] },
		]]);

		battle.makeChoices();
		assert.logOrder(battle, [
			'ability: Dry Skin',
			'ability: Solar Power',
		]);
	});
});

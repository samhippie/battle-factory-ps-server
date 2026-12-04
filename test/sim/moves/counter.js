'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Counter', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should deal damage equal to twice the damage taken from the last Physical attack', () => {
		battle = common.createBattle([[
			{ species: 'Sawk', ability: 'sturdy', moves: ['seismictoss'] },
		], [
			{ species: 'Throh', ability: 'guts', moves: ['counter'] },
		]]);
		assert.hurtsBy(battle.p1.active[0], 200, () => battle.makeChoices());
	});

	it('should deal damage based on the last hit from the last Physical attack', () => {
		battle = common.createBattle([[
			{ species: 'Sawk', ability: 'sturdy', moves: ['doublekick'] },
		], [
			{ species: 'Throh', ability: 'guts', moves: ['counter'] },
		]]);
		let lastDamage = 0;
		battle.onEvent('Damage', battle.format, (damage, attacker, defender, move) => {
			if (move.id === 'doublekick') {
				lastDamage = damage;
			}
		});

		battle.makeChoices();
		assert.equal(battle.p1.active[0].maxhp - battle.p1.active[0].hp, 2 * lastDamage);
	});

	it('should fail if user is not damaged by Physical attacks this turn', () => {
		battle = common.createBattle([[
			{ species: 'Sawk', ability: 'sturdy', moves: ['aurasphere'] },
		], [
			{ species: 'Throh', ability: 'guts', moves: ['counter'] },
		]]);
		assert.false.hurts(battle.p1.active[0], () => battle.makeChoices());
	});

	it('should respect Follow Me', () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: 'Bastiodon', ability: 'sturdy', moves: ['counter'] },
			{ species: 'Magikarp', ability: 'rattled', moves: ['splash'] },
		], [
			{ species: 'Crobat', ability: 'innerfocus', moves: ['acrobatics'] },
			{ species: 'Clefable', ability: 'unaware', moves: ['followme'] },
		]]);
		battle.makeChoices('move counter, move splash', 'move acrobatics 1, move followme');
		assert.false.fullHP(battle.p2.active[1]);
		assert.fullHP(battle.p2.active[0]);
	});

	it(`should not have its target changed by Stalwart`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: "Duraludon", ability: 'stalwart', moves: ['counter'] },
			{ species: "Diglett", moves: ['sleeptalk'] },
		], [
			{ species: "Wynaut", moves: ['sleeptalk'] },
			{ species: "Noivern", moves: ['dragonclaw'] },
		]]);

		const wynaut = battle.p2.active[0];
		battle.makeChoices('auto', 'move sleeptalk, move dragonclaw 1');
		assert.equal(wynaut.maxhp, wynaut.hp);
	});
});

describe('Mirror Coat', () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should deal damage equal to twice the damage taken from the last Special attack`, () => {
		battle = common.createBattle([[
			{ species: 'Espeon', ability: 'noguard', moves: ['sonicboom'] },
		], [
			{ species: 'Umbreon', moves: ['mirrorcoat'] },
		]]);
		assert.hurtsBy(battle.p1.active[0], 40, () => battle.makeChoices());
	});

	it('should deal damage based on the last hit from the last Special attack', () => {
		battle = common.createBattle([[
			{ species: 'Espeon', ability: 'synchronize', moves: ['watershuriken'] },
		], [
			{ species: 'Umbreon', ability: 'synchronize', moves: ['mirrorcoat'] },
		]]);
		let lastDamage = 0;
		battle.onEvent('Damage', battle.format, (damage, attacker, defender, move) => {
			if (move.id === 'watershuriken') {
				lastDamage = damage;
			}
		});

		battle.makeChoices();
		assert.equal(battle.p1.active[0].maxhp - battle.p1.active[0].hp, 2 * lastDamage);
	});

	it('should fail if user is not damaged by Special attacks this turn', () => {
		battle = common.createBattle([[
			{ species: 'Espeon', ability: 'synchronize', moves: ['tackle'] },
		], [
			{ species: 'Umbreon', ability: 'synchronize', moves: ['mirrorcoat'] },
		]]);
		assert.false.hurts(battle.p1.active[0], () => battle.makeChoices());
	});

	it('should target the opposing Pokemon that hit the user with a Special attack most recently that turn', () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: 'Mew', ability: 'synchronize', moves: ['mirrorcoat'] },
			{ species: 'Lucario', ability: 'justified', item: 'laggingtail', moves: ['aurasphere'] },
		], [
			{ species: 'Crobat', ability: 'innerfocus', moves: ['venoshock'] },
			{ species: 'Avalugg', ability: 'sturdy', moves: ['flashcannon'] },
		]]);
		battle.makeChoices('move mirrorcoat, move aurasphere -1', 'move venoshock 1, move flashcannon 1');
		assert.fullHP(battle.p1.active[1]);
		assert.fullHP(battle.p2.active[0]);
		assert.false.fullHP(battle.p2.active[1]);
	});

	it('should respect Follow Me', () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: 'Mew', ability: 'synchronize', moves: ['mirrorcoat'] },
			{ species: 'Magikarp', ability: 'rattled', moves: ['splash'] },
		], [
			{ species: 'Crobat', ability: 'innerfocus', moves: ['venoshock'] },
			{ species: 'Clefable', ability: 'unaware', moves: ['followme'] },
		]]);
		battle.makeChoices('move mirrorcoat, move splash', 'move venoshock 1, move followme');
		assert.false.fullHP(battle.p2.active[1]);
		assert.fullHP(battle.p2.active[0]);
	});

	it(`should not have its target changed by Stalwart`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: "Duraludon", ability: 'stalwart', moves: ['mirrorcoat'] },
			{ species: "Diglett", moves: ['sleeptalk'] },
		], [
			{ species: "Wynaut", moves: ['sleeptalk'] },
			{ species: "Noivern", moves: ['dragonpulse'] },
		]]);

		const wynaut = battle.p2.active[0];
		battle.makeChoices('auto', 'move sleeptalk, move dragonpulse 1');
		assert.equal(wynaut.maxhp, wynaut.hp);
	});
});

describe('Counter', () => {
	afterEach(() => {
		battle.destroy();
	});
});

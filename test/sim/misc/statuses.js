'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Burn', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should inflict 1/16 of max HP at the end of the turn, rounded down', () => {
		battle = common.createBattle([[
			{ species: 'Machamp', ability: 'noguard', moves: ['bulkup'] },
		], [
			{ species: 'Sableye', ability: 'prankster', moves: ['willowisp'] },
		]]);
		const target = battle.p1.active[0];
		assert.hurtsBy(target, Math.floor(target.maxhp / 16), () => battle.makeChoices('move bulkup', 'move willowisp'));
	});

	it(`should halve damage from most Physical attacks`, () => {
		battle = common.createBattle([[
			{ species: 'Machamp', ability: 'noguard', moves: ['boneclub'] },
		], [
			{ species: 'Sableye', ability: 'prankster', moves: ['willowisp'] },
		]]);
		battle.makeChoices();
		const sableye = battle.p2.active[0];
		const damage = sableye.maxhp - sableye.hp;
		assert.bounded(damage, [37, 44]);
	});

	it('should not halve damage from moves with set damage', () => {
		battle = common.createBattle([[
			{ species: 'Machamp', ability: 'noguard', moves: ['seismictoss'] },
		], [
			{ species: 'Talonflame', ability: 'galewings', moves: ['willowisp'] },
		]]);
		assert.hurtsBy(battle.p2.active[0], 100, () => battle.makeChoices('move seismictoss', 'move willowisp'));
	});
});

describe('Paralysis', () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should reduce speed to 50% of its original value`, () => {
		battle = common.createBattle([[
			{ species: 'Vaporeon', moves: ['sleeptalk'] },
		], [
			{ species: 'Jolteon', moves: ['glare'] },
		]]);

		const vaporeon = battle.p1.active[0];
		const speed = vaporeon.getStat('spe');
		battle.makeChoices('move sleeptalk', 'move glare');
		assert.equal(vaporeon.getStat('spe'), battle.modify(speed, 0.5));
	});

	it(`should apply its Speed reduction after all other Speed modifiers`, () => {
		battle = common.createBattle([[
			{ species: 'goldeen', item: 'choicescarf', evs: { spe: 252 }, moves: ['sleeptalk'] }, // 225 Speed
		], [
			{ species: 'wynaut', moves: ['glare'] },
		]]);

		battle.makeChoices();
		assert.equal(battle.p1.active[0].getStat('spe'), 168); // would be 169 if both Choice Scarf and paralysis were chained

		battle = common.createBattle([[
			{ species: 'hawlucha', item: 'whiteherb', ability: 'unburden', evs: { spe: 4 }, moves: ['closecombat'] }, // 273 Speed
		], [
			{ species: 'wynaut', moves: ['glare'] },
		]]);

		battle.makeChoices();
		assert.equal(battle.p1.active[0].getStat('spe'), 273); // would be 272 if paralysis was applied first
	});
});

describe('Toxic Poison', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should inflict 1/16 of max HP rounded down, times the number of active turns with the status, at the end of the turn', () => {
		battle = common.createBattle([[
			{ species: 'Chansey', ability: 'naturalcure', moves: ['softboiled'] },
		], [
			{ species: 'Gengar', ability: 'levitate', moves: ['toxic'] },
		]]);
		const target = battle.p1.active[0];
		for (let i = 1; i <= 8; i++) {
			battle.makeChoices('move softboiled', 'move toxic');
			assert.equal(target.maxhp - target.hp, Math.floor(target.maxhp / 16) * i);
		}
	});

	it('should reset the damage counter when the Pokemon switches out', () => {
		battle = common.createBattle([[
			{ species: 'Chansey', ability: 'serenegrace', moves: ['counter'] },
			{ species: 'Snorlax', ability: 'immunity', moves: ['curse'] },
		], [
			{ species: 'Crobat', ability: 'infiltrator', moves: ['toxic', 'whirlwind'] },
		]]);
		for (let i = 0; i < 4; i++) {
			battle.makeChoices('move counter', 'move toxic');
		}
		const pokemon = battle.p1.active[0];
		pokemon.hp = pokemon.maxhp;
		battle.makeChoices('switch 2', 'move whirlwind');
		assert.equal(pokemon.maxhp - pokemon.hp, Math.floor(pokemon.maxhp / 16));
	});
});

describe('Freeze', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should cause an afflicted Shaymin-Sky to revert to its base forme', () => {
		battle = common.createBattle({
			customRules: 'guaranteedsecondarymod',
		}, [[
			{ species: 'Chansey', ability: 'serenegrace', moves: ['icebeam'] },
		], [
			{ species: 'Shaymin-Sky', ability: 'sturdy', moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('move icebeam', 'move sleeptalk');
		assert.equal(battle.p2.active[0].status, 'frz');
		assert.equal(battle.p2.active[0].species.name, 'Shaymin');
	});

	it('should not cause an afflicted Pokemon transformed into Shaymin-Sky to change to Shaymin', () => {
		battle = common.createBattle({
			customRules: 'guaranteedsecondarymod',
		}, [[
			{ species: 'Ditto', ability: 'imposter', moves: ['transform'] },
		], [
			{ species: 'Shaymin-Sky', ability: 'sturdy', moves: ['icebeam', 'sleeptalk'] },
		]]);
		battle.makeChoices('move sleeptalk', 'move icebeam');
		assert.equal(battle.p1.active[0].status, 'frz');
		assert.equal(battle.p1.active[0].species.name, 'Shaymin-Sky');
	});

	it(`should not be possible to burn a frozen target when using a move that thaws that target`, () => {
		battle = common.createBattle([[
			{ species: 'wynaut', ability: 'serenegrace', item: 'widelens', moves: ['sleeptalk', 'sacredfire'] },
		], [
			{ species: 'shuckle', moves: ['meteorassault'] },
		]]);
		battle.makeChoices(); // Use Meteor Assault to force recharge next turn and skip potential thaw
		const frozenMon = battle.p2.active[0];
		frozenMon.setStatus('frz');
		battle.makeChoices('move sacredfire', 'auto');
		assert.equal(frozenMon.status, '');
	});
});

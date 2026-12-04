'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Substitute', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should deduct 25% of max HP, rounded down', () => {
		battle = common.createBattle([[
			{ species: 'Mewtwo', ability: 'pressure', moves: ['substitute'] },
		], [
			{ species: 'Mewtwo', ability: 'pressure', moves: ['recover'] },
		]]);
		battle.makeChoices('move substitute', 'move recover');
		const pokemon = battle.p1.active[0];
		assert.equal(pokemon.maxhp - pokemon.hp, Math.floor(pokemon.maxhp / 4));
	});

	it('should not block the user\'s own moves from targeting itself', () => {
		battle = common.createBattle([[
			{ species: 'Mewtwo', ability: 'pressure', moves: ['substitute', 'calmmind'] },
		], [
			{ species: 'Mewtwo', ability: 'pressure', moves: ['recover'] },
		]]);
		battle.makeChoices('move substitute', 'move recover');
		battle.makeChoices('move calmmind', 'move recover');
		assert.equal(battle.p1.active[0].boosts['spa'], 1);
		assert.equal(battle.p1.active[0].boosts['spd'], 1);
	});

	it('should block damage from most moves', () => {
		battle = common.createBattle([[
			{ species: 'Mewtwo', ability: 'pressure', moves: ['substitute'] },
		], [
			{ species: 'Mewtwo', ability: 'pressure', item: 'laggingtail', moves: ['psystrike'] },
		]]);
		battle.makeChoices('move substitute', 'move psystrike');
		const pokemon = battle.p1.active[0];
		assert.equal(pokemon.maxhp - pokemon.hp, Math.floor(pokemon.maxhp / 4));
	});

	it('should not block recoil damage', () => {
		battle = common.createBattle([[
			{ species: 'Mewtwo', ability: 'pressure', moves: ['substitute', 'doubleedge'] },
		], [
			{ species: 'Mewtwo', ability: 'pressure', moves: ['nastyplot'] },
		]]);
		battle.makeChoices('move substitute', 'move nastyplot');
		battle.makeChoices('move doubleedge', 'move nastyplot');
		const pokemon = battle.p1.active[0];
		assert.notEqual(pokemon.maxhp - pokemon.hp, Math.floor(pokemon.maxhp / 4));
	});

	it('should cause recoil damage from an opponent\'s moves to be based on damage dealt to the substitute', () => {
		battle = common.createBattle([[
			{ species: 'Mewtwo', ability: 'pressure', moves: ['substitute'] },
		], [
			{ species: 'Mewtwo', ability: 'noguard', moves: ['nastyplot', 'lightofruin'] },
		]]);
		battle.makeChoices('move substitute', 'move nastyplot');
		battle.makeChoices('move substitute', 'move lightofruin');
		const pokemon = battle.p2.active[0];
		assert.equal(pokemon.maxhp - pokemon.hp, Math.ceil(Math.floor(battle.p1.active[0].maxhp / 4) / 2));
	});

	it('should cause recovery from an opponent\'s draining moves to be based on damage dealt to the substitute', () => {
		battle = common.createBattle([[
			{ species: 'Zangoose', ability: 'pressure', moves: ['substitute'] },
		], [
			{ species: 'Zangoose', ability: 'noguard', moves: ['bellydrum', 'drainpunch'] },
		]]);
		battle.makeChoices('move substitute', 'move bellydrum');
		const hp = battle.p2.active[0].hp;
		battle.makeChoices('move substitute', 'move drainpunch');
		assert.equal(battle.p2.active[0].hp - hp, Math.ceil(Math.floor(battle.p1.active[0].maxhp / 4) / 2));
	});

	it('should block most status moves targeting the user', () => {
		battle = common.createBattle([[
			{ species: 'Mewtwo', ability: 'noguard', moves: ['substitute'] },
		], [
			{ species: 'Mewtwo', ability: 'pressure', item: 'laggingtail', moves: ['hypnosis', 'toxic', 'poisongas', 'thunderwave', 'willowisp'] },
		]]);
		for (let i = 1; i <= 5; i++) {
			battle.makeChoices('move substitute', 'move ' + i);
			assert.equal(battle.p1.active[0].status, '');
		}
	});

	it('should allow multi-hit moves to continue after the substitute fades', () => {
		battle = common.createBattle([[
			{ species: 'Dragonite', ability: 'noguard', item: 'focussash', moves: ['substitute', 'roost'] },
		], [
			{ species: 'Dragonite', ability: 'hugepower', item: 'laggingtail', moves: ['roost', 'dualchop'] },
		]]);
		battle.makeChoices('move substitute', 'move roost');
		battle.makeChoices('move roost', 'move dualchop');
		assert.notEqual(battle.p1.active[0].hp, battle.p1.active[0].maxhp);
	});
});

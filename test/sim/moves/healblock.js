'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Heal Block', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should prevent Pokemon from gaining HP from residual recovery items', () => {
		battle = common.createBattle([[
			{ species: 'Hippowdon', ability: 'sandstream', moves: ['healblock'] },
		], [
			{ species: 'Spiritomb', ability: 'pressure', item: 'leftovers', moves: ['calmmind'] },
		]]);
		battle.makeChoices('move healblock', 'move calmmind');
		assert.notEqual(battle.p2.active[0].hp, battle.p2.active[0].maxhp);
	});

	it('should prevent Pokemon from consuming HP recovery items', () => {
		battle = common.createBattle([[
			{ species: 'Sableye', ability: 'prankster', moves: ['healblock'] },
		], [
			{ species: 'Pansage', ability: 'gluttony', item: 'berryjuice', moves: ['bellydrum'] },
		]]);
		battle.makeChoices('move healblock', 'move bellydrum');
		assert.equal(battle.p2.active[0].item, 'berryjuice');
		assert.equal(battle.p2.active[0].hp, Math.ceil(battle.p2.active[0].maxhp / 2));
	});

	it('should disable the use of healing moves', () => {
		battle = common.createBattle([[
			{ species: 'Spiritomb', ability: 'pressure', moves: ['healblock'] },
		], [
			{ species: 'Cresselia', ability: 'levitate', moves: ['recover'] },
		]]);
		battle.makeChoices('move healblock', 'move recover');
		assert.cantMove(() => battle.makeChoices('move healblock', 'move recover'), 'Cresselia', 'Recover');
	});

	it('should prevent Pokemon from using draining moves', () => {
		battle = common.createBattle([[
			{ species: 'Sableye', ability: 'prankster', moves: ['healblock'] },
		], [
			{ species: 'Venusaur', ability: 'overgrow', moves: ['gigadrain'] },
		]]);
		battle.makeChoices('move healblock', 'move gigadrain');
		assert.equal(battle.p1.active[0].hp, battle.p1.active[0].maxhp);
	});

	it('should prevent abilities from recovering HP', () => {
		battle = common.createBattle([[
			{ species: 'Sableye', ability: 'prankster', moves: ['healblock', 'surf'] },
		], [
			{ species: 'Quagsire', ability: 'waterabsorb', moves: ['bellydrum', 'calmmind'] },
		]]);
		battle.makeChoices('move healblock', 'move bellydrum');
		const hp = battle.p2.active[0].hp;
		battle.makeChoices('move surf', 'move calmmind');
		assert.equal(battle.p2.active[0].hp, hp);
	});

	it('should prevent Leech Seed from healing HP', () => {
		battle = common.createBattle([[
			{ species: 'Starmie', ability: 'noguard', moves: ['healblock'] },
		], [
			{ species: 'Venusaur', ability: 'overgrow', moves: ['substitute', 'leechseed'] },
		]]);
		battle.makeChoices('move healblock', 'move substitute');
		const hp = battle.p2.active[0].hp;
		battle.makeChoices('move healblock', 'move leechseed');
		assert.equal(battle.p2.active[0].hp, hp);
		assert.notEqual(battle.p1.active[0].hp, battle.p1.active[0].maxhp);
	});

	it('should not prevent the target from using Z-Powered healing status moves or healing from Z Power', () => {
		battle = common.createBattle([[
			{ species: 'Beheeyem', ability: 'telepathy', item: 'normaliumz', moves: ['psychic', 'healblock', 'recover'] },
		], [
			{ species: 'Elgyem', ability: 'telepathy', item: 'psychiumz', moves: ['psychic', 'healblock', 'teleport'] },
		]]);
		battle.makeChoices('move psychic', 'move psychic');
		battle.makeChoices('move healblock', 'move healblock');
		battle.makeChoices('move recover zmove', 'move teleport zmove');
		assert.fullHP(battle.p1.active[0]);
		assert.fullHP(battle.p2.active[0]);
	});
});

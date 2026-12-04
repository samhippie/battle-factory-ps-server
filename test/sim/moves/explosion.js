'use strict';

const assert = require('../../assert');
const common = require('../../common');

let battle;

describe('Explosion', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should not halve defense in current gens', () => {
		battle = common.createBattle([[
			{ species: "Metagross", nature: "Adamant", moves: ['explosion'] },
		], [
			{ species: "Hippowdon", nature: "Impish", evs: { hp: 252, def: 252 }, moves: ['splash'] },
		]]);
		battle.makeChoices('move explosion', 'move splash');
		const hippo = battle.p2.active[0];
		const damage = hippo.maxhp - hippo.hp;
		assert.bounded(damage, [164, 193]);
	});
});

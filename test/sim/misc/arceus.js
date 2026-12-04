'use strict';

const assert = require('assert').strict;
const common = require('./../../common');

let battle;

describe(`[Hackmons] Arceus`, () => {
	it(`should not be able to lose its typing`, () => {
		battle = common.createBattle([[
			{ species: 'arceus', ability: 'multitype', item: 'flameplate', moves: ['burnup'] },
		], [
			{ species: 'reuniclus', moves: ['soak'] },
		]]);
		battle.makeChoices();
		const arceus = battle.p1.active[0];
		assert(arceus.hasType('Fire'), 'Arceus should not change type.');
	});
});

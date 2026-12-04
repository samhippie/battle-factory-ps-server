'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Zen Mode', () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`can't be overridden in Gen 7 or later`, () => {
		battle = common.createBattle([[
			{ species: "Darmanitan", ability: 'zenmode', moves: ['entrainment'] },
		], [
			{ species: "Wynaut", ability: 'swiftswim', moves: ['skillswap', 'entrainment'] },
		]]);

		const darm = battle.p1.active[0];
		battle.makeChoices();
		assert.equal(darm.ability, 'zenmode');

		battle.makeChoices('auto', 'move entrainment');
		assert.equal(darm.ability, 'zenmode');
	});
});

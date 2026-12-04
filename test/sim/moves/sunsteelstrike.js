'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Sunsteel Strike', () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should not ignore the user's own Ability`, () => {
		battle = common.createBattle([[
			{ species: 'metagross', ability: 'clearbody', moves: ['sunsteelstrike'] },
		], [
			{ species: 'goodra', ability: 'gooey', moves: ['sleeptalk'] },
		]]);
		battle.makeChoices();
		const metagross = battle.p1.active[0];
		assert.statStage(metagross, 'spe', 0);
	});
});

'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Sleep Talk', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should run conditions for submove', () => {
		battle = common.createBattle([[
			{ species: 'snorlax', ability: 'noguard', moves: ['sleeptalk', 'highjumpkick'] },
		], [
			{ species: 'breloom', moves: ['spore', 'gravity'] },
		]]);
		battle.makeChoices('move sleeptalk', 'move gravity');
		battle.makeChoices('move sleeptalk', 'move spore');
		assert.fullHP(battle.p2.active[0]);
		assert(battle.log[battle.lastMoveLine + 1].startsWith('|cant'), 'should log that High Jump Kick failed');
	});
});

'use strict';

const assert = require('../../assert');
const common = require('../../common');

let battle;

describe('Copycat', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should be able to copy called moves', () => {
		battle = common.createBattle([[
			{ species: 'riolu', ability: 'steadfast', moves: ['copycat'] },
		], [
			{ species: 'luxray', moves: ['eerieimpulse', 'roar'] },
		]]);

		battle.makeChoices();
		battle.makeChoices('auto', 'move roar');
		assert.statStage(battle.p2.active[0], 'spa', -4);
	});
});

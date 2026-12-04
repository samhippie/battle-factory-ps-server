'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Simple', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should double all stat boosts', () => {
		battle = common.createBattle([[
			{ species: "Bibarel", ability: 'simple', moves: ['curse'] },
		], [
			{ species: "Gyarados", ability: 'moxie', moves: ['splash'] },
		]]);
		battle.makeChoices('move curse', 'move splash');
		const target = battle.p1.active[0];
		assert.statStage(target, 'atk', 2);
		assert.statStage(target, 'def', 2);
		assert.statStage(target, 'spe', -2);
	});
});

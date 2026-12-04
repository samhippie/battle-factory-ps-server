'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Pain Split', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should reduce the HP of the target to the average of the user and target', () => {
		battle = common.createBattle([[
			{ species: 'Shedinja', ability: 'wonderguard', moves: ['painsplit'] },
		], [
			{ species: 'Arceus', ability: 'multitype', moves: ['judgment'] },
		]]);
		battle.makeChoices('move painsplit', 'move judgment');
		assert.equal(battle.p2.active[0].hp, (battle.p2.active[0].maxhp + 1) / 2);
	});
});

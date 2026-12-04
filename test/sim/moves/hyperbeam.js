'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe(`Hyper Beam`, () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should always force a recharge turn`, () => {
		battle = common.createBattle([[
			{ species: 'snorlax', ability: 'noguard', moves: ['hyperbeam', 'tackle'] },
		], [
			{ species: 'alakazam', moves: ['substitute'] },
		]]);
		battle.makeChoices();
		assert.cantMove(() => battle.choose('p1', 'move tackle'));
	});
});

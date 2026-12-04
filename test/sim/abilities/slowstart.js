'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe(`Slow Start`, () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should delay activation on switch-in, like Speed Boost`, () => {
		battle = common.createBattle([[
			{ species: 'diglett', moves: ['sleeptalk'] },
			{ species: 'regigigas', ability: 'slowstart', item: 'normaliumz', moves: ['sleeptalk'] },
		], [
			{ species: 'wynaut', moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('switch 2', 'auto');
		for (let i = 0; i < 4; i++) { battle.makeChoices(); }
		assert.false.log(battle, '|-end|p1a: Regigigas|Slow Start', 'Slow Start should remain in effect after 4 active turns.');

		battle.makeChoices();
		assert.log(battle, '|-end|p1a: Regigigas|Slow Start', 'Slow Start should not be in effect after 5 active turns.');
	});
});

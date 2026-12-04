'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Illusion', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should not wear off when switching out', () => {
		battle = common.createBattle([[
			{ species: "Zoroark", ability: 'illusion', moves: ['sleeptalk'] },
			{ species: "Diglett", moves: ['sleeptalk'] },
		], [
			{ species: "Wynaut", moves: ['sleeptalk'] },
		]]);

		battle.makeChoices('move sleeptalk', 'auto');
		battle.makeChoices('switch 2', 'auto');
		assert.false.log(battle, '|-end|p1a: Zoroark|Illusion');
	});
});

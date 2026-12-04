'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Toxic', () => {
	it('should always hit when used by a Poison-type', () => {
		battle = common.createBattle([[
			{ species: "Naganadel", moves: ['toxic'] },
		], [
			{ species: "Sigilyph", ability: 'wonderskin', moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('move toxic', 'move sleeptalk');
		assert.equal(battle.p2.active[0].status, 'tox');
	});
});

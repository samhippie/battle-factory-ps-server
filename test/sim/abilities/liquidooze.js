'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Liquid Ooze', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should damage the target after it uses a draining move', () => {
		battle = common.createBattle([[
			{ species: 'tentacruel', ability: 'liquidooze', moves: ['sleeptalk'] },
		], [
			{ species: 'serperior', moves: ['gigadrain'] },
		]]);
		battle.makeChoices();
		assert.false.fullHP(battle.p2.active[0]);
	});

	it(`should damage the target after taking damage from Leech Seed`, () => {
		battle = common.createBattle([[
			{ species: 'tentacruel', ability: 'liquidooze', moves: ['sleeptalk'] },
		], [
			{ species: 'serperior', ability: 'noguard', moves: ['leechseed'] },
		]]);
		battle.makeChoices();
		assert.false.fullHP(battle.p2.active[0]);
	});
});

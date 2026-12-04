'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Recycle', () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should restore the user's last item`, () => {
		battle = common.createBattle([[
			{ species: "Snorlax", item: 'lumberry', moves: ['recycle'] },
		], [
			{ species: "Gengar", moves: ['toxic'] },
		]]);
		battle.makeChoices();
		battle.makeChoices();
		const snorlax = battle.p1.active[0];
		assert.fullHP(snorlax);
		assert.equal(snorlax.item, 'lumberry');
		assert.equal(snorlax.status, '');
	});
});

'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Follow Me', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should not redirect self-targeting moves', () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: 'Clefable', ability: 'unaware', moves: ['followme'] },
			{ species: 'Clefairy', ability: 'unaware', moves: ['softboiled'] },
		], [
			{ species: 'Alakazam', ability: 'synchronize', moves: ['honeclaws'] },
			{ species: 'Kadabra', ability: 'synchronize', moves: ['honeclaws'] },
		]]);
		battle.makeChoices('move followme, move softboiled', 'move honeclaws, move honeclaws');
		assert.equal(battle.p1.active[0].boosts['atk'], 0);
		assert.equal(battle.p2.active[0].boosts['atk'], 1);
		assert.equal(battle.p2.active[1].boosts['atk'], 1);
	});

	it(`should allow redirection even if the user is the last slot of a double battle`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: "Wynaut", moves: ['sleeptalk', 'tackle'] },
			{ species: "Wynaut", moves: ['sleeptalk', 'tackle'] },
		], [
			{ species: "Accelgor", moves: ['finalgambit'] },
			{ species: "Blissey", moves: ['sleeptalk', 'followme'] },
		]]);

		battle.makeChoices('auto', 'move final gambit -2, move sleeptalk');
		battle.makeChoices('move tackle -2, move tackle -1', 'move followme');

		// Follow Me should have redirected both attacks, so the Wynaut should be at full HP
		assert.fullHP(battle.p1.active[0]);
		assert.fullHP(battle.p1.active[1]);
	});

	it(`should redirect single-target moves towards it if it is a valid target in FFA`, () => {
		battle = common.createBattle({ gameType: 'freeforall' }, [[
			{ species: "Wynaut", moves: ['tackle'] },
		], [
			{ species: "Wynaut", moves: ['tackle'] },
		], [
			{ species: "Accelgor", moves: ['finalgambit'] },
			{ species: "Mimikyu", moves: ['substitute'] },
		], [
			{ species: "Blissey", moves: ['followme'] },
		]]);
		battle.makeChoices('move tackle 1', 'move tackle 1', 'move final gambit 2', 'move followme');

		// Follow Me should have redirected both attacks, so the Wynaut should be at full HP
		assert.fullHP(battle.p1.active[0]);
		assert.fullHP(battle.p2.active[0]);
	});

	it(`should redirect charging moves if used on the resolution turn`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: "Wynaut", moves: ['sleeptalk'] },
			{ species: "Wynaut", moves: ['solarbeam'] },
		], [
			{ species: "Blissey", moves: ['sleeptalk', 'followme'] },
			{ species: "Accelgor", moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('move sleeptalk, move solarbeam 2', 'move sleeptalk, move sleeptalk');
		battle.makeChoices('move sleeptalk, move solarbeam 2', 'move followme, move sleeptalk');
		assert.false.fullHP(battle.p2.active[0]);
		assert.fullHP(battle.p2.active[1]);
	});

	it(`should not redirect charging moves if used on the charnging turn`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: "Wynaut", moves: ['sleeptalk'] },
			{ species: "Wynaut", moves: ['solarbeam'] },
		], [
			{ species: "Blissey", moves: ['sleeptalk', 'followme'] },
			{ species: "Accelgor", moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('move sleeptalk, move solarbeam 2', 'move followme, move sleeptalk');
		battle.makeChoices('move sleeptalk, move solarbeam 2', 'move sleeptalk, move sleeptalk');
		assert.fullHP(battle.p2.active[0]);
		assert.false.fullHP(battle.p2.active[1]);
	});

	it(`should redirect charging moves that skip the charging turn`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: "Wynaut", moves: ['sleeptalk'] },
			{ species: "Wynaut", ability: 'drought', moves: ['solarbeam'] },
		], [
			{ species: "Blissey", moves: ['sleeptalk', 'followme'] },
			{ species: "Accelgor", moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('move sleeptalk, move solarbeam 2', 'move followme, move sleeptalk');
		assert.false.fullHP(battle.p2.active[0]);
		assert.fullHP(battle.p2.active[1]);
	});
});

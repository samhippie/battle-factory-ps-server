'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Disable', () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should prevent the use of the target's last move`, () => {
		battle = common.createBattle([[
			{ species: "Wynaut", moves: ['disable'] },
		], [
			{ species: "Spearow", moves: ['growl'] },
		]]);

		battle.makeChoices();
		assert.cantMove(() => battle.makeChoices('auto', 'move growl'), "Spearow", 'growl');
	});

	it(`should interrupt consecutively executed moves like Outrage`, () => {
		battle = common.createBattle([[
			{ species: "Wynaut", moves: ['disable'] },
		], [
			{ species: "Spearow", moves: ['outrage', 'sleeptalk'] },
		]]);

		battle.makeChoices();
		assert.cantMove(() => battle.makeChoices('auto', 'move sleeptalk'), "Spearow", 'sleeptalk');
		battle.makeChoices();
		assert.cantMove(() => battle.makeChoices('auto', 'move outrage'));
	});

	it(`should not work successfully against Struggle`, () => {
		battle = common.createBattle([[
			{ species: "Wynaut", moves: ['disable'] },
		], [
			{ species: "Spearow", item: 'assaultvest', moves: ['growl'] },
		]]);

		battle.makeChoices();
		assert.log(battle, '|-fail|p1a: Wynaut', `Disable should have failed vs Struggle`);
	});
});

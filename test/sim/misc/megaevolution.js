'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Mega Evolution', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should overwrite normally immutable abilities', () => {
		battle = common.createBattle([[
			{ species: "Metagross", ability: 'comatose', item: 'metagrossite', moves: ['metalclaw'] },
		], [
			{ species: "Wishiwashi", ability: 'schooling', moves: ['uturn'] },
		]]);
		const megaMon = battle.p1.active[0];
		battle.makeChoices('move metalclaw mega', 'move uturn');
		assert.equal(megaMon.ability, 'toughclaws');
	});

	it('[Hackmons] should be able to override different formes but not same forme', () => {
		battle = common.createBattle([[
			{ species: "Charizard-Mega-Y", item: 'charizarditex', moves: ['protect'] },
		], [
			{ species: "Kangaskhan-Mega", item: 'kangaskhanite', moves: ['protect'] },
		]]);
		assert.equal(battle.p1.active[0].species.name, 'Charizard-Mega-Y');
		assert.throws(() => {
			battle.makeChoices('move protect mega', 'move protect mega');
		});
		battle.makeChoices('move protect mega', 'move protect');
		assert.equal(battle.p1.active[0].species.name, 'Charizard-Mega-X');
	});

	it('should not break priority', () => {
		battle = common.createBattle([[
			{ species: "Metagross", ability: 'quickfeet', item: 'metagrossite', moves: ['protect'] },
		], [
			{ species: "Ninjask", ability: 'quickfeet', moves: ['thunderwave'] },
		]]);
		const megaMon = battle.p1.active[0];
		battle.makeChoices('move protect mega', 'auto');
		assert.equal(megaMon.status, '');
	});
});

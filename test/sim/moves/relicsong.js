'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Relic Song', () => {
	afterEach(() => {
		battle.destroy();
	});

	it('should transform Meloetta into its Pirouette forme', () => {
		battle = common.createBattle([[
			{ species: "Meloetta", ability: 'serenegrace', moves: ['relicsong'] },
		], [
			{ species: "Registeel", ability: 'clearbody', moves: ['rest'] },
		]]);
		battle.makeChoices('move relicsong', 'move rest');
		assert.equal(battle.p1.active[0].species.id, 'meloettapirouette');
	});

	it('should transform Meloetta-Pirouette into its Aria forme', () => {
		battle = common.createBattle([[
			{ species: "Meloetta-Pirouette", ability: 'serenegrace', moves: ['relicsong'] },
		], [
			{ species: "Registeel", ability: 'clearbody', moves: ['rest'] },
		]]);
		battle.makeChoices('move relicsong', 'move rest');
		assert.equal(battle.p1.active[0].species.id, 'meloetta');
	});

	it('should pierce through substitutes', () => {
		battle = common.createBattle([[
			{ species: "Deoxys-Attack", ability: 'victorystar', item: 'laggingtail', moves: ['splash', 'relicsong'] },
		], [
			{ species: "Caterpie", level: 2, ability: 'naturalcure', item: 'focussash', moves: ['substitute', 'rest'] },
		]]);
		battle.makeChoices('move splash', 'move substitute');
		battle.makeChoices('move relicsong', 'move rest');
		assert.equal(battle.p2.active[0].item, '');
	});
});

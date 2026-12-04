'use strict';

const assert = require('./../../assert');
const common = require('./../../common');

let battle;

describe('Curse', () => {
	afterEach(() => {
		battle.destroy();
	});

	it(`should request the Ghost target if the user is a known Ghost`, () => {
		battle = common.createBattle([[
			{ species: 'Gengar', moves: ['curse'] },
		], [
			{ species: 'Caterpie', moves: ['sleeptalk'] },
		]]);
		assert.equal(battle.p1.active[0].getMoveRequestData().moves[0].target, 'normal');
	});

	it(`should request the Ghost target after the user becomes Ghost`, () => {
		battle = common.createBattle([[
			{ species: 'Rapidash', moves: ['curse'] },
		], [
			{ species: 'Trevenant', item: 'laggingtail', moves: ['trickortreat'] },
		]]);
		assert.equal(battle.p1.active[0].getMoveRequestData().moves[0].target, 'self');
		battle.makeChoices();
		assert.equal(battle.p1.active[0].hp, battle.p1.active[0].maxhp);
		assert.equal(battle.p2.active[0].hp, battle.p2.active[0].maxhp);
		assert.equal(battle.p1.active[0].boosts.spe, -1);
		assert.equal(!!battle.p2.active[0].volatiles['curse'], false);
		assert.equal(battle.p1.active[0].getMoveRequestData().moves[0].target, 'normal');
	});

	it(`should not request a target after the user stops being Ghost`, () => {
		battle = common.createBattle([[
			{ species: 'Gengar', moves: ['curse'] },
		], [
			{ species: 'Jellicent', moves: ['soak'] },
		]]);
		assert.equal(battle.p1.active[0].getMoveRequestData().moves[0].target, 'normal');
		battle.makeChoices();
		assert.equal(battle.p1.active[0].hp, Math.ceil(battle.p1.active[0].maxhp / 2));
		assert.equal(battle.p2.active[0].hp, battle.p2.active[0].maxhp - Math.floor(battle.p2.active[0].maxhp / 4));
		assert.equal(battle.p1.active[0].boosts.spe, 0);
		assert.equal(!!battle.p2.active[0].volatiles['curse'], true);
		assert.equal(battle.p1.active[0].getMoveRequestData().moves[0].target, 'self');
	});

	it(`should not request a target if the user is a known non-Ghost`, () => {
		battle = common.createBattle([[
			{ species: 'Blastoise', moves: ['curse'] },
		], [
			{ species: 'Caterpie', moves: ['sleeptalk'] },
		]]);
		assert.equal(battle.p1.active[0].getMoveRequestData().moves[0].target, 'self');
	});

	it(`should not request a target if the user is an unknown non-Ghost`, () => {
		battle = common.createBattle([[
			{ species: 'Blastoise', moves: ['curse', 'reflecttype'] },
		], [
			{ species: 'Zoroark', ability: 'illusion', moves: ['sleeptalk'] },
			{ species: 'Gengar', moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('move reflecttype', 'auto');

		assert.deepEqual(battle.p1.active[0].getTypes(), ["Dark"]); // Copied Zoroark's type instead of Gengar's
		assert.equal(battle.p1.active[0].getMoveRequestData().moves[0].target, 'self');
	});

	it(`should curse a non-Ghost user with Protean`, () => {
		battle = common.createBattle([[
			{ species: 'Greninja', ability: 'protean', moves: ['curse', 'spite'] },
		], [
			{ species: 'Caterpie', moves: ['sleeptalk'] },
		]]);
		const greninja = battle.p1.active[0];
		const caterpie = battle.p2.active[0];
		const curseResidual = Math.floor(greninja.maxhp / 4);
		battle.makeChoices();
		assert.equal(greninja.hp, greninja.maxhp - Math.floor(greninja.maxhp / 2) - curseResidual, `Greninja should have Cursed itself`);
		assert.fullHP(caterpie);

		battle.makeChoices('move spite', 'auto');
		assert.equal(greninja.hp, greninja.maxhp - Math.floor(greninja.maxhp / 2) - curseResidual * 2, `Greninja should have taken Curse damage again`);
		assert.fullHP(caterpie);
	});

	it(`should curse the target if a Ghost user has Protean`, () => {
		battle = common.createBattle([[
			{ species: 'Gengar', ability: 'protean', moves: ['curse'] },
		], [
			{ species: 'Caterpie', moves: ['sleeptalk'] },
		]]);
		const gengar = battle.p1.active[0];
		const caterpie = battle.p2.active[0];
		const curseResidual = Math.floor(caterpie.maxhp / 4);
		battle.makeChoices();
		assert.equal(gengar.hp, gengar.maxhp - Math.floor(gengar.maxhp / 2));
		assert.equal(caterpie.hp, caterpie.maxhp - curseResidual);

		battle.makeChoices();
		assert.equal(gengar.hp, gengar.maxhp - Math.floor(gengar.maxhp / 2));
		assert.equal(caterpie.hp, caterpie.maxhp - curseResidual * 2);
	});

	it(`should target either random opponent if the target is an ally`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: 'Wynaut', moves: ['sleeptalk'] },
			{ species: 'Gengar', moves: ['curse'] },
		], [
			{ species: 'Caterpie', moves: ['sleeptalk'] },
			{ species: 'Metapod', moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('move sleeptalk, move curse -1', 'auto');

		const wynaut = battle.p1.active[0];
		const caterpie = battle.p2.active[0];
		const metapod = battle.p2.active[1];
		assert.fullHP(wynaut);
		assert(caterpie.maxhp !== caterpie.hp || metapod.maxhp !== metapod.hp, `Either Caterpie or Metapod should have lost HP from Curse`);
	});

	it(`should target a random opponent if the target is a semi-invulnerable ally`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: 'Deoxys', moves: ['fly'] },
			{ species: 'Gengar', moves: ['curse'] },
		], [
			{ species: 'Caterpie', moves: ['sleeptalk'] },
			{ species: 'Metapod', moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('move fly 1, move curse -1', 'auto');
		assert.fullHP(battle.p1.active[0]);
		assert(battle.p2.active[0].maxhp !== battle.p2.active[0].hp || battle.p2.active[1].maxhp !== battle.p2.active[1].hp);
	});

	it(`should boost its stats if a Ghost user has Protean and was hit by Electrify`, () => {
		battle = common.createBattle([[
			{ species: 'Gengar', ability: 'protean', moves: ['curse'] },
		], [
			{ species: 'Aerodactyl', moves: ['electrify'] },
		]]);
		const gengar = battle.p1.active[0];
		const aerodactyl = battle.p2.active[0];
		battle.makeChoices();
		assert.fullHP(gengar);
		assert.equal(gengar.boosts.atk, 1);
		assert.fullHP(aerodactyl);
	});

	it(`should target a random opponent if the target is an ally that uses Ally Switch`, () => {
		battle = common.createBattle({ gameType: 'doubles' }, [[
			{ species: 'Wynaut', moves: ['allyswitch'] },
			{ species: 'Gengar', moves: ['curse'] },
		], [
			{ species: 'Caterpie', moves: ['sleeptalk'] },
			{ species: 'Metapod', moves: ['sleeptalk'] },
		]]);
		battle.makeChoices('move allyswitch, move curse -1', 'auto');
		assert.fullHP(battle.p1.active[1]);
		assert(battle.p2.active[0].maxhp !== battle.p2.active[0].hp || battle.p2.active[1].maxhp !== battle.p2.active[1].hp);
	});
});

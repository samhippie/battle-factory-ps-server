'use strict';

const assert = require('./../assert');

describe('Mod loader', () => {
});

describe('Dex#getEffect', () => {
	it('returns the same object for the same id', () => {
		assert.equal(Dex.conditions.get('Stealth Rock'), Dex.conditions.get('stealthrock'));
		assert.notEqual(Dex.conditions.get('move: Stealth Rock'), Dex.conditions.get('stealthrock'));
	});

	it('does not return elements from the Object prototype', () => {
		assert.false(Dex.conditions.get('constructor').exists);
	});
});

describe('Dex#getSpecies', () => {
	it('should handle cosmetic Flabébé formes', () => {
		assert.equal(Dex.species.get('Flabébé-yellow').name, 'Flabébé-Yellow');
	});

	it('should handle Rockruff-Dusk', () => {
		assert.equal(Dex.species.get('rockruffdusk').name, 'Rockruff-Dusk');
	});
});

describe('Dex#getItem', () => {
	it('should only assign Plate Fling power to held Plates', () => {
		assert.equal(Dex.items.get('Flame Plate').fling.basePower, 90);
		assert.equal(Dex.items.get('Blank Plate').fling, undefined);
		assert.equal(Dex.items.get('Legend Plate').fling, undefined);
		assert.equal(Dex.items.get('Firium Z').fling, undefined);
	});
});

describe('DexText#get', () => {
	it(`should return the entire text entry`, () => {
		assert.equal(
			Dex.text.get(Dex.moves.get('Absorb')).gen4.desc,
			'The user recovers 1/2 the HP lost by the target, rounded down. If Big Root is held by the user, ' +
			'the HP recovered is 1.3× normal, rounded down.'
		);
	});

	it(`should fall back to English text data`, () => {
		const move = Dex.moves.get('Tackle');
		const englishText = Dex.text.get(move, 'en');
		assert.deepEqual(Dex.text.get(move, 'en-afd'), englishText);
		assert.deepEqual(Dex.text.get(move), englishText);
		assert.deepEqual(Dex.loadTextData('en-afd').Moves.tackle, Dex.loadTextData('en').Moves.tackle);
	});

	it(`should keep long and short description fallbacks separate`, () => {
		const text = Dex.text.get(Dex.moves.get('Close Combat'), 'ja');
		assert.notEqual(text.desc, text.shortDesc);
	});
});

describe('Dex#isTagged', () => {
	it(`should check species, move, and generic tags`, () => {
		assert(Dex.isTagged(Dex.species.get('Mew'), 'Mythical'));
		assert(Dex.isTagged(Dex.species.get('Charizard-Gmax'), 'Gigantamax'));
		assert(Dex.isTagged(Dex.moves.get('Tackle'), 'Contact'));
		assert(Dex.isTagged(Dex.moves.get('Shadow Strike'), 'CAP'));
		assert(Dex.isTagged(Dex.moves.get('Light of Ruin'), 'Past Unobtainable'));
		assert(Dex.isTagged(Dex.items.get('Berserk Gene'), 'True Past'));

		assert.false(Dex.isTagged(Dex.species.get('Charizard'), 'Gigantamax'));
		assert.false(Dex.isTagged(Dex.moves.get('Confusion'), 'Contact'));
		assert.false(Dex.isTagged(Dex.abilities.get('Pressure'), 'Mythical'));
		assert.false(Dex.isTagged(Dex.species.get('Pikachu'), 'definitely not a real tag'));
	});
});

describe('DexTypes#isName', () => {
	it('should return true for valid type names', () => {
		assert.equal(Dex.types.isName('Fire'), true);
		assert.equal(Dex.types.isName('Water'), true);
		assert.equal(Dex.types.isName('Psychic'), true);
		assert.equal(Dex.types.isName('Fighting'), true);
		assert.equal(Dex.types.isName('Normal'), true);
	});

	it('should return false for invalid type names', () => {
		assert.equal(Dex.types.isName('fire'), false);
		assert.equal(Dex.types.isName('FIRE'), false);
		assert.equal(Dex.types.isName('Unknown'), false);
		assert.equal(Dex.types.isName(''), false);
	});

	it('should return false for null and undefined', () => {
		assert.equal(Dex.types.isName(undefined), false);
		assert.equal(Dex.types.isName(null), false);
	});
});

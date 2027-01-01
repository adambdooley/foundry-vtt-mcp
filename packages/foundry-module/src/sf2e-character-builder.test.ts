import { describe, expect, it } from 'vitest';
import {
  assignBoosts,
  choiceFlag,
  dromedary,
  sluggify,
  testFilter,
  testPredicate,
} from './sf2e-character-builder.js';

describe('sluggify', () => {
  it('matches PF2e slugs for names with apostrophes and punctuation', () => {
    expect(sluggify("Meyel's Chosen Pahtra")).toBe('meyels-chosen-pahtra');
    expect(sluggify('Battery (Commercial)')).toBe('battery-commercial');
  });
});

describe('assignBoosts', () => {
  it('fills restricted slots first and leaves fixed slots to the system', () => {
    const background = {
      '0': { value: ['con', 'wis'] },
      '1': { value: ['str', 'dex', 'con', 'int', 'wis', 'cha'] },
    };
    // "int" would fit the free slot only; "wis" must go to the restricted one.
    expect(assignBoosts(background, ['int', 'wis'])).toEqual({
      selected: { '0': 'wis', '1': 'int' },
      leftover: [],
      unfilled: [],
    });

    const ancestry = {
      '0': { value: ['cha'] },
      '1': { value: ['dex'] },
      '2': { value: ['str', 'dex', 'con', 'int', 'wis', 'cha'] },
    };
    expect(assignBoosts(ancestry, ['wis'])).toEqual({
      selected: { '2': 'wis' },
      leftover: [],
      unfilled: [],
    });
  });

  it('returns the picks no slot took and the open slots no pick fitted', () => {
    expect(assignBoosts({ '0': { value: ['con', 'wis'] } }, ['str'])).toEqual({
      selected: {},
      leftover: ['str'],
      unfilled: ['0'],
    });
    const pahtra = {
      '0': { value: ['cha'] },
      '1': { value: ['dex'] },
      '2': { value: ['str', 'dex', 'con', 'int', 'wis', 'cha'] },
    };
    expect(assignBoosts(pahtra, ['cha', 'str', 'int'])).toEqual({
      selected: { '2': 'cha' },
      leftover: ['str', 'int'],
      unfilled: [],
    });
    expect(assignBoosts(pahtra, [])).toEqual({ selected: {}, leftover: [], unfilled: ['2'] });
  });
});

describe('choiceFlag', () => {
  it("uses the rule's flag, else the item's slug in camel case, as the system does", () => {
    expect(choiceFlag({ flag: 'bonusFeat' }, { system: { slug: 'sniper' } })).toBe('bonusFeat');
    expect(choiceFlag({ flag: 'off-the-grid-owner' }, {})).toBe('off-the-grid-owner');
    expect(choiceFlag({}, { system: { slug: 'terrain-stalker' }, name: 'Terrain Stalker' })).toBe(
      'terrainStalker'
    );
    expect(choiceFlag({}, { system: { slug: null }, name: "Operative's Edge" })).toBe(
      'operativesEdge'
    );
    expect(choiceFlag({ slug: 'second-choice' }, { system: { slug: 'x' } })).toBe('secondChoice');
  });

  it('dromedary matches the system for mixed case and separators', () => {
    expect(dromedary('Ancestral Paragon')).toBe('ancestralParagon');
    // The system drops underscores before it splits words, so they do not start one.
    expect(dromedary('foo_bar-baz')).toBe('foobarBaz');
    expect(dromedary("Meyel's Chosen")).toBe('meyelsChosen');
  });
});

describe('testFilter', () => {
  const feat = {
    type: 'feat',
    system: {
      slug: 'experienced-smuggler',
      category: 'skill',
      level: { value: 1 },
      traits: { value: ['general', 'skill'], otherTags: [] },
    },
  };

  it('checks the statements it can tell offline', () => {
    expect(testFilter('item:category:skill', feat)).toBe(true);
    expect(testFilter('item:category:class', feat)).toBe(false);
    expect(testFilter('item:level:1', feat)).toBe(true);
    expect(testFilter('item:trait:skill', feat)).toBe(true);
    expect(testFilter('item:tag:operative-specialization', feat)).toBe(false);
    expect(testFilter({ not: 'item:trait:lineage' }, feat)).toBe(true);
    expect(testFilter({ or: ['item:trait:ancestry', 'item:trait:general'] }, feat)).toBe(true);
  });

  it('checks item level comparisons and the whole filter list', () => {
    expect(testFilter({ lte: ['item:level', 1] }, feat)).toBe(true);
    expect(testFilter({ gte: ['item:level', 2] }, feat)).toBe(false);
    expect(testFilter({ gt: ['item:level', 0] }, feat)).toBe(true);
    expect(testFilter(['item:category:skill', { lte: ['item:level', 0] }], feat)).toBe(false);
    expect(testFilter({ nor: ['item:trait:ancestry', 'item:trait:lineage'] }, feat)).toBe(true);
    expect(testFilter({ nand: ['item:trait:general', 'item:trait:skill'] }, feat)).toBe(false);
  });

  it('leaves the rest to the system', () => {
    expect(testFilter('item:trait:{actor|system.details.ancestry.trait}', feat)).toBeUndefined();
    expect(testFilter({ lte: ['self:level', 1] }, feat)).toBeUndefined();
    expect(testFilter('feat:assurance', feat)).toBeUndefined();
    expect(
      testFilter({ or: ['item:trait:ancestry', 'item:trait:{actor|x}'] }, feat)
    ).toBeUndefined();
    expect(
      testFilter(['item:category:skill', 'self:skill:diplomacy:rank:1'], feat)
    ).toBeUndefined();
  });
});

describe('testPredicate', () => {
  it('knows the class before the actor exists, and nothing else', () => {
    expect(testPredicate(['class:operative'], 'operative')).toBe(true);
    expect(testPredicate(['class:operative'], 'envoy')).toBe(false);
    expect(testPredicate([{ not: 'class:operative' }], 'envoy')).toBe(true);
    expect(testPredicate([{ or: ['class:envoy', 'class:soldier'] }], 'soldier')).toBe(true);
    expect(testPredicate([{ lte: ['skill:diplomacy:rank', 0] }], 'envoy')).toBeUndefined();
    expect(
      testPredicate(['class:operative', 'feat:sniper-dedication'], 'operative')
    ).toBeUndefined();
    expect(testPredicate(['class:operative', 'feat:x'], 'envoy')).toBe(false);
  });
});

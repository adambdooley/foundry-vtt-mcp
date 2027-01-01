/**
 * Sf2eCharacterBuilder against real sf2e compendium documents.
 *
 * Every fixture plan (fixtures/sf2e-plan-*.json: a level 4 envoy, mystic, operative and
 * soldier modelled on played characters, and hand-made plans for the other classes at
 * levels 1, 5, 12 and 20) is built through the real builder into a fake world that serves
 * the documents those plans use, extracted from the sf2e 1.7.2 packs
 * (fixtures/sf2e-compendium.json), and creates items the way the system does: ABC items
 * grant their features, GrantItem rules create their items with preselected answers, and
 * a question without a usable answer would open a dialog (recorded in world.dialogs).
 */

import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Sf2eCharacterBuilder,
  Sf2eIncompletePlanError,
  type Sf2eBuildPlan,
  type Sf2eBuildReport,
} from './sf2e-character-builder.js';
import {
  FakeSf2eWorld,
  SF2E_SKILLS,
  clone,
  type CompendiumFixture,
  type FakeWorldOptions,
} from './sf2e-fake-world.test.helpers.js';

const COMPENDIUM: CompendiumFixture = JSON.parse(
  readFileSync(new URL('./fixtures/sf2e-compendium.json', import.meta.url), 'utf8')
);

function fixturePlan(name: string): Sf2eBuildPlan {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/sf2e-plan-${name}.json`, import.meta.url), 'utf8')
  );
}

/** A level 1 plan for the focused tests, on documents that are in the fixture. */
function smallPlan(overrides: Partial<Sf2eBuildPlan> = {}): Sf2eBuildPlan {
  return {
    name: 'Probe',
    level: 1,
    ancestry: 'vesk',
    heritage: 'briskwander-vesk',
    background: 'trooper',
    class: 'soldier',
    choices: { 'soldier-fighting-style': { fightingStyle: 'armor-storm' } },
    boosts: {
      ancestry: ['wis'],
      background: ['str', 'con'],
      levels: { '1': ['str', 'dex', 'con', 'wis'] },
    },
    skillSteps: {},
    loreSteps: {},
    feats: SMALL_FEATS,
    spells: [],
    items: [],
    ...overrides,
  };
}

/** The problem the builder reports for an empty feat slot. */
const emptySlot = (group: string, level: number) =>
  `the ${group} feat slot at level ${level} is empty (feats: { "slug": ..., "group": ` +
  `"${group}", "level": ${level} }, or openSlots: { "group": "${group}", "level": ${level} } ` +
  'to leave it to the player)';

/** The feats that fill a level 1 vesk soldier's slots. */
const SMALL_FEATS: Sf2eBuildPlan['feats'] = [
  { slug: 'fearless', group: 'ancestry', level: 1 },
  { slug: 'quick-swap', group: 'class', level: 1 },
];

/** Human witchwarper with an Advocate background and a Versatile Human heritage. */
function witchwarperPlan(overrides: Partial<Sf2eBuildPlan> = {}): Sf2eBuildPlan {
  return smallPlan({
    ancestry: 'human',
    heritage: 'versatile-human',
    background: 'advocate',
    class: 'witchwarper',
    keyAttribute: 'int',
    boosts: {
      ancestry: ['int', 'cha'],
      background: ['cha', 'int'],
      levels: { '1': ['str', 'dex', 'con', 'int'] },
    },
    choices: {
      'versatile-human': { versatileHeritage: 'fleet' },
      advocate: { advocate: 'diplomacy' },
      paradox: { paradox: 'precog' },
      anchor: { anchor: 'focal-point' },
    },
    feats: [{ slug: 'cooperative-nature', group: 'ancestry', level: 1 }],
    spellcasting: {
      witchwarper: {
        name: 'Occult Spontaneous Spells',
        tradition: 'occult',
        type: 'spontaneous',
        attribute: 'int',
        slots: { '1': 3 },
      },
    },
    ...overrides,
  });
}

interface Run {
  world: FakeSf2eWorld;
  actor: any;
  report: Sf2eBuildReport;
}

async function build(
  plan: Sf2eBuildPlan,
  opts: { world?: FakeWorldOptions; compendium?: CompendiumFixture; actor?: any } = {}
): Promise<Run> {
  const world = new FakeSf2eWorld(opts.compendium ?? COMPENDIUM, opts.world);
  world.install();
  const actor = opts.actor?.(world) ?? world.createActor({ name: 'Blank' });
  const report = await new Sf2eCharacterBuilder(plan, { dryRun: false }).build(actor);
  return { world, actor, report };
}

async function dryRun(plan: Sf2eBuildPlan, compendium = COMPENDIUM): Promise<Sf2eBuildReport> {
  const world = new FakeSf2eWorld(compendium);
  world.install();
  return new Sf2eCharacterBuilder(plan, { dryRun: true }).build(null);
}

/** Build that must be refused: returns the error and the untouched actor. */
async function refused(plan: Sf2eBuildPlan): Promise<{ error: any; actor: any }> {
  const world = new FakeSf2eWorld(COMPENDIUM);
  world.install();
  const actor = world.createActor({ name: 'Blank' });
  const error = await new Sf2eCharacterBuilder(plan, { dryRun: false }).build(actor).catch(e => e);
  return { error, actor };
}

const ofSlug = (actor: any, slug: string) => actor.items.filter((i: any) => i.slug === slug);
const one = (actor: any, slug: string) => {
  const found = ofSlug(actor, slug);
  expect(found, `exactly one ${slug}`).toHaveLength(1);
  return found[0];
};
const choiceRule = (item: any, flag?: string) =>
  item.system.rules.find((r: any) => r.key === 'ChoiceSet' && (!flag || r.flag === flag));
const grantedBy = (item: any) => item.flags?.sf2e?.grantedBy?.id;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Every fixture plan: the four modelled on played characters and the hand-made ones. */
const FIXTURE_PLANS = readdirSync(new URL('./fixtures/', import.meta.url))
  .map(f => /^sf2e-plan-(.+)\.json$/.exec(f)?.[1])
  .filter((n): n is string => !!n)
  .sort();

it('covers every class of the system with a fixture plan', () => {
  expect(FIXTURE_PLANS.map(n => fixturePlan(n).class).sort()).toEqual([
    'envoy',
    'mechanic',
    'mystic',
    'operative',
    'solarian',
    'soldier',
    'technomancer',
    'witchwarper',
  ]);
});

describe.each(FIXTURE_PLANS)('the %s plan', name => {
  it('builds completely: nothing unresolved, unanswered, prompted or skipped', async () => {
    const plan = fixturePlan(name);
    const { world, actor, report } = await build(plan);

    expect(report.ok).toBe(true);
    expect(report.problems).toEqual([]);
    expect(report.unresolved).toEqual([]);
    expect(report.needsManualChoice).toEqual([]);
    expect(world.dialogs).toEqual([]);
    expect(world.missingGrants).toEqual([]);
    expect(report.actor).toEqual({ id: actor.id, name: plan.name });

    // One of each ABC item, the class's grant list put back after creation.
    for (const kind of ['ancestry', 'heritage', 'background', 'class'] as const) {
      const items = actor.items.filter((i: any) => i.type === kind);
      expect(items.map((i: any) => i.slug)).toEqual([plan[kind]]);
    }
    const cls = actor.class;
    const classDoc = world.doc(cls._stats.compendiumSource);
    expect(cls.system.items).toEqual(classDoc.system.items);

    // Every class feature up to the plan's level, once, in the class's slot list; none
    // above it.
    for (const grant of Object.values<any>(classDoc.system.items)) {
      const features = actor.items.filter((i: any) => i.sourceId === grant.uuid);
      if ((grant.level ?? 1) > plan.level) {
        expect(features, `${grant.name} (level ${grant.level})`).toHaveLength(0);
        continue;
      }
      expect(features, grant.name).toHaveLength(1);
      expect(features[0].system.location).toBe(cls.id);
    }

    // Every feat slot the class gives up to the level holds exactly one feat.
    for (const [group, key] of [
      ['ancestry', 'ancestryFeatLevels'],
      ['class', 'classFeatLevels'],
      ['skill', 'skillFeatLevels'],
      ['general', 'generalFeatLevels'],
    ]) {
      for (const level of classDoc.system[key].value.filter((l: number) => l <= plan.level)) {
        const inSlot = actor.items.filter((i: any) => i.system?.location === `${group}-${level}`);
        expect(inSlot, `${group}-${level}`).toHaveLength(1);
      }
    }
    // Boosts at every boost level reached, four each.
    for (const level of ['1', '5', '10', '15', '20'].filter(l => Number(l) <= plan.level)) {
      expect(new Set(plan.boosts.levels[level]).size, `boosts at ${level}`).toBe(4);
    }

    // Spellcasting entries as the plan declares them: kind, tradition, attribute, rank,
    // slots, prepared slots; every spell in its entry, signature spells marked.
    const entries = actor.items.filter((i: any) => i.type === 'spellcastingEntry');
    expect(entries.map((e: any) => e.name).sort()).toEqual(
      Object.values(plan.spellcasting ?? {})
        .map(d => d.name)
        .sort()
    );
    for (const [key, def] of Object.entries(plan.spellcasting ?? {})) {
      const entry = entries.find((e: any) => e.name === def.name);
      expect(entry.system.prepared.value, key).toBe(def.type);
      expect(entry.system.tradition.value, key).toBe(def.tradition);
      expect(entry.system.ability.value, key).toBe(def.attribute);
      expect(entry.system.proficiency.value, key).toBe(def.proficiency ?? 1);
      for (const [rank, n] of Object.entries(def.slots ?? {})) {
        expect(entry.system.slots[`slot${rank}`], `${key} slot${rank}`).toMatchObject({
          max: n,
          value: n,
        });
        if (def.type === 'prepared') {
          const ids = entry.system.slots[`slot${rank}`].prepared.map((p: any) => p.id);
          const slugs = ids.map((id: string) => actor.items.get(id)?.slug);
          expect(slugs, `${key} prepared ${rank}`).toEqual(def.prepared![rank]);
        }
      }
      const spells = actor.items.filter(
        (i: any) => i.type === 'spell' && i.system.location.value === entry.id
      );
      const planned = plan.spells.filter(sp => sp.entry === key);
      expect(spells.map((sp: any) => sp.slug).sort(), key).toEqual(
        planned.map(sp => sp.slug).sort()
      );
      expect(
        spells
          .filter((sp: any) => sp.system.location.signature)
          .map((sp: any) => sp.slug)
          .sort(),
        `${key} signature spells`
      ).toEqual(
        planned
          .filter(sp => sp.signature)
          .map(sp => sp.slug)
          .sort()
      );
    }

    // Every feat, spell and item the plan names is on the sheet: feats once (added or
    // granted by an answer), items as often as the plan lists them.
    const resolved = (kind: string) => report.resolved.filter(r => r.kind === kind);
    for (const feat of resolved('feat')) {
      expect(
        actor.items.filter((i: any) => i.sourceId === feat.uuid),
        feat.name
      ).toHaveLength(1);
    }
    for (const spell of resolved('spell')) {
      expect(
        actor.items.some((i: any) => i.sourceId === spell.uuid),
        spell.name
      ).toBe(true);
    }
    // Items as often as the plan lists them; upgrades installed in their item only.
    const itemCounts = new Map<string, number>();
    for (const item of plan.items) itemCounts.set(item.slug, (itemCounts.get(item.slug) ?? 0) + 1);
    for (const [slug, count] of itemCounts) {
      expect(ofSlug(actor, slug), slug).toHaveLength(count);
    }
    for (const item of plan.items.filter(i => i.upgrades?.length)) {
      const parent = ofSlug(actor, item.slug).find(
        (i: any) => (i.system.subitems ?? []).length > 0
      );
      expect(
        parent.system.subitems.map((u: any) => u.system.slug),
        `${item.slug} upgrades`
      ).toEqual(item.upgrades);
      for (const slug of item.upgrades!) {
        if (!itemCounts.has(slug)) expect(ofSlug(actor, slug), slug).toHaveLength(0);
      }
    }
    for (const custom of plan.customItems ?? []) {
      expect(actor.items.some((i: any) => i.name === custom.name)).toBe(true);
    }

    // Feats in their slots.
    for (const feat of plan.feats.filter(f => f.group && f.level)) {
      const uuid = report.resolved.find(r => r.kind === 'feat' && r.slug === feat.slug)!.uuid;
      const item = actor.items.find((i: any) => i.sourceId === uuid);
      expect(item.system.location, feat.slug).toBe(`${feat.group}-${feat.level}`);
    }

    // Data: level, skills (every other skill untrained), boosts at every boost level.
    expect(actor.name).toBe(plan.name);
    expect(actor.system.details.level.value).toBe(plan.level);
    for (const skill of SF2E_SKILLS) {
      expect(actor.system.skills[skill].rank, skill).toBe(plan.skillSteps[skill] ?? 0);
    }
    expect(actor.system.build.attributes.boosts).toEqual(
      Object.fromEntries(['1', '5', '10', '15', '20'].map(l => [l, plan.boosts.levels[l] ?? []]))
    );
    expect(actor.currency.credits).toBe(plan.credits);
  });
});

describe('class-specific results of the real plans', () => {
  it("operative: the specialization, the specialization's own choices and their grants", async () => {
    const { world, actor, report } = await build(fixturePlan('operative'));
    const uuid = (pack: string, slug: string) => world.uuidOf(`sf2e.${pack}`, slug);

    const spec = one(actor, 'operatives-specialization');
    expect(choiceRule(spec).selection).toBe(uuid('class-features', 'sniper'));
    const sniper = one(actor, 'sniper');
    expect(grantedBy(sniper)).toBe(spec.id);
    expect(sniper.flags.sf2e.rulesSelections).toEqual({
      feat: uuid('feats', 'experienced-smuggler'),
      bonusFeat: uuid('feats', 'keep-them-in-your-sights'),
    });
    expect(grantedBy(one(actor, 'experienced-smuggler'))).toBe(sniper.id);
    expect(grantedBy(one(actor, 'keep-them-in-your-sights'))).toBe(sniper.id);
    expect(ofSlug(actor, 'scope-sight')).toHaveLength(0);

    const paragon = one(actor, 'ancestral-paragon');
    expect(paragon.system.location).toBe('general-3');
    expect(choiceRule(paragon).selection).toBe(uuid('feats', 'internal-compartment'));
    expect(grantedBy(one(actor, 'internal-compartment'))).toBe(paragon.id);
    expect(choiceRule(one(actor, 'terrain-stalker')).selection).toBe('rubble');
    expect(actor.class.system.keyAbility.selected).toBe('dex');

    expect(report.notes).toEqual(
      expect.arrayContaining([
        'Experienced Smuggler: the character already has it, not added again',
        'Internal Compartment: the character already has it, not added again',
      ])
    );
  });

  it('envoy: class skill, leadership style, Predatory, and the boosts as the plan has them', async () => {
    const { actor, report } = await build(fixturePlan('envoy'));

    expect(choiceRule(actor.class, 'skill').selection).toBe('diplomacy');
    const style = one(actor, 'leadership-style');
    expect(grantedBy(one(actor, 'from-the-front'))).toBe(style.id);
    expect(choiceRule(one(actor, 'predatory')).selection).toBe('claw');
    const lore = actor.items.find((i: any) => i.type === 'lore' && i.name === 'Pahtra Lore');
    expect(lore.system.proficient.value).toBe(2);

    // The plan takes the alternate ancestry boosts: two free boosts (cha, str) instead of
    // Pahtra's fixed dex and cha, its free boost and its flaw. With the
    // background's cha and dex, the class's cha and level 1's cha, int, str, dex, that is
    // CHA +4, STR +2, DEX +2, INT +1, CON 0, WIS 0.
    const ancestry = actor.items.find((i: any) => i.type === 'ancestry');
    expect(ancestry.system.alternateAncestryBoosts).toEqual(['cha', 'str']);
    expect(Object.values<any>(ancestry.system.boosts).map(b => b.selected ?? null)).toEqual(
      Object.values<any>(ancestry.system.boosts).map(() => null)
    );
    const background = actor.items.find((i: any) => i.type === 'background');
    expect(Object.values<any>(background.system.boosts).map(b => b.selected)).toEqual([
      'cha',
      'dex',
    ]);
    expect(actor.class.system.keyAbility.selected).toBe('cha');
    expect(actor.system.build.attributes.boosts['1']).toEqual(['cha', 'int', 'str', 'dex']);
    expect(report.notes.filter(n => /boost/i.test(n))).toEqual([]);
    expect(actor.system.resources.heroPoints.value).toBe(1);
  });

  it('mystic: connection, the entries and spells the plan declares', async () => {
    const plan = fixturePlan('mystic');
    const { actor } = await build(plan);

    expect(grantedBy(one(actor, 'healing'))).toBe(one(actor, 'connection').id);
    const entries = actor.items.filter((i: any) => i.type === 'spellcastingEntry');
    const main = entries.find((e: any) => e.system.prepared.value === 'spontaneous');
    const focus = entries.find((e: any) => e.system.prepared.value === 'focus');
    expect(entries.map((e: any) => e.name).sort()).toEqual([
      'Divine Focus Spells',
      'Divine Spontaneous Spells',
    ]);
    expect(main.system.tradition.value).toBe('divine');
    expect(main.system.ability.value).toBe('wis');
    expect(main.system.slots).toEqual({
      slot1: { max: 4, value: 4 },
      slot2: { max: 4, value: 4 },
    });
    const spells = actor.items.filter((i: any) => i.type === 'spell');
    const inMain = spells.filter((s: any) => s.system.location.value === main.id);
    // The plan's 15 repertoire spells, connection spells included.
    expect(inMain).toHaveLength(15);
    for (const slug of ['reorient', 'stumble', 'stabilize', 'false-vitality']) {
      expect(one(actor, slug).system.location.value).toBe(main.id);
    }
    // Heal twice, at rank 1 and heightened to 2, as the plan lists it.
    const heals = ofSlug(actor, 'heal').map((s: any) => s.system.location.heightenedLevel ?? 1);
    expect(heals.sort()).toEqual([1, 2]);
    expect(one(actor, 'infusion').system.location.value).toBe(focus.id);
    expect(actor.system.resources.focus.value).toBe(1);
  });

  it('mystic: nothing is added from item descriptions, only what the plan states', async () => {
    const plan = fixturePlan('mystic');
    plan.spells = plan.spells.filter(
      s => !['stabilize', 'false-vitality', 'infusion'].includes(s.slug) && s.rank !== 1
    );
    delete plan.spellcasting!.focus;
    const { actor, report } = await build(plan);
    expect(report.problems).toEqual([]);
    // The Healing connection's text lists Stabilize, Heal, False Vitality and Infusion.
    for (const slug of ['stabilize', 'false-vitality', 'infusion']) {
      expect(ofSlug(actor, slug), slug).toHaveLength(0);
    }
    expect(ofSlug(actor, 'heal').map((s: any) => s.system.location.heightenedLevel)).toEqual([2]);
    expect(actor.items.filter((i: any) => i.type === 'spellcastingEntry')).toHaveLength(1);
  });

  it('spells in two entries go in the two entries the plan declares', async () => {
    const plan = smallPlan({
      spellcasting: {
        innate: {
          name: 'Vesk Innate Spells',
          tradition: 'primal',
          type: 'innate',
          attribute: 'cha',
        },
        prepared: {
          name: 'Primal Prepared Spells',
          tradition: 'primal',
          type: 'prepared',
          attribute: 'wis',
          slots: { '1': 2 },
          prepared: { '1': ['heal', 'heal'] },
        },
      },
      spells: [
        { slug: 'stabilize', rank: 0, entry: 'innate' },
        { slug: 'heal', rank: 1, entry: 'prepared' },
      ],
    });
    const { actor, report } = await build(plan);
    expect(report.problems).toEqual([]);
    const entries = actor.items.filter((i: any) => i.type === 'spellcastingEntry');
    expect(
      entries.map((e: any) => [e.name, e.system.prepared.value, e.system.ability.value])
    ).toEqual([
      ['Vesk Innate Spells', 'innate', 'cha'],
      ['Primal Prepared Spells', 'prepared', 'wis'],
    ]);
    expect(one(actor, 'stabilize').system.location.value).toBe(entries[0].id);
    const heal = one(actor, 'heal');
    expect(heal.system.location.value).toBe(entries[1].id);
    // Both rank 1 slots prepared with Heal.
    expect(entries[1].system.slots).toEqual({
      slot1: {
        max: 2,
        value: 2,
        prepared: [
          { id: heal.id, expended: false },
          { id: heal.id, expended: false },
        ],
      },
    });
  });

  it('soldier: fighting style, the background grant, equipment carried as planned', async () => {
    const { actor } = await build(fixturePlan('soldier'));

    expect(grantedBy(one(actor, 'armor-storm'))).toBe(one(actor, 'soldier-fighting-style').id);
    const trooper = actor.items.find((i: any) => i.type === 'background');
    expect(grantedBy(one(actor, 'barricade'))).toBe(trooper.id);
    const armor = one(actor, 'veskarium-imperial-plate');
    expect(armor.system.equipped).toMatchObject({ carryType: 'worn', inSlot: true });
    expect(armor.system.grade).toBe('tactical');
    const doshko = one(actor, 'plasma-doshko');
    expect(doshko.system.equipped).toMatchObject({ carryType: 'held', handsHeld: 2 });
  });
});

describe('a plan that would leave the character incomplete is refused before any change', () => {
  it('a misspelled class', async () => {
    const plan = smallPlan({ class: 'soldiar' });
    const report = await dryRun(plan);
    expect(report.ok).toBe(false);
    expect(report.unresolved).toEqual([{ kind: 'class', slug: 'soldiar' }]);
    expect(report.problems).toEqual(['class "soldiar" matches nothing in the compendiums']);

    const { error, actor } = await refused(plan);
    expect(error).toBeInstanceOf(Sf2eIncompletePlanError);
    expect(error.problems).toEqual(report.problems);
    expect(actor.update).not.toHaveBeenCalled();
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it('a misspelled feat, item or spell, and an unknown skill', async () => {
    const plan = smallPlan({
      feats: [...SMALL_FEATS, { slug: 'toughnes', group: 'general', level: 1 }],
      items: [{ slug: 'laser-pistl', quantity: 1, equipped: false, held: null, grade: null }],
      skillSteps: { athletics: 1, basketweaving: 1 },
    });
    const report = await dryRun(plan);
    expect(report.problems).toEqual([
      'skill "basketweaving" is not a skill of this system (lores go in loreSteps)',
      'feat "toughnes" matches nothing in the compendiums',
      'item "laser-pistl" matches nothing in the compendiums',
    ]);
    expect(report.unresolved).toContainEqual({ kind: 'skill', slug: 'basketweaving' });
    const { error, actor } = await refused(plan);
    expect(error.problems).toEqual(report.problems);
    expect(actor.update).not.toHaveBeenCalled();
  });

  it('a feat group that is not a slot group, and a group without a level', async () => {
    const report = await dryRun(
      smallPlan({
        feats: [
          { slug: 'fleet', group: 'wizardry', level: 1 },
          { slug: 'fearless', group: 'ancestry', level: null },
          { slug: 'quick-swap', group: 'class', level: 1 },
        ],
      })
    );
    expect(report.problems).toEqual([
      'feat "fleet": group "wizardry" is not one of ancestry, class, skill, general, archetype',
      'feat "fearless": a feat in the ancestry group needs its level',
      emptySlot('ancestry', 1),
    ]);
  });

  it('a spell whose entry the plan does not declare', async () => {
    const report = await dryRun(smallPlan({ spells: [{ slug: 'heal', rank: 1, entry: 'main' }] }));
    expect(report.problems).toEqual(['spell "heal": entry "main" is not in spellcasting']);
  });

  it('boosts at a level the system has no boosts for, or above the character', async () => {
    const report = await dryRun(
      smallPlan({
        boosts: { ...smallPlan().boosts, levels: { '3': ['str'], '5': ['dex'] } },
      })
    );
    expect(report.problems).toEqual([
      'boosts.levels.3: characters get boosts at 1, 5, 10, 15, 20',
      'boosts.levels.5: the character is only level 1',
      'boosts.levels.1: needs four different attributes (has none)',
    ]);
  });

  it('incomplete boosts: open slots without a pick, the same attribute twice', async () => {
    const report = await dryRun(
      smallPlan({
        boosts: {
          ancestry: [],
          background: ['con', 'con'],
          levels: { '1': ['str', 'str', 'dex', 'con'] },
        },
      })
    );
    expect(report.problems).toEqual([
      'boosts.levels.1: needs four different attributes (has str, str, dex, con)',
      "Ancestry boosts: Vesk's free boost (str, dex, con, int, wis, cha) has no pick",
      'Background boosts: the same attribute twice (con, con)',
    ]);
    // Every boost level the character has reached needs its four boosts.
    const level5 = await dryRun(smallPlan({ level: 5, class: null, choices: {} }));
    expect(level5.problems).toEqual([
      'boosts.levels.5: needs four different attributes (has none)',
    ]);
    const { error, actor } = await refused(
      smallPlan({
        boosts: {
          ancestry: ['wis'],
          background: [],
          levels: { '1': ['str', 'dex', 'con', 'wis'] },
        },
      })
    );
    expect(error.problems).toEqual([
      "Background boosts: Trooper's free boost (con, str) has no pick",
      "Background boosts: Trooper's free boost (cha, con, dex, int, str, wis) has no pick",
    ]);
    expect(actor.update).not.toHaveBeenCalled();
  });

  it('one boost per attribute from a source: a fixed boost picked again, a pick with no slot', async () => {
    // Vesk: fixed str and con, one free boost.
    const twice = await dryRun(smallPlan({ boosts: { ...smallPlan().boosts, ancestry: ['con'] } }));
    expect(twice.problems).toEqual([
      'Ancestry boosts: con twice from Vesk (its fixed boost and a free one); ' +
        'a source boosts an attribute only once',
    ]);
    const extra = await dryRun(
      smallPlan({ boosts: { ...smallPlan().boosts, ancestry: ['wis', 'int'] } })
    );
    expect(extra.problems).toEqual([
      'Ancestry boosts: int not applied, Vesk has no open slot for them',
    ]);
    const { error, actor } = await refused(
      smallPlan({ boosts: { ...smallPlan().boosts, background: ['str', 'con', 'dex'] } })
    );
    expect(error.problems).toEqual([
      'Background boosts: dex not applied, Trooper has no open slot for them',
    ]);
    expect(actor.update).not.toHaveBeenCalled();
  });

  it('a question the plan does not answer, with what would answer it', async () => {
    const plan = fixturePlan('operative');
    delete plan.choices;
    const report = await dryRun(plan);

    expect(report.ok).toBe(false);
    expect(report.needsManualChoice).toEqual([
      {
        item: "Operative's Specialization",
        slug: 'operatives-specialization',
        flag: 'specialization',
        filter: '["item:tag:operative-specialization"]',
        options: ['ghost', 'infiltrator', 'skirmisher', 'sniper', 'striker'],
      },
      expect.objectContaining({ item: 'Ancestral Paragon', flag: 'ancestralParagon' }),
      {
        item: 'Terrain Stalker',
        slug: 'terrain-stalker',
        flag: 'terrainStalker',
        options: ['rubble', 'snow', 'underbrush'],
      },
    ]);
    expect(report.problems).toContain(
      `Operative's Specialization asks "specialization" and the plan does not answer it ` +
        '(choices.operatives-specialization.specialization; one of: ghost, infiltrator, ' +
        'skirmisher, sniper, striker)'
    );
    const { error, actor } = await refused(plan);
    expect(error).toBeInstanceOf(Sf2eIncompletePlanError);
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it("the specialization's own questions when only the specialization is answered", async () => {
    const plan = fixturePlan('operative');
    plan.choices = {
      'operatives-specialization': { specialization: 'sniper' },
      'ancestral-paragon': { ancestralParagon: 'internal-compartment' },
      'terrain-stalker': { terrainStalker: 'rubble' },
    };
    const report = await dryRun(plan);
    expect(report.needsManualChoice).toEqual([
      {
        item: 'Sniper',
        slug: 'sniper',
        flag: 'feat',
        filter: '["item:category:skill","item:level:1"]',
      },
      {
        item: 'Sniper',
        slug: 'sniper',
        flag: 'bonusFeat',
        options: ['keep-them-in-your-sights', 'scope-sight'],
      },
    ]);
    expect(report.problems[0]).toMatch(/^Sniper \(granted by Operative's Specialization\) asks/);
  });

  it('an answer that is not one of the options, or does not fit the filter', async () => {
    const plan = fixturePlan('operative');
    plan.choices!.sniper = { feat: 'keep-them-in-your-sights', bonusFeat: 'scope-sightt' };
    const report = await dryRun(plan);
    expect(report.problems).toEqual([
      'Sniper: the answer "keep-them-in-your-sights" to "feat" (Keep Them in Your Sights) ' +
        'does not fit the question: "item:category:skill"',
      'Sniper: the answer "scope-sightt" to "bonusFeat" is not one of: ' +
        'keep-them-in-your-sights, scope-sight',
    ]);
  });

  it('a question granted too deep for the system to take an answer', async () => {
    const compendium = clone(COMPENDIUM);
    const smuggler = Object.values<any>(compendium.docs).find(
      d => d.system.slug === 'experienced-smuggler'
    );
    smuggler.system.rules.push({
      key: 'ChoiceSet',
      flag: 'cargo',
      choices: [{ value: 'drugs' }, { value: 'data' }],
    });
    const plan = fixturePlan('operative');
    plan.choices!['experienced-smuggler'] = { cargo: 'data' };
    const report = await dryRun(plan, compendium);
    expect(report.problems).toEqual([
      'Experienced Smuggler (granted by Sniper) asks "cargo", but it is granted too deep ' +
        'inside other items for the system to take an answer from the plan; this character ' +
        'cannot be built without that dialog',
    ]);
  });

  it('dry run and a real build report the same problems', async () => {
    const plan = smallPlan({
      class: 'witchwarper',
      skillSteps: { basketweaving: 1 },
      spells: [{ slug: 'heal-rm', rank: 1, entry: 'main' }],
    });
    const report = await dryRun(plan);
    expect(report.problems.length).toBeGreaterThan(3);
    const { error } = await refused(plan);
    expect(error.problems).toEqual(report.problems);
  });
});

describe('answering questions with plan.choices', () => {
  it('heritage and background questions, including a list of objects', async () => {
    const { world, actor, report } = await build(witchwarperPlan());
    expect(report.problems).toEqual([]);
    expect(world.dialogs).toEqual([]);

    const background = actor.items.find((i: any) => i.type === 'background');
    const advocateFeat = world.uuidOf('sf2e.feats', 'no-cause-for-alarm');
    expect(choiceRule(background).selection).toEqual({ feat: advocateFeat, skill: 'diplomacy' });
    expect(grantedBy(one(actor, 'no-cause-for-alarm'))).toBe(background.id);
    const heritage = actor.items.find((i: any) => i.type === 'heritage');
    expect(choiceRule(heritage).selection).toBe(world.uuidOf('sf2e.feats', 'fleet'));
    expect(grantedBy(one(actor, 'fleet'))).toBe(heritage.id);
    // Class features' questions: paradox and anchor, granted by them.
    expect(grantedBy(one(actor, 'precog'))).toBe(one(actor, 'paradox').id);
    expect(grantedBy(one(actor, 'focal-point'))).toBe(one(actor, 'anchor').id);
  });

  it('an object choice answered by the slug of the item inside it', async () => {
    const plan = witchwarperPlan();
    plan.choices!.advocate = { advocate: 'no-cause-for-alarm' };
    const { world, actor } = await build(plan);
    const background = actor.items.find((i: any) => i.type === 'background');
    expect(choiceRule(background).selection).toEqual({
      feat: world.uuidOf('sf2e.feats', 'no-cause-for-alarm'),
      skill: 'diplomacy',
    });
  });

  it('a skill question from the system list, and a value that is not on it', async () => {
    const plan = smallPlan({
      background: 'hustler',
      choices: {
        hustler: { skill: 'society' },
        'soldier-fighting-style': { fightingStyle: 'armor-storm' },
      },
    });
    const { actor, world } = await build(plan);
    expect(choiceRule(actor.items.find((i: any) => i.type === 'background')).selection).toBe(
      'society'
    );
    expect(world.dialogs).toEqual([]);

    plan.choices!.hustler.skill = 'basketweaving';
    const report = await dryRun(plan);
    expect(report.problems).toEqual([
      `Hustler: the answer "basketweaving" to "skill" is not one of: ${SF2E_SKILLS.join(', ')}`,
    ]);
  });

  it('only the exact slug answers: unused keys are reported in notes', async () => {
    const plan = fixturePlan('operative');
    plan.choices = {
      ...plan.choices,
      'ancestral-paragon-rm': plan.choices!['ancestral-paragon'],
      'quick-swap': { weapon: 'knife' },
    };
    delete plan.choices['ancestral-paragon'];
    const report = await dryRun(plan);
    expect(report.problems).toEqual([
      expect.stringMatching(/^Ancestral Paragon asks "ancestralParagon" and the plan does not/),
    ]);
    expect(report.notes).toEqual(
      expect.arrayContaining([
        'choices.ancestral-paragon-rm.ancestralParagon was not used: no item in the build asks that question',
        'choices.quick-swap.weapon was not used: no item in the build asks that question',
      ])
    );
  });

  it('slugs are exact: no decorated or class-suffixed slug is resolved', async () => {
    const report = await dryRun(
      smallPlan({
        ancestry: 'vesk-sf',
        feats: [
          { slug: 'fleet-rm', group: 'general', level: 1 },
          { slug: 'cantrip-expansion-soldier', group: 'class', level: 1 },
        ],
      })
    );
    expect(report.unresolved).toEqual([
      { kind: 'ancestry', slug: 'vesk-sf' },
      { kind: 'feat', slug: 'fleet-rm' },
      { kind: 'feat', slug: 'cantrip-expansion-soldier' },
    ]);
  });
});

describe('a question whose options an ancestry sets on the actor', () => {
  const plan = (answer: string) =>
    smallPlan({
      feats: [
        { slug: 'ancestral-unarmed-attack', group: 'ancestry', level: 1 },
        { slug: 'quick-swap', group: 'class', level: 1 },
      ],
      choices: {
        ...smallPlan().choices,
        'ancestral-unarmed-attack': { ancestralUnarmedAttack: answer },
      },
    });

  it("is answered from the ancestry's list (Vesk: claw, jaws, tail)", async () => {
    const { actor, report } = await build(plan('claw'));
    expect(report.problems).toEqual([]);
    expect(choiceRule(one(actor, 'ancestral-unarmed-attack')).selection).toBe('claw');
    const wrong = await dryRun(plan('beak'));
    expect(wrong.problems).toEqual([
      expect.stringMatching(
        /^Ancestral Unarmed Attack: the answer "beak" to "ancestralUnarmedAttack" is not one of: claw, /
      ),
    ]);
  });

  it('is refused when nothing in the plan sets the options', async () => {
    const report = await dryRun({ ...plan('claw'), ancestry: null, heritage: null });
    expect(report.problems).toContain(
      'Ancestral Unarmed Attack: the answer "claw" to "ancestralUnarmedAttack" takes its ' +
        'options from flags.system.standardizedAncestryFeats.ancestralUnarmedAttack.choices, ' +
        'which nothing in the plan sets'
    );
  });
});

describe('skill ranks follow the skill increase rules', () => {
  it('master from level 7, legendary from 15, for skills and lores', async () => {
    const report = await dryRun(
      smallPlan({ skillSteps: { athletics: 3, stealth: 2 }, loreSteps: { 'Vesk Lore': 4 } })
    );
    expect(report.problems).toEqual([
      'athletics at rank 3: a character reaches master at level 7',
      'Vesk Lore at rank 4: a character reaches legendary at level 15',
    ]);
  });
});

describe('an ancestry flaw the player chooses (Lashunta)', () => {
  const lashunta = (flaws?: string[]) =>
    smallPlan({
      ancestry: 'lashunta',
      heritage: 'static-mind-lashunta',
      boosts: { ...smallPlan().boosts, ancestry: ['dex'], ...(flaws ? { flaws } : {}) },
      feats: [
        { slug: 'psychic-talent', group: 'ancestry', level: 1 },
        { slug: 'quick-swap', group: 'class', level: 1 },
      ],
    });
  const noAncestryFeat = (problems: string[]) =>
    problems.filter(p => !p.startsWith('the ancestry feat slot'));

  it('is required, set on the ancestry, and only where there is one to choose', async () => {
    expect(noAncestryFeat((await dryRun(lashunta())).problems)).toEqual([
      "Ancestry flaw: Lashunta's flaw (cha, con, dex, int, str, wis) has no pick (boosts.flaws)",
    ]);
    expect(noAncestryFeat((await dryRun(lashunta(['str', 'int']))).problems)).toEqual([
      'boosts.flaws: int not applied, Lashunta has no flaw to choose',
    ]);
    expect(
      (await dryRun(smallPlan({ boosts: { ...smallPlan().boosts, flaws: ['int'] } }))).problems
    ).toEqual(['boosts.flaws: int not applied, Vesk has no flaw to choose']);
    const { actor, report } = await build(lashunta(['str']));
    expect(report.problems).toEqual([]);
    const ancestry = actor.items.find((i: any) => i.type === 'ancestry');
    expect(ancestry.system.flaws['0'].selected).toBe('str');
  });
});

describe('key attribute', () => {
  it('is required for a class with more than one, and must be one of them', async () => {
    const without = witchwarperPlan({ keyAttribute: null });
    expect((await dryRun(without)).problems).toEqual([
      'Witchwarper needs keyAttribute: one of cha, int',
    ]);
    const wrong = witchwarperPlan({ keyAttribute: 'str' });
    expect((await dryRun(wrong)).problems).toEqual([
      'keyAttribute "str": Witchwarper offers cha, int',
    ]);
    const { actor } = await build(witchwarperPlan({ keyAttribute: 'int' }));
    expect(actor.class.system.keyAbility.selected).toBe('int');
  });
});

describe('alternate ancestry boosts', () => {
  it('replace the fixed boosts and the flaw with two free ones', async () => {
    const plan = fixturePlan('envoy');
    plan.boosts = { ...plan.boosts, ancestry: ['int', 'str'], alternateAncestry: true };
    const { actor, report } = await build(plan);
    const ancestry = actor.items.find((i: any) => i.type === 'ancestry');
    expect(ancestry.system.alternateAncestryBoosts).toEqual(['int', 'str']);
    expect(ancestry.system.boosts['2'].selected).toBeUndefined();
    expect(report.notes.filter(n => n.startsWith('Ancestry boost'))).toEqual([]);
  });

  it('need exactly two different attributes', async () => {
    const plan = fixturePlan('envoy');
    plan.boosts = { ...plan.boosts, ancestry: ['cha', 'str', 'int'], alternateAncestry: true };
    expect((await dryRun(plan)).problems).toEqual([
      'boosts.alternateAncestry needs exactly two different attributes in boosts.ancestry',
    ]);
  });
});

describe('creating items', () => {
  it('fails on a silently dropped class feature although grants make the count add up', async () => {
    const w = new FakeSf2eWorld(COMPENDIUM, { reject: doc => doc.name === 'Reflex Expertise' });
    w.install();
    const target = w.createActor();
    const error = await new Sf2eCharacterBuilder(fixturePlan('mystic'), { dryRun: false })
      .build(target)
      .catch(e => e);

    expect(error.message).toMatch(/^Foundry rejected 1 of 9 items \(Reflex Expertise\)/);
    // The class features batch: 9 asked, 8 created, plus 3 granted items in the result,
    // so a count check would have passed.
    const call = target.createEmbeddedDocuments.mock.calls.findIndex((c: any[]) =>
      c[1].some((d: any) => d.name === 'Reflex Expertise')
    );
    const returned = await target.createEmbeddedDocuments.mock.results[call].value;
    expect(target.createEmbeddedDocuments.mock.calls[call][1]).toHaveLength(9);
    expect(returned.length).toBeGreaterThan(9);
  });

  it('finds the created ABC item by id even when grants come first in the result', async () => {
    const plan = smallPlan({ background: 'saw-the-afterlight' });
    const { actor, world } = await build(plan, { world: { grantsFirst: true } });
    const background = actor.items.find((i: any) => i.type === 'background');
    const diehard = one(actor, 'diehard');
    expect(grantedBy(diehard)).toBe(background.id);
    // The grant list goes back on the background, and its feature is placed under it.
    expect(background.system.items).toEqual(
      world.doc(background._stats.compendiumSource).system.items
    );
    expect(diehard.system.items).toBeUndefined();
    expect(one(actor, 'additional-lore').system.location).toBe(background.id);
  });

  it('every created document is asked for with its own id', async () => {
    const { actor } = await build(fixturePlan('soldier'));
    for (const [, docs, options] of actor.createEmbeddedDocuments.mock.calls) {
      expect(options).toMatchObject({ keepId: true });
      for (const doc of docs) expect(doc._id).toMatch(/^[A-Za-z0-9]{16}$/);
    }
  });
});

describe('rebuilding over earlier data and the report', () => {
  it('resets skills, boosts, XP and current values the plan does not set', async () => {
    const plan = fixturePlan('soldier');
    const { actor, report } = await build(plan, {
      actor: (world: FakeSf2eWorld) => {
        const a = world.createActor({ name: 'Old Name' });
        a.system.skills.thievery.rank = 3;
        a.system.build.attributes.boosts = { '1': ['int'], '5': ['str', 'dex', 'con', 'wis'] };
        a.system.build.attributes.manual = true;
        a.system.details.xp.value = 900;
        a.system.resources.heroPoints.value = 3;
        a.system.resources.focus.value = 2;
        return a;
      },
    });
    expect(actor.system.skills.thievery.rank).toBe(0);
    expect(actor.system.skills.athletics.rank).toBe(2);
    expect(actor.system.build.attributes.boosts).toEqual({
      '1': ['con', 'dex', 'str', 'cha'],
      '5': [],
      '10': [],
      '15': [],
      '20': [],
    });
    expect(actor.system.build.attributes.manual).toBe(false);
    expect(actor.system.details.xp.value).toBe(50);
    expect(actor.system.resources.heroPoints.value).toBe(1);
    expect(actor.system.resources.focus.value).toBe(0);
    // The report names the actor as it is now.
    expect(report.actor).toEqual({ id: actor.id, name: 'Test Soldier' });
  });
});

/** The compendium with one document changed. */
function withDoc(slug: string, change: (doc: any) => void): CompendiumFixture {
  const compendium = clone(COMPENDIUM);
  const doc = Object.values<any>(compendium.docs).find(d => d.system.slug === slug);
  change(doc);
  return compendium;
}

describe("the hand-made plans: each class's own choices and features", () => {
  it('mechanic, level 1: the turret exocortex and what it grants', async () => {
    const { world, actor } = await build(fixturePlan('mechanic'));
    const exocortex = one(actor, 'exocortex');
    expect(choiceRule(exocortex).selection).toBe(world.uuidOf('sf2e.class-features', 'turret'));
    const turret = one(actor, 'turret');
    expect(grantedBy(turret)).toBe(exocortex.id);
    expect(grantedBy(one(actor, 'deploy-turret'))).toBe(turret.id);
    expect(ofSlug(actor, 'drone')).toHaveLength(0);
    expect(actor.class.system.keyAbility.selected).toBe('int');
    const armor = one(actor, 'carbon-skin');
    expect(armor.system.equipped.inSlot).toBe(true);
    expect(armor.system.subitems.map((u: any) => u.system.slug)).toEqual([
      'thermal-capacitor-commercial',
    ]);
  });

  it('solarian, level 5: features to level 5, Nimbus Surge for a solarian, boosts at 5', async () => {
    const plan = fixturePlan('solarian');
    const { actor } = await build(plan);
    for (const slug of ['solar-manifestations', 'stellar-resilience', 'solar-weapon-expertise']) {
      expect(ofSlug(actor, slug), slug).toHaveLength(1);
    }
    expect(ofSlug(actor, 'stellar-senses')).toHaveLength(0);
    expect(grantedBy(one(actor, 'nimbus-surge'))).toBe(one(actor, 'solar-manifestations').id);
    expect(actor.system.build.attributes.boosts['5']).toEqual(['str', 'dex', 'con', 'int']);
    expect(one(actor, 'commanding-height').system.location).toBe('ancestry-5');
  });

  it('technomancer, level 12: language, a dedication with its own question, three entries', async () => {
    const plan = fixturePlan('technomancer');
    const { world, actor, report } = await build(plan);
    const language = one(actor, 'programming-language');
    expect(choiceRule(language).selection).toBe(world.uuidOf('sf2e.class-features', 'viper'));
    // Viper grants Universal Spell Bus; the plan lists it as a bonus feat: one copy.
    expect(grantedBy(one(actor, 'universal-spell-bus'))).toBe(one(actor, 'viper').id);
    expect(report.notes).toContain(
      'Universal Spell Bus: the character already has it, not added again'
    );
    // Witchwarper Dedication grants Paradox, whose answer comes from the plan.
    const dedication = one(actor, 'witchwarper-dedication');
    expect(dedication.system.location).toBe('class-2');
    const paradox = one(actor, 'paradox');
    expect(grantedBy(paradox)).toBe(dedication.id);
    expect(paradox.flags.sf2e.rulesSelections.paradox).toBe(
      world.uuidOf('sf2e.class-features', 'precog')
    );
    expect(grantedBy(one(actor, 'precog'))).toBe(paradox.id);
    expect(choiceRule(actor.items.find((i: any) => i.type === 'heritage')).selection).toBe(
      'medicine'
    );
    const entries = actor.items.filter((i: any) => i.type === 'spellcastingEntry');
    expect(entries.map((e: any) => [e.system.prepared.value, e.system.proficiency.value])).toEqual([
      ['prepared', 2],
      ['focus', 2],
      ['spontaneous', 2],
    ]);
    for (const slug of ['expert-spellcaster', 'magical-fortitude', 'weapon-expertise']) {
      expect(ofSlug(actor, slug), slug).toHaveLength(1);
    }
    expect(ofSlug(actor, 'master-spellcaster')).toHaveLength(0);
  });

  it('witchwarper, level 20: Intelligence key, legendary entry, nine signature spells', async () => {
    const plan = fixturePlan('witchwarper');
    const { actor } = await build(plan);
    expect(actor.class.system.keyAbility.selected).toBe('int');
    for (const slug of ['legendary-spellcaster', 'warped-infinities', 'quantum-thesis']) {
      expect(ofSlug(actor, slug), slug).toHaveLength(1);
    }
    const main = actor.items.find(
      (i: any) => i.type === 'spellcastingEntry' && i.system.prepared.value === 'spontaneous'
    );
    expect(main.system.proficiency.value).toBe(4);
    expect(main.system.slots.slot10).toEqual({ max: 1, value: 1 });
    const signature = actor.items.filter(
      (i: any) => i.type === 'spell' && i.system.location.signature
    );
    expect(
      signature
        .map((sp: any) => sp.system.location.heightenedLevel ?? sp.system.level.value)
        .sort((a: number, b: number) => a - b)
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(actor.system.build.attributes.boosts['20']).toEqual(['int', 'dex', 'con', 'cha']);

    // Without the entry rank the legendary spellcaster is refused.
    delete plan.spellcasting!.witchwarper.proficiency;
    expect((await dryRun(plan)).problems).toEqual([
      'Witchwarper is legendary in spellcasting at level 20: its entry needs proficiency 4',
    ]);
  });
});

describe('spellcasting: ranks, slots, the entry rank, prepared slots, signature spells', () => {
  const mystic = (edit: (plan: Sf2eBuildPlan) => void) => {
    const plan = fixturePlan('mystic');
    edit(plan);
    return plan;
  };

  it('a spell below its own rank, a cantrip above 0, a rank the entry has no slots for', async () => {
    const plan = mystic(p => {
      p.spells.push(
        { slug: 'darkness', rank: 1, entry: 'spontaneous' },
        { slug: 'shield', rank: 1, entry: 'spontaneous' },
        { slug: 'bless', rank: 3, entry: 'spontaneous' }
      );
    });
    expect((await dryRun(plan)).problems).toEqual([
      'spell "darkness" is a rank 2 spell; it cannot be known at rank 1',
      'spell "shield" is a cantrip: its rank is 0 (cantrips heighten by themselves)',
      'spell "bless" at rank 3: entry "spontaneous" has no slots of that rank',
    ]);
  });

  it("another tradition's spell is noted (a connection adds some), not refused", async () => {
    const report = await dryRun(fixturePlan('mystic'));
    expect(report.problems).toEqual([]);
    expect(report.notes).toContain(
      'spell "false-vitality" is not a divine spell (arcane, occult): right only if a feature ' +
        'or feat adds it to the entry'
    );
  });

  it("the entry's rank: stored on the entry, and only at the level a caster reaches it", async () => {
    const high = mystic(p => {
      p.spellcasting!.spontaneous.proficiency = 2;
      p.spellcasting!.focus.proficiency = 5;
    });
    expect((await dryRun(high)).problems).toEqual([
      'spellcasting.spontaneous.proficiency 2: a spellcaster reaches it at level 7',
      'spellcasting.focus.proficiency: 1 (trained) to 4 (legendary), not 5',
      'Mystic is trained in spellcasting at level 4: its entry needs proficiency 1',
    ]);
    const { actor } = await build(fixturePlan('mystic'));
    const entries = actor.items.filter((i: any) => i.type === 'spellcastingEntry');
    expect(entries.map((e: any) => e.system.proficiency.value)).toEqual([1, 1]);
  });

  it('a spellcasting class without its entry is refused', async () => {
    const plan = mystic(p => {
      p.spellcasting = {};
      p.spells = [];
    });
    expect((await dryRun(plan)).problems).toEqual([
      'Mystic casts spells: the plan needs its spellcasting entry',
    ]);
  });

  it('a prepared entry fills every slot with its own spells that fit', async () => {
    const plan = (prepared?: Record<string, string[]>) =>
      smallPlan({
        spellcasting: {
          primal: {
            name: 'Primal Prepared Spells',
            tradition: 'primal',
            type: 'prepared',
            attribute: 'wis',
            slots: { '0': 1, '1': 2 },
            ...(prepared ? { prepared } : {}),
          },
        },
        spells: [
          { slug: 'stabilize', rank: 0, entry: 'primal' },
          { slug: 'heal', rank: 1, entry: 'primal' },
        ],
      });
    expect((await dryRun(plan())).problems).toEqual([
      'spellcasting.primal.prepared.0: 1 slot(s) of rank 0, 0 spell(s) prepared',
      'spellcasting.primal.prepared.1: 2 slot(s) of rank 1, 0 spell(s) prepared',
    ]);
    expect(
      (await dryRun(plan({ '0': ['heal'], '1': ['stabilize', 'bless'], '2': ['heal'] }))).problems
    ).toEqual([
      'spellcasting.primal.prepared.0: "heal" does not fit a rank 0 slot',
      'spellcasting.primal.prepared.1: "stabilize" does not fit a rank 1 slot',
      'spellcasting.primal.prepared.1: "bless" is not one of the entry\'s spells',
      'spellcasting.primal.prepared.2: the entry has no slots of rank 2',
    ]);
    const { actor, report } = await build(plan({ '0': ['stabilize'], '1': ['heal', 'heal'] }));
    expect(report.problems).toEqual([]);
    const entry = actor.items.find((i: any) => i.type === 'spellcastingEntry');
    expect(entry.system.slots.slot0.prepared).toEqual([
      { id: one(actor, 'stabilize').id, expended: false },
    ]);
    expect(entry.system.slots.slot1.prepared.map((p: any) => p.id)).toEqual([
      one(actor, 'heal').id,
      one(actor, 'heal').id,
    ]);
  });

  it('only a prepared entry prepares spells', async () => {
    const plan = mystic(p => {
      p.spellcasting!.spontaneous.prepared = { '1': ['bless'] };
    });
    expect((await dryRun(plan)).problems).toEqual([
      'spellcasting.spontaneous.prepared: only a prepared entry prepares spells',
    ]);
  });

  it('signature spells: a spontaneous caster with the feature, one per rank, no cantrips', async () => {
    const plan = mystic(p => {
      for (const s of p.spells)
        if (['bless', 'heal'].includes(s.slug) && s.rank === 1) s.signature = true;
    });
    expect((await dryRun(plan)).problems).toEqual([
      'entry "spontaneous" has more than one signature spell of rank 1',
    ]);
    const ok = mystic(p => {
      for (const s of p.spells) {
        if ((s.slug === 'bless' && s.rank === 1) || (s.slug === 'darkness' && s.rank === 2)) {
          s.signature = true;
        }
      }
    });
    const { actor, report } = await build(ok);
    expect(report.problems).toEqual([]);
    expect(
      actor.items
        .filter((i: any) => i.type === 'spell' && i.system.location.signature)
        .map((i: any) => i.slug)
        .sort()
    ).toEqual(['bless', 'darkness']);

    const cantrip = mystic(p => {
      p.spells.find(s => s.slug === 'shield')!.signature = true;
      p.spells.find(s => s.slug === 'infusion')!.signature = true;
    });
    expect((await dryRun(cantrip)).problems).toEqual([
      'spell "shield": a cantrip cannot be a signature spell',
      'spell "infusion": only a spontaneous caster with Signature Spells has signature spells',
    ]);
    const level1 = witchwarperPlan({
      spells: [{ slug: 'shield', rank: 0, entry: 'witchwarper', signature: true }],
    });
    expect((await dryRun(level1)).problems).toEqual([
      'spell "shield": only a spontaneous caster with Signature Spells has signature spells',
    ]);
  });
});

describe('what the actor keeps of the plan (round trip)', () => {
  const item = (slug: string, more: Partial<Sf2eBuildPlan['items'][number]> = {}) => ({
    slug,
    quantity: 1,
    equipped: false,
    held: null,
    grade: null,
    ...more,
  });

  it('a bonus feat keeps the level it was taken at', async () => {
    const { actor } = await build(fixturePlan('envoy'));
    expect(one(actor, 'long-whiskered').system.level.taken).toBe(3);
    expect(one(actor, 'long-whiskered').system.location ?? null).toBeNull();
    expect(one(actor, 'predatory').system.level.taken).toBe(1);
  });

  it('equipped as the system stores it: hands held, implanted, worn in the slot', async () => {
    const { actor, report } = await build(
      smallPlan({
        items: [
          item('seeker-rifle', { held: 'primary' }),
          item('laser-pistol', { equipped: true, held: 'primary' }),
          item('plasma-doshko', { equipped: true, held: 'both' }),
          item('regenerative-rune-splice', { equipped: true }),
          item('ultralight-wings-tactical'),
          item('quilted-armor'),
          item('battery-commercial'),
        ],
      })
    );
    expect(report.problems).toEqual([]);
    const eq = (slug: string) => one(actor, slug).system.equipped;
    // A two-handed rifle carried in one hand: held, not wielded.
    expect(eq('seeker-rifle')).toEqual({ carryType: 'held', handsHeld: 1 });
    expect(eq('laser-pistol')).toEqual({ carryType: 'held', handsHeld: 1 });
    expect(eq('plasma-doshko')).toEqual({ carryType: 'held', handsHeld: 2 });
    expect(eq('regenerative-rune-splice')).toEqual({ carryType: 'implanted', handsHeld: 0 });
    expect(eq('ultralight-wings-tactical')).toEqual({ carryType: 'worn', handsHeld: 0 });
    expect(eq('quilted-armor')).toEqual({ carryType: 'worn', handsHeld: 0, inSlot: false });
    expect(eq('battery-commercial')).toEqual({ carryType: 'worn', handsHeld: 0 });
  });

  it('an equipped state the system cannot have is refused or noted', async () => {
    const report = await dryRun(
      smallPlan({
        items: [
          item('plasma-doshko', { equipped: true, held: 'primary' }),
          item('laser-pistol', { held: 'primary' }),
          item('force-field-tactical', { equipped: true }),
          item('quilted-armor', { equipped: true, held: 'primary' }),
          item('battery-commercial', { equipped: true }),
        ],
      })
    );
    expect(report.problems).toEqual([
      'item "plasma-doshko" is used held in two hands: equipped needs held "both"',
      'item "laser-pistol" held in one hand is equipped: say equipped',
      'item "force-field-tactical" is an upgrade: it is equipped only installed in an item ' +
        "(list it in that item's upgrades)",
      'item "quilted-armor" is equipped worn, not held',
    ]);
    expect(report.notes).toContain(
      'item "battery-commercial": the system counts it as equipped whenever it is carried (no equipped state)'
    );
  });

  it("upgrades are installed in the item's subitems; one for other gear is refused", async () => {
    const { actor, report } = await build(
      smallPlan({
        items: [
          item('quilted-armor', {
            equipped: true,
            upgrades: ['force-field-tactical', 'filtered-rebreather-tactical'],
          }),
          item('laser-pistol', { upgrades: ['uniclamp'] }),
        ],
      })
    );
    expect(report.problems).toEqual([]);
    const armor = one(actor, 'quilted-armor');
    expect(armor.system.equipped.inSlot).toBe(true);
    expect(
      armor.system.subitems.map((u: any) => [u.system.slug, u.system.equipped, u.system.quantity])
    ).toEqual([
      ['force-field-tactical', { carryType: 'installed', handsHeld: 0 }, 1],
      ['filtered-rebreather-tactical', { carryType: 'installed', handsHeld: 0 }, 1],
    ]);
    expect(armor.system.subitems.every((u: any) => typeof u._id === 'string')).toBe(true);
    expect(one(actor, 'laser-pistol').system.subitems.map((u: any) => u.system.slug)).toEqual([
      'uniclamp',
    ]);
    // Not added as items of their own.
    expect(ofSlug(actor, 'force-field-tactical')).toHaveLength(0);

    const wrong = await dryRun(
      smallPlan({
        items: [
          item('laser-pistol', { upgrades: ['force-field-tactical', 'battery-commercial'] }),
          item('battery-commercial', { upgrades: ['uniclamp'] }),
        ],
      })
    );
    expect(wrong.problems).toEqual([
      'upgrade "force-field-tactical" is installed in armor (installed-in-armor), not in "laser-pistol"',
      'item "battery-commercial" is not an upgrade (usage none)',
      'item "battery-commercial" takes no upgrades',
    ]);
  });
});

describe('feat slots: every slot the character has, filled once with a feat it takes', () => {
  const soldier = (edit: (feats: Sf2eBuildPlan['feats']) => Sf2eBuildPlan['feats']) => {
    const plan = fixturePlan('soldier');
    plan.feats = edit(plan.feats);
    return plan;
  };
  const without = (slug: string) => (feats: Sf2eBuildPlan['feats']) =>
    feats.filter(f => f.slug !== slug);

  it('an empty slot is refused, with what fills it', async () => {
    const plan = soldier(without('powerful-leap'));
    const report = await dryRun(plan);
    expect(report.problems).toEqual([emptySlot('skill', 4)]);
    const { error, actor } = await refused(plan);
    expect(error.problems).toEqual(report.problems);
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it('two feats in one slot, and a slot the character does not have', async () => {
    const report = await dryRun(
      soldier(feats =>
        feats.map(f =>
          f.slug === 'shot-on-the-run'
            ? { ...f, level: 4 }
            : f.slug === 'fleet'
              ? { ...f, level: 1 }
              : f
        )
      )
    );
    expect(report.problems).toEqual([
      'feat "fleet": the character has no general feat slot at level 1',
      'feats "shot-on-the-run" and "menacing-laughter" are both in the class feat slot at ' +
        'level 4; a feat without a group is a bonus feat',
      emptySlot('class', 2),
      emptySlot('general', 3),
    ]);
  });

  it("a feat of the wrong kind, another class's feat, and a feat above the slot's level", async () => {
    const swap = (slug: string, to: Sf2eBuildPlan['feats'][number]) => (feats: any[]) =>
      feats.map(f => (f.slug === slug ? to : f));
    expect(
      (
        await dryRun(
          soldier(swap('shot-on-the-run', { slug: 'diehard', group: 'class', level: 2 }))
        )
      ).problems
    ).toEqual([
      'feat "diehard" is a general feat; the class feat slot at level 2 takes class feats',
    ]);
    expect(
      (
        await dryRun(
          soldier(swap('shot-on-the-run', { slug: 'cantrip-expansion', group: 'class', level: 2 }))
        )
      ).problems
    ).toEqual([
      'feat "cantrip-expansion" is not a Soldier or archetype feat (the class feat slot at level 2)',
    ]);
    // A skill feat fits a general slot; a feat of a higher level fits no lower slot.
    expect(
      (
        await dryRun(
          soldier(swap('fleet', { slug: 'battle-medicine', group: 'general', level: 3 }))
        )
      ).problems
    ).toEqual([]);
    const levels = soldier(feats =>
      feats.map(f =>
        f.slug === 'quick-swap'
          ? { ...f, slug: 'menacing-laughter' }
          : f.slug === 'menacing-laughter'
            ? { ...f, slug: 'quick-swap' }
            : f
      )
    );
    expect((await dryRun(levels)).problems).toEqual([
      'feat "menacing-laughter" is level 2; it cannot fill the class feat slot at level 1',
    ]);
  });

  it('a feat listed more often than it can be taken, or above the character', async () => {
    const twice = soldier(feats => [...feats, { slug: 'fleet', group: null, level: null }]);
    expect((await dryRun(twice)).problems).toEqual([
      'feat "fleet" is listed 2 times; it can be taken 1',
    ]);
    const high = smallPlan({
      feats: [...SMALL_FEATS, { slug: 'menacing-laughter', group: null, level: null }],
    });
    expect((await dryRun(high)).problems).toEqual([
      'feat "menacing-laughter" is level 2, above the character\'s level',
    ]);
  });

  it('archetype slots exist only with the free archetype variant', async () => {
    const level2 = (extra: Sf2eBuildPlan['feats']) =>
      smallPlan({
        level: 2,
        feats: [
          ...SMALL_FEATS,
          { slug: 'shot-on-the-run', group: 'class', level: 2 },
          { slug: 'powerful-leap', group: 'skill', level: 2 },
          ...extra,
        ],
      });
    const plan = level2([{ slug: 'menacing-laughter', group: 'archetype', level: 2 }]);
    expect((await dryRun(plan)).problems).toEqual([
      'feat "menacing-laughter": the character has no archetype feat slot at level 2 ' +
        '(archetype slots come with the free archetype variant, which is off; archetype ' +
        'feats go in class slots)',
    ]);

    const freeArchetype = async (p: Sf2eBuildPlan) => {
      const world = new FakeSf2eWorld(COMPENDIUM);
      world.install();
      (globalThis as any).game.pf2e = { settings: { variants: { fa: true } } };
      return new Sf2eCharacterBuilder(p, { dryRun: true }).build(null);
    };
    expect((await freeArchetype(level2([]))).problems).toEqual([emptySlot('archetype', 2)]);
    expect((await freeArchetype(plan)).problems).toEqual([
      'feat "menacing-laughter" is not an archetype feat (the archetype feat slot at level 2)',
    ]);
    // A dedication fits the archetype slot (and a class slot without the variant).
    const dedication = level2([{ slug: 'witchwarper-dedication', group: 'archetype', level: 2 }]);
    dedication.choices = { ...dedication.choices, paradox: { paradox: 'precog' } };
    expect((await freeArchetype(dedication)).problems).toEqual([]);
    const inClassSlot = smallPlan({
      level: 2,
      choices: { ...smallPlan().choices, paradox: { paradox: 'precog' } },
      feats: [
        ...SMALL_FEATS,
        { slug: 'witchwarper-dedication', group: 'class', level: 2 },
        { slug: 'powerful-leap', group: 'skill', level: 2 },
      ],
    });
    expect((await dryRun(inClassSlot)).problems).toEqual([]);
  });
});

describe('open feat slots: a slot the player has not chosen a feat for yet', () => {
  const withoutLeap = () => {
    const plan = fixturePlan('soldier');
    plan.feats = plan.feats.filter(f => f.slug !== 'powerful-leap');
    return plan;
  };

  it('a slot listed in openSlots is built empty, as a fresh level-up leaves it', async () => {
    const plan = { ...withoutLeap(), openSlots: [{ group: 'skill', level: 4 }] };
    const { actor, report } = await build(plan);
    expect(report.problems).toEqual([]);
    expect(report.notes).toContain(
      'the skill feat slot at level 4 is left open for the player to choose'
    );
    // Foundry has no slot object: an empty slot is no feat with that location.
    expect(actor.items.filter((i: any) => i.system?.location === 'skill-4')).toEqual([]);
    expect(ofSlug(actor, 'powerful-leap')).toEqual([]);
    // The other slots are filled as planned.
    for (const feat of plan.feats.filter(f => f.group)) {
      expect(one(actor, feat.slug).system.location).toBe(`${feat.group}-${feat.level}`);
    }
  });

  it('an open slot a feat also fills, a slot the character does not have, one listed twice', async () => {
    const plan = {
      ...fixturePlan('soldier'),
      openSlots: [
        { group: 'skill', level: 4 },
        { group: 'skill', level: 5 },
        { group: 'skill', level: 4 },
        { group: 'archetype', level: 2 },
      ],
    };
    const report = await dryRun(plan);
    expect(report.problems).toEqual([
      'openSlots: the character has no skill feat slot at level 5',
      'openSlots lists the skill feat slot at level 4 twice',
      'openSlots: the character has no archetype feat slot at level 2 (archetype slots come ' +
        'with the free archetype variant, which is off; archetype feats go in class slots)',
      'feat "powerful-leap" is in the skill feat slot at level 4, which openSlots leaves open; ' +
        'remove one of the two',
    ]);
    const { error, actor } = await refused(plan);
    expect(error.problems).toEqual(report.problems);
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it('a character without a class has no slots to leave open', async () => {
    const report = await dryRun(
      smallPlan({ class: null, choices: {}, feats: [], openSlots: [{ group: 'class', level: 1 }] })
    );
    expect(report.problems).toContain('openSlots: a character without a class has no feat slots');
  });

  it('with the free archetype variant, the archetype slot can be left open too', async () => {
    const world = new FakeSf2eWorld(COMPENDIUM);
    world.install();
    (globalThis as any).game.pf2e = { settings: { variants: { fa: true } } };
    const plan = smallPlan({
      level: 2,
      feats: [
        ...SMALL_FEATS,
        { slug: 'shot-on-the-run', group: 'class', level: 2 },
        { slug: 'powerful-leap', group: 'skill', level: 2 },
      ],
      openSlots: [{ group: 'archetype', level: 2 }],
    });
    const report = await new Sf2eCharacterBuilder(plan, { dryRun: true }).build(null);
    expect(report.problems).toEqual([]);
    expect(report.notes).toContain(
      'the archetype feat slot at level 2 is left open for the player to choose'
    );
  });
});

describe('feats the build may also grant', () => {
  // Quick Swap (class 1) grants Fearless, the plan's ancestry 1 feat, under a predicate.
  const grantFearless = (predicate?: string[]) =>
    withDoc('quick-swap', doc =>
      doc.system.rules.push({
        key: 'GrantItem',
        uuid: COMPENDIUM.packs['sf2e.feats'].find(e => e.system.slug === 'fearless')!.uuid,
        ...(predicate ? { predicate } : {}),
      })
    );

  it('a feat a conditional grant does not grant after all is added from the plan', async () => {
    // Only for a legendary athlete: not this character.
    const compendium = grantFearless(['skill:athletics:rank:4']);
    const { actor, report } = await build(smallPlan(), { compendium });
    expect(report.problems).toEqual([]);
    const fearless = one(actor, 'fearless');
    expect(fearless.system.location).toBe('ancestry-1');
    expect(grantedBy(fearless)).toBeUndefined();
  });

  it('the same grant when it applies: the build fails rather than leave the slot empty', async () => {
    const compendium = grantFearless(['skill:athletics:rank:1']);
    const plan = smallPlan({ skillSteps: { athletics: 1 } });
    expect((await dryRun(plan, compendium)).problems).toEqual([]);
    const error = await build(plan, { compendium }).catch(e => e);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(
      'Fearless was granted by another item, so the feat slot ancestry-1 would stay empty; ' +
        'list it without a group and fill the slot with another feat'
    );
  });

  it('a feat in a slot that the build certainly grants is refused before any change', async () => {
    const compendium = grantFearless();
    const report = await dryRun(smallPlan(), compendium);
    expect(report.problems).toEqual([
      'feat "fearless" is in the slot ancestry-1, but an item of the build grants it: list ' +
        'it without a group and fill the slot with another feat',
    ]);
  });

  it('a feat that can be taken more than once is added although a feature granted one', async () => {
    // Saw the Afterlight grants Additional Lore; the plan takes it once more (maxTakable null).
    const plan = smallPlan({
      level: 2,
      background: 'saw-the-afterlight',
      boosts: { ...smallPlan().boosts, background: ['con', 'str'] },
      feats: [
        ...SMALL_FEATS,
        { slug: 'shot-on-the-run', group: 'class', level: 2 },
        { slug: 'additional-lore', group: 'skill', level: 2 },
      ],
    });
    const { actor, report } = await build(plan);
    expect(report.problems).toEqual([]);
    const lores = ofSlug(actor, 'additional-lore');
    expect(lores).toHaveLength(2);
    expect(lores.map((f: any) => f.system.location).sort()).toEqual(
      [actor.items.find((i: any) => i.type === 'background').id, 'skill-2'].sort()
    );
  });
});

describe('questions with a predicate', () => {
  const rollModel = (predicate: unknown[]) =>
    withDoc('fleet', doc =>
      doc.system.rules.push({
        key: 'ChoiceSet',
        flag: 'model',
        predicate,
        choices: [{ value: 'diplomacy' }, { value: 'performance' }],
      })
    );
  const fleetPlan = (overrides: Partial<Sf2eBuildPlan> = {}) =>
    smallPlan({
      feats: [...SMALL_FEATS, { slug: 'fleet', group: null, level: null }],
      ...overrides,
    });

  it('one the plan cannot evaluate is optional: reported in notes, not refused', async () => {
    const compendium = rollModel([{ lte: ['skill:diplomacy:rank', 0] }]);
    const { world, report } = await build(fleetPlan({ skillSteps: { diplomacy: 1 } }), {
      compendium,
    });
    expect(report.problems).toEqual([]);
    expect(report.notes).toContain(
      'Fleet asks "model" only when [{"lte":["skill:diplomacy:rank",0]}], which cannot be told ' +
        'before the build (answer it in choices.fleet.model); if it applies, Foundry asks'
    );
    // Trained in Diplomacy: the system does not ask.
    expect(world.dialogs).toEqual([]);
  });

  it('one the plan cannot evaluate takes the answer when there is one', async () => {
    const compendium = rollModel([{ lte: ['skill:diplomacy:rank', 0] }]);
    const { world, actor } = await build(
      fleetPlan({ choices: { ...smallPlan().choices, fleet: { model: 'performance' } } }),
      {
        compendium,
      }
    );
    expect(world.dialogs).toEqual([]);
    expect(choiceRule(one(actor, 'fleet'), 'model').selection).toBe('performance');
  });

  it("one for another class is skipped; one for the plan's class is required", async () => {
    const other = await dryRun(fleetPlan(), rollModel(['class:envoy']));
    expect(other.problems).toEqual([]);
    expect(other.notes.filter(n => n.includes('"model"'))).toEqual([]);

    const own = await dryRun(fleetPlan(), rollModel(['class:soldier']));
    expect(own.problems).toEqual([
      'Fleet asks "model" and the plan does not answer it (choices.fleet.model; one of: ' +
        'diplomacy, performance)',
    ]);
  });

  it('a compendium filter on the item level is checked, not accepted unchecked', async () => {
    const compendium = withDoc('fleet', doc =>
      doc.system.rules.push({
        key: 'ChoiceSet',
        flag: 'bonus',
        choices: { filter: ['item:category:general', { gte: ['item:level', 2] }] },
      })
    );
    const report = await dryRun(
      fleetPlan({ choices: { ...smallPlan().choices, fleet: { bonus: 'fleet' } } }),
      compendium
    );
    expect(report.problems).toEqual([
      'Fleet: the answer "fleet" to "bonus" (Fleet) does not fit the question: ' +
        '{"gte":["item:level",2]}',
    ]);
  });
});

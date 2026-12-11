/**
 * Sf2eCharacterExporter: an sf2e character back to the build plan that rebuilds it.
 *
 * The round trip is the main test: each fixture plan is built with the real builder in the
 * fake world (real compendium documents, items created the way the system creates them),
 * the actor is exported, and the exported plan must equal the fixture plan. Where the
 * builder stores two plan values the same way, the fixture is first reduced to what the
 * builder stores (`asStored`, every such reduction listed per fixture), so the comparison
 * stays exact. Building the exported plan must then give an identical actor.
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Sf2eCharacterBuilder,
  assignBoosts,
  itemSlug,
  NON_PHYSICAL_TYPES,
  usageOf,
  type Sf2eBuildPlan,
  type Sf2eBuildReport,
} from './sf2e-character-builder.js';
import {
  Sf2eCharacterExporter,
  comparableHtml,
  comparableRules,
  descriptionText,
  exportSf2eCharacter,
  type Sf2eExportResult,
} from './sf2e-character-exporter.js';
import {
  FakeSf2eWorld,
  clone,
  makeItem,
  type CompendiumFixture,
} from './sf2e-fake-world.test.helpers.js';
import { realSf2eSource } from './sf2e-real-source.test.helpers.js';

const COMPENDIUM: CompendiumFixture = JSON.parse(
  readFileSync(new URL('./fixtures/sf2e-compendium.json', import.meta.url), 'utf8')
);
const FIXTURES = [
  'envoy',
  'mystic',
  'operative',
  'soldier',
  'mechanic',
  'solarian',
  'technomancer',
  'witchwarper',
] as const;

function fixturePlan(name: string): Sf2eBuildPlan {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/sf2e-plan-${name}.json`, import.meta.url), 'utf8')
  );
}

/** HP maximum of the fake actors (the fake world derives no maximum). */
const HP_MAX = 1000;

interface Run {
  world: FakeSf2eWorld;
  actor: any;
  report: Sf2eBuildReport;
}

async function build(
  plan: Sf2eBuildPlan,
  real: Parameters<typeof realSf2eSource>[1] = {}
): Promise<Run> {
  const world = new FakeSf2eWorld(COMPENDIUM);
  world.install();
  // The actor's source as sf2e stores it (see sf2e-real-source.test.helpers.ts).
  const actor = realSf2eSource(world.createActor({ name: 'Blank' }), real);
  actor.system.attributes.hp.max = HP_MAX;
  const report = await new Sf2eCharacterBuilder(clone(plan), { dryRun: false }).build(actor);
  expect(report.problems).toEqual([]);
  expect(world.dialogs).toEqual([]);
  return { world, actor, report };
}

async function exportActor(actor: any): Promise<Sf2eExportResult> {
  return exportSf2eCharacter(actor);
}

/** The first compendium document with this slug that the builder would resolve. */
function docOf(slug: string, typeOk: (type: string) => boolean): any {
  for (const entries of Object.values(COMPENDIUM.packs)) {
    for (const e of entries) {
      if ((e.system.slug || itemSlug(e)) === slug && typeOk(e.type)) return COMPENDIUM.docs[e.uuid];
    }
  }
  throw new Error(`no ${slug} in the compendium fixture`);
}
const physical = (t: string) => !NON_PHYSICAL_TYPES.has(t);

const sortedBy = <T>(list: T[]) =>
  [...list].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

/**
 * A plan with the schema's defaults filled in, order-free lists sorted, a grade equal to
 * the compendium's as the default (null), and spellcasting entries keyed by their name
 * (the plan's entry keys are labels the actor does not keep): two plans that normalize
 * equal ask the builder for the same character.
 */
function normalize(plan: Sf2eBuildPlan): any {
  const p = clone(plan);
  const entries = p.spellcasting ?? {};
  const entryName = (key: string) => entries[key]?.name ?? key;
  const defaultGrade = (slug: string, grade: string | null | undefined) =>
    grade && grade === docOf(slug, physical).system.grade ? null : (grade ?? null);
  return {
    name: p.name,
    level: p.level,
    xp: p.xp ?? 0,
    heroPoints: p.heroPoints ?? 1,
    hpCurrent: p.hpCurrent ?? null,
    focusCurrent: p.focusCurrent ?? 0,
    credits: p.credits ?? 0,
    upb: p.upb ?? 0,
    ancestry: p.ancestry,
    heritage: p.heritage,
    background: p.background,
    class: p.class,
    keyAttribute: p.keyAttribute ?? null,
    choices: p.choices ?? {},
    boosts: {
      ancestry: p.boosts?.ancestry ?? [],
      background: p.boosts?.background ?? [],
      levels: p.boosts?.levels ?? {},
      alternateAncestry: p.boosts?.alternateAncestry ?? false,
      flaws: p.boosts?.flaws ?? [],
    },
    skillSteps: Object.fromEntries(Object.entries(p.skillSteps ?? {}).filter(([, r]) => r > 0)),
    loreSteps: p.loreSteps ?? {},
    feats: sortedBy(
      (p.feats ?? []).map(f => ({ slug: f.slug, group: f.group ?? null, level: f.level ?? null }))
    ),
    openSlots: sortedBy(p.openSlots ?? []),
    spellcasting: Object.fromEntries(
      Object.values(entries).map(def => [
        def.name,
        {
          name: def.name,
          tradition: def.tradition,
          type: def.type,
          attribute: def.attribute,
          proficiency: def.proficiency ?? 1,
          slots: def.slots ?? {},
          prepared: def.prepared ?? {},
        },
      ])
    ),
    spells: sortedBy(
      (p.spells ?? []).map(s => ({
        slug: s.slug,
        rank: s.rank,
        entry: entryName(s.entry),
        signature: s.signature ?? false,
      }))
    ),
    items: sortedBy(
      (p.items ?? []).map(i => ({
        slug: i.slug,
        quantity: i.quantity ?? 1,
        equipped: i.equipped ?? false,
        held: i.held ?? null,
        grade: defaultGrade(i.slug, i.grade),
        upgrades: i.upgrades ?? [],
      }))
    ),
    customItems: sortedBy(
      (p.customItems ?? []).map(c => ({
        name: c.name,
        type: c.type ?? 'equipment',
        quantity: c.quantity ?? 1,
        ...(c.description ? { description: c.description } : {}),
      }))
    ),
  };
}

/**
 * The plan reduced to what the builder stores on the actor, with every reduction listed:
 * - ancestry/background boosts: ordered as the builder fills the slots (a pick no slot
 *   takes is refused by the plan check, so none is dropped);
 * - equipped: the builder ignores it for items that have no unequipped state (ammunition,
 *   items just carried) and for an upgrade not installed in an item.
 */
function asStored(plan: Sf2eBuildPlan): { plan: Sf2eBuildPlan; reductions: string[] } {
  const p = clone(plan);
  const reductions: string[] = [];
  const boostsAsStored = (kind: 'ancestry' | 'background') => {
    if (kind === 'ancestry' && p.boosts.alternateAncestry) return;
    const slots = clone(docOf(p[kind]!, t => t === kind).system.boosts);
    const { selected } = assignBoosts(slots, p.boosts[kind]);
    const order = Object.entries<any>(slots)
      .filter(([, s]) => s.value.length > 1)
      .sort(([, a], [, b]) => a.value.length - b.value.length)
      .map(([k]) => k);
    const stored = order.filter(k => k in selected).map(k => selected[k]);
    if (JSON.stringify(stored) !== JSON.stringify(p.boosts[kind])) {
      reductions.push(`boosts.${kind}: ${p.boosts[kind].join(',')} -> ${stored.join(',')}`);
    }
    p.boosts[kind] = stored;
  };
  boostsAsStored('ancestry');
  boostsAsStored('background');
  for (const item of p.items) {
    const kind = usageOf(docOf(item.slug, physical)).kind;
    if (item.equipped && (kind === 'carried' || kind === 'install')) {
      reductions.push(`item ${item.slug}: equipped ignored (${kind})`);
      item.equipped = false;
    }
  }
  return { plan: p, reductions };
}

/**
 * Plan feats the build grants by itself (an answer of the plan grants them), so it does
 * not add them from the plan; the exporter leaves granted feats out.
 */
const GRANTED_BY_THE_BUILD: Record<string, string[]> = {
  envoy: [],
  mystic: [],
  operative: ['experienced-smuggler', 'internal-compartment'],
  soldier: [],
  mechanic: [],
  solarian: [],
  technomancer: ['universal-spell-bus'],
  witchwarper: [],
};

/** What cannot round-trip in each fixture plan, as asStored lists it. */
const REDUCTIONS: Record<string, string[]> = {
  envoy: [],
  mystic: [],
  operative: [],
  soldier: [],
  mechanic: [],
  solarian: [],
  technomancer: [],
  witchwarper: [],
};

/** An actor's whole content with item ids replaced by what they point at. */
function fingerprint(actor: any): any {
  const byId = new Map<string, any>(actor.items.map((i: any) => [i.id, i]));
  const ref = (id: unknown) => {
    const target = typeof id === 'string' ? byId.get(id) : undefined;
    return target ? `-> ${target.type} ${target.sourceId ?? target.name}` : id;
  };
  const items = actor.items.map((item: any) => {
    const source = item.toObject();
    delete source._id;
    if (typeof source.system?.location === 'string') {
      source.system.location = ref(source.system.location);
    } else if (source.system?.location?.value) {
      source.system.location.value = ref(source.system.location.value);
    }
    // Upgrades get a random id; prepared slots point at spells by id.
    for (const sub of source.system?.subitems ?? []) delete sub._id;
    for (const slot of Object.values<any>(source.system?.slots ?? {})) {
      for (const p of slot?.prepared ?? []) if (p?.id) p.id = ref(p.id);
    }
    if (source.flags?.sf2e?.grantedBy)
      source.flags.sf2e.grantedBy.id = ref(source.flags.sf2e.grantedBy.id);
    return JSON.stringify(source);
  });
  return {
    name: actor.name,
    system: clone(actor.system),
    currency: clone(actor.currency),
    items: items.sort(),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(FIXTURES)('round trip of the real %s plan', name => {
  it('lists exactly the plan values the builder stores the same way as others', () => {
    expect(asStored(fixturePlan(name)).reductions).toEqual(REDUCTIONS[name]);
  });

  it('export(build(plan)) is the plan, as the builder stores it', async () => {
    const plan = fixturePlan(name);
    const { actor, report } = await build(plan);
    const result = await exportActor(actor);

    const expected = asStored(plan).plan;
    expected.feats = expected.feats.filter(f => !GRANTED_BY_THE_BUILD[name].includes(f.slug));
    for (const slug of GRANTED_BY_THE_BUILD[name]) {
      expect(report.notes).toContainEqual(expect.stringMatching(/already has it, not added again/));
      expect(plan.feats.some(f => f.slug === slug)).toBe(true);
    }
    expect(normalize(result.plan)).toEqual(normalize(expected));
    expect(result.warnings).toEqual([]);
    expect(result.check).toEqual({ ok: true, problems: [], notes: expect.any(Array) });
    expect(result.actor).toEqual({ id: actor.id, name: plan.name });
  });

  it('build(export(actor)) is the same character', async () => {
    const first = await build(fixturePlan(name));
    const exported = (await exportActor(first.actor)).plan;
    const second = await build(exported);
    expect(fingerprint(second.actor)).toEqual(fingerprint(first.actor));
    // And it exports to the same plan again.
    expect((await exportActor(second.actor)).plan).toEqual(exported);
  });
});

/** The level 1 soldier's ancestry and class feat slots. */
const SMALL_FEATS: Sf2eBuildPlan['feats'] = [
  { slug: 'fearless', group: 'ancestry', level: 1 },
  { slug: 'quick-swap', group: 'class', level: 1 },
];

/** A level 1 soldier, on documents that are in the fixture. */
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

/** Human witchwarper with an Advocate background and a Versatile Human heritage. */
function witchwarperPlan(): Sf2eBuildPlan {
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
  });
}

const featSlugs = (plan: Sf2eBuildPlan) => plan.feats.map(f => f.slug);
const itemOf = (actor: any, slug: string) => actor.items.find((i: any) => i.slug === slug);
/** Put an item on the actor as the system would have it. */
function addItem(actor: any, source: any): any {
  const item = makeItem({ _id: `extra${actor.items.length}`, ...clone(source) }, actor);
  actor.items.push(item);
  return item;
}
function compendiumItem(slug: string, typeOk: (type: string) => boolean, extra: any = {}) {
  const doc = docOf(slug, typeOk);
  const uuid = Object.values(COMPENDIUM.packs)
    .flat()
    .find(e => COMPENDIUM.docs[e.uuid] === doc)!.uuid;
  return { ...clone(doc), _stats: { compendiumSource: uuid }, ...extra };
}

describe('answers, key attribute and boosts', () => {
  it('witchwarper: key attribute, an answer from a list of objects and a granted heritage feat', async () => {
    const plan = witchwarperPlan();
    const { actor } = await build(plan);
    // The Advocate answer is stored as the whole object, with the feat's UUID in it.
    expect(itemOf(actor, 'advocate').flags.sf2e.rulesSelections.advocate).toEqual({
      feat: expect.stringMatching(/^Compendium\./),
      skill: 'diplomacy',
    });

    const result = await exportActor(actor);
    expect(result.plan.keyAttribute).toBe('int');
    expect(result.plan.choices).toEqual(plan.choices);
    expect(result.plan.boosts).toEqual({
      ancestry: ['int', 'cha'],
      background: ['cha', 'int'],
      levels: { '1': ['str', 'dex', 'con', 'int'] },
    });
    // Fleet comes from the heritage's answer, so the plan does not list it as a feat.
    expect(itemOf(actor, 'fleet')).toBeDefined();
    expect(featSlugs(result.plan)).not.toContain('fleet');
    expect(result.warnings).toEqual([]);
    expect(result.check?.ok).toBe(true);

    const again = await build(result.plan);
    expect(fingerprint(again.actor)).toEqual(fingerprint(actor));
  });

  it('a class with one key attribute gets none in the plan', async () => {
    const { actor } = await build(smallPlan());
    expect(actor.class.system.keyAbility.selected).toBeTruthy();
    expect('keyAttribute' in (await exportActor(actor)).plan).toBe(false);
  });

  it('alternate ancestry boosts', async () => {
    const plan = smallPlan({
      boosts: {
        ancestry: ['dex', 'int'],
        background: ['str', 'con'],
        levels: { '1': ['str', 'dex', 'con', 'wis'] },
        alternateAncestry: true,
      },
    });
    const { actor } = await build(plan);
    const { boosts } = (await exportActor(actor)).plan;
    expect(boosts.alternateAncestry).toBe(true);
    expect(boosts.ancestry).toEqual(['dex', 'int']);
  });

  it('background boosts come out in the order that fills the same slots again', async () => {
    // Trooper: a con-or-str slot and a free one. Listed free pick first, the builder
    // still puts str in the restricted slot; the export lists the restricted slot first.
    const { actor } = await build(
      smallPlan({ boosts: { ...smallPlan().boosts, background: ['dex', 'str'] } })
    );
    const background = actor.items.find((i: any) => i.type === 'background');
    expect(background.system.boosts['0'].selected).toBe('str');
    expect(background.system.boosts['1'].selected).toBe('dex');
    expect((await exportActor(actor)).plan.boosts.background).toEqual(['str', 'dex']);
  });

  it('an open boost is a warning, and the plan check refuses the plan', async () => {
    const { actor } = await build(smallPlan());
    delete actor.items.find((i: any) => i.type === 'ancestry').system.boosts['2'].selected;
    const result = await exportActor(actor);
    expect(result.plan.boosts.ancestry).toEqual([]);
    expect(result.warnings).toContainEqual(expect.stringMatching(/^Ancestry Vesk: a free boost/));
    expect(result.check?.ok).toBe(false);
    expect(result.check?.problems).toContainEqual(
      expect.stringMatching(/free boost .* has no pick/)
    );
    expect(result.warnings).toContainEqual(
      expect.stringMatching(/^sf2e-build-character would refuse this plan as it is: 1 problem/)
    );
  });
});

describe('granted feats and spells are not exported', () => {
  it('feats granted by answers, features and their grants, and a background grant', async () => {
    const operative = await build(fixturePlan('operative'));
    const exported = featSlugs((await exportActor(operative.actor)).plan);
    for (const slug of [
      'experienced-smuggler',
      'keep-them-in-your-sights',
      'internal-compartment',
      'operatives-specialization',
      'sniper',
    ]) {
      expect(itemOf(operative.actor, slug), slug).toBeDefined();
      expect(exported, slug).not.toContain(slug);
    }

    const soldier = await build(smallPlan());
    const barricade = soldier.actor.items.find((i: any) => i.name === 'Barricade');
    expect(barricade.flags.sf2e.grantedBy.id).toBe(
      soldier.actor.items.find((i: any) => i.type === 'background').id
    );
    // Barricade is granted by the background: only the two slotted feats are exported.
    expect((await exportActor(soldier.actor)).plan.feats).toEqual(SMALL_FEATS);
  });

  it('a feat whose granting item is gone is exported, with a warning', async () => {
    const { actor } = await build(fixturePlan('operative'));
    const paragon = itemOf(actor, 'ancestral-paragon');
    actor.items.splice(actor.items.indexOf(paragon), 1);
    const result = await exportActor(actor);
    expect(result.plan.feats).toContainEqual({
      slug: 'internal-compartment',
      group: null,
      level: null,
    });
    expect(result.warnings).toContainEqual(
      expect.stringMatching(/^Internal Compartment: granted by an item that is no longer/)
    );
  });

  it('spells granted by an item, and the entries they are in', async () => {
    const { actor } = await build(fixturePlan('mystic'));
    const healing = itemOf(actor, 'healing');
    const main = actor.items.find((i: any) => i.name === 'Divine Spontaneous Spells');
    const granted = { sf2e: { grantedBy: { id: healing.id } } };
    // A spell a feature grants into the character's own entry.
    addItem(
      actor,
      compendiumItem('guidance', t => t === 'spell', {
        flags: granted,
        system: { ...docOf('guidance', t => t === 'spell').system, location: { value: main.id } },
      })
    );
    // An entry a feature grants, with its granted spell.
    const innate = addItem(actor, {
      name: 'Healing Innate Spells',
      type: 'spellcastingEntry',
      flags: granted,
      system: {
        tradition: { value: 'divine' },
        prepared: { value: 'innate' },
        ability: { value: 'wis' },
      },
    });
    addItem(
      actor,
      compendiumItem('heal', t => t === 'spell', {
        flags: granted,
        system: { ...docOf('heal', t => t === 'spell').system, location: { value: innate.id } },
      })
    );

    const result = await exportActor(actor);
    expect(result.plan.spells).toEqual(
      fixturePlan('mystic').spells.map(s => expect.objectContaining(s))
    );
    expect(result.plan.spells).toHaveLength(16);
    expect(Object.keys(result.plan.spellcasting!)).toEqual(['spontaneous', 'focus']);
    expect(result.warnings).toEqual([]);
  });

  it('a spell added by hand to a granted entry is a warning; one in an own entry is exported', async () => {
    const { actor } = await build(fixturePlan('mystic'));
    const healing = itemOf(actor, 'healing');
    const main = actor.items.find((i: any) => i.name === 'Divine Spontaneous Spells');
    const innate = addItem(actor, {
      name: 'Healing Innate Spells',
      type: 'spellcastingEntry',
      flags: { sf2e: { grantedBy: { id: healing.id } } },
      system: {
        tradition: { value: 'divine' },
        prepared: { value: 'innate' },
        ability: { value: 'wis' },
      },
    });
    const spell = (entry: string) =>
      compendiumItem('command', t => t === 'spell', {
        system: { ...docOf('command', t => t === 'spell').system, location: { value: entry } },
      });
    addItem(actor, spell(innate.id));
    addItem(actor, spell(main.id));
    const result = await exportActor(actor);
    expect(result.plan.spells.filter(s => s.slug === 'command')).toEqual([
      { slug: 'command', rank: 1, entry: 'spontaneous' },
      { slug: 'command', rank: 1, entry: 'spontaneous' },
    ]);
    expect(result.warnings).toEqual([
      'Spell Command was added to a spellcasting entry another item grants; the plan cannot put it there, so it is not exported',
    ]);
  });
});

describe('what the plan cannot express is a warning', () => {
  it('compendium items edited after creation: renamed, new description, changed rules', async () => {
    const { actor } = await build(fixturePlan('soldier'));
    itemOf(actor, 'plasma-doshko').name = 'Grandpa’s Doshko';
    itemOf(actor, 'fleet').system.description = { value: '<p>Faster.</p>' };
    actor.class.system.rules.push({ key: 'FlatModifier', selector: 'ac', value: 1 });
    const result = await exportActor(actor);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^Grandpa’s Doshko \(weapon\): edited after it was created \(renamed from "Plasma Doshko"\)/
        ),
        expect.stringMatching(
          /^Fleet \(feat\): edited after it was created \(description changed\)/
        ),
        expect.stringMatching(/^Soldier \(class\): edited after it was created \(rules changed\)/),
      ])
    );
    expect(result.warnings).toHaveLength(3);
    // The plan still names the compendium items.
    expect(result.plan.items.map(i => i.slug)).toContain('plasma-doshko');
  });

  it('a name the system adjusted to the answer is not an edit', async () => {
    const { actor } = await build(fixturePlan('operative'));
    itemOf(actor, 'terrain-stalker').name = 'Terrain Stalker (Rubble)';
    expect((await exportActor(actor)).warnings).toEqual([]);
  });

  it('homebrew: plain items become customItems, anything else is a warning', async () => {
    const { actor } = await build(smallPlan());
    addItem(actor, {
      name: 'Lucky Coin',
      type: 'treasure',
      system: { quantity: 2, description: { value: '<p>Old &amp; worn</p>' } },
    });
    addItem(actor, {
      name: 'Map Pen',
      type: 'equipment',
      system: { quantity: 1, description: { value: '<h2>Pen</h2><p>Draws <b>maps</b>.</p>' } },
    });
    addItem(actor, { name: 'Homebrew Blaster', type: 'weapon', system: { quantity: 1 } });
    addItem(actor, { name: 'House Feat', type: 'feat', system: { location: 'general-1' } });
    addItem(actor, { name: 'Inspired', type: 'effect', system: {} });
    addItem(
      actor,
      compendiumItem('ricochet', t => t === 'spell', {
        system: { ...docOf('ricochet', t => t === 'spell').system, location: {} },
      })
    );

    const result = await exportActor(actor);
    expect(result.plan.customItems).toEqual([
      { name: 'Lucky Coin', type: 'treasure', quantity: 2, description: 'Old & worn' },
      { name: 'Map Pen', type: 'equipment', quantity: 1, description: 'Pen\nDraws maps.' },
    ]);
    expect(result.plan.items).toEqual([]);
    expect(result.plan.feats).toEqual(SMALL_FEATS);
    expect(result.warnings).toEqual([
      'Feat House Feat has no compendium source (homebrew); it is not exported',
      'Spell Ricochet is in no spellcasting entry; it is not exported',
      "Map Pen: the description's formatting is not kept",
      'Homebrew Blaster (weapon) has no compendium source and is not a plain equipment, consumable or treasure item; it is not exported',
      '1 effect(s) not from a compendium (Inspired) are not in the plan; a module may recreate them on rebuild, otherwise add them by hand',
    ]);
  });

  it('manual attributes, manual stat changes, active effects, temporary HP', async () => {
    const { actor } = await build(smallPlan());
    actor.system.build.attributes.manual = true;
    actor.system.customModifiers = { ac: [{ label: 'Lucky', modifier: 1 }], perception: [] };
    actor.system.attributes.hp.temp = 5;
    const toObject = actor.toObject;
    actor.toObject = () => ({ ...toObject(), effects: [{ _id: 'e1', name: 'Bless' }] });
    const result = await exportActor(actor);
    expect(result.warnings).toEqual([
      'The attributes are entered manually (manual attribute mode); the plan has the boosts and a rebuild computes the attributes from them',
      'Active effect Bless is not in the plan',
      'Temporary HP (5) are not in the plan',
      'Custom modifiers on ac are manual stat changes the plan cannot express',
    ]);
  });

  it('item state the plan has no field for: a container, spent or prepared slots, quantity 0', async () => {
    const plan = fixturePlan('mystic');
    const { actor } = await build(plan);
    itemOf(actor, 'knife').system.containerId = 'bag';
    itemOf(actor, 'comm-unit').system.quantity = 0;
    const main = actor.items.find((i: any) => i.name === 'Divine Spontaneous Spells');
    main.system.slots.slot1.value = 1;
    // An empty prepared slot is nothing to lose; a prepared spell is.
    main.system.slots.slot2.prepared = [{ id: null }];
    expect((await exportActor(actor)).warnings).not.toContainEqual(
      expect.stringMatching(/prepared/)
    );
    main.system.slots.slot2.prepared = [{ id: null }, { id: itemOf(actor, 'heal').id }];
    const result = await exportActor(actor);
    expect(result.warnings).toEqual([
      'Divine Spontaneous Spells: spent spell slots are not in the plan; a rebuild has them full',
      'Divine Spontaneous Spells: spells prepared in a spontaneous entry are not in the plan',
      "Comm Unit: quantity 0 is exported as 1 (the plan's minimum)",
      'Knife is inside a container; the plan has no containers',
    ]);
  });
});

describe('other fields', () => {
  it('current HP when damaged, null when full; hero and focus points, XP, credits', async () => {
    const { actor } = await build(
      smallPlan({ hpCurrent: 7, heroPoints: 3, xp: 120, credits: 55, upb: 4 })
    );
    let plan = (await exportActor(actor)).plan;
    expect(plan).toMatchObject({
      hpCurrent: 7,
      heroPoints: 3,
      focusCurrent: null,
      xp: 120,
      credits: 55,
      upb: 4,
    });
    // The credits are on the credstick the build made: currency, not an item.
    expect(actor.items.filter((i: any) => i.system?.category === 'credstick')).toHaveLength(1);
    expect(plan.customItems).toEqual([]);
    expect(plan.items).toEqual([]);
    actor.system.attributes.hp.value = HP_MAX;
    plan = (await exportActor(actor)).plan;
    expect(plan.hpCurrent).toBeNull();
  });

  it('null hero and focus points are what the builder sets for them, and export as null', async () => {
    const unset = await build(smallPlan({ heroPoints: null, focusCurrent: null }));
    expect(unset.actor.system.resources).toEqual({ heroPoints: { value: 1 }, focus: { value: 0 } });
    expect((await exportActor(unset.actor)).plan).toMatchObject({
      heroPoints: null,
      focusCurrent: null,
    });
    const set = await build(fixturePlan('mystic'));
    expect((await exportActor(set.actor)).plan).toMatchObject({ heroPoints: 0, focusCurrent: 1 });
  });

  it('values the plan format cannot hold are clamped or replaced, with a warning', async () => {
    const { actor } = await build(smallPlan());
    actor.name = '  ';
    actor.system.details.level.value = 0;
    actor.system.resources.heroPoints.value = 5;
    actor.system.resources.focus.value = 4;
    let result = await exportActor(actor);
    expect(result.plan).toMatchObject({
      name: `Character ${actor.id}`,
      level: 1,
      heroPoints: 3,
      focusCurrent: 3,
    });
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        `The character has no name; the plan calls it "Character ${actor.id}"`,
        'The character is level 0; a plan is level 1 to 20, so it says 1',
        'The character has 5 hero points; the plan holds at most 3, so it says 3',
        'The character has 4 focus points; the plan holds at most 3, so it says 3',
      ])
    );
    actor.system.details.level.value = 25;
    result = await exportActor(actor);
    expect(result.plan.level).toBe(20);
    expect(result.warnings).toContain(
      'The character is level 25; a plan is level 1 to 20, so it says 20'
    );
  });

  it('a rebuild has one credstick, not one more each round trip', async () => {
    const first = await build(fixturePlan('soldier'));
    const second = await build((await exportActor(first.actor)).plan);
    const third = await build((await exportActor(second.actor)).plan);
    const credsticks = (actor: any) =>
      actor.items.filter((i: any) => i.type === 'treasure').map((i: any) => i.name);
    expect(credsticks(third.actor)).toEqual(['Credstick']);
    expect(third.actor.currency.credits).toBe(fixturePlan('soldier').credits);
  });

  it('skill ranks come from the source, lores from the lore items', async () => {
    const { actor } = await build(
      smallPlan({ skillSteps: { athletics: 2, stealth: 1 }, loreSteps: { 'Vesk Lore': 2 } })
    );
    const plan = (await exportActor(actor)).plan;
    expect(plan.skillSteps).toEqual({ athletics: 2, stealth: 1 });
    expect(plan.loreSteps).toEqual({ 'Vesk Lore': 2 });
  });

  it('credits that cannot be read are a warning, not a silent 0', async () => {
    const { actor } = await build(smallPlan({ credits: 10 }));
    delete actor.currency;
    const result = await exportActor(actor);
    expect(result.plan.credits).toBeNull();
    expect(result.warnings).toContain(
      "The character's credits could not be read; the plan has none"
    );
  });

  it('a feat in a slot the plan has no group for keeps its level from level.taken', async () => {
    const { actor } = await build(
      smallPlan({ feats: [...SMALL_FEATS, { slug: 'fleet', group: null, level: null }] })
    );
    const fleet = itemOf(actor, 'fleet');
    fleet.system.location = 'xdy_ancestryparagon-1';
    fleet.system.level.taken = 1;
    const result = await exportActor(actor);
    expect(result.plan.feats).toEqual([...SMALL_FEATS, { slug: 'fleet', group: null, level: 1 }]);
    expect(result.warnings).toEqual([
      'Feat Fleet is in the slot "xdy_ancestryparagon-1", which the plan cannot express; it is exported without a slot',
    ]);
  });

  it('the exporter changes nothing on the actor', async () => {
    const { actor } = await build(fixturePlan('envoy'));
    const before = fingerprint(actor);
    actor.update.mockClear();
    actor.createEmbeddedDocuments.mockClear();
    await exportActor(actor);
    expect(fingerprint(actor)).toEqual(before);
    expect(actor.update).not.toHaveBeenCalled();
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.deleteEmbeddedDocuments).not.toHaveBeenCalled();
  });
});

describe('descriptionText', () => {
  it('reads back the paragraph the builder writes, and reduces other markup to text', () => {
    expect(descriptionText('<p>a &lt; b &amp; c</p>')).toEqual({ text: 'a < b & c', lossy: false });
    expect(descriptionText('plain')).toEqual({ text: 'plain', lossy: false });
    expect(descriptionText('<p>one</p><p>two<br>three</p>')).toEqual({
      text: 'one\ntwo\nthree',
      lossy: true,
    });
  });
});

it('Sf2eCharacterExporter can run without the plan check', async () => {
  const { actor } = await build(smallPlan());
  const result = await new Sf2eCharacterExporter(actor).export();
  expect(result.check).toBeUndefined();
  expect(result.plan.class).toBe('soldier');
});

describe('flaws, prepared slots, upgrades, equipped, proficiency', () => {
  it('a chosen ancestry flaw round-trips; an open one is a warning', async () => {
    const plan = smallPlan({
      ancestry: 'lashunta',
      heritage: 'static-mind-lashunta',
      boosts: { ...smallPlan().boosts, ancestry: ['dex'], flaws: ['str'] },
      feats: [
        { slug: 'psychic-talent', group: 'ancestry', level: 1 },
        { slug: 'quick-swap', group: 'class', level: 1 },
      ],
    });
    const { actor } = await build(plan);
    const result = await exportActor(actor);
    expect(result.plan.boosts.flaws).toEqual(['str']);
    expect(result.warnings).toEqual([]);
    expect(fingerprint((await build(result.plan)).actor)).toEqual(fingerprint(actor));

    delete actor.items.find((i: any) => i.type === 'ancestry').system.flaws['0'].selected;
    const open = await exportActor(actor);
    expect(open.plan.boosts.flaws).toBeUndefined();
    expect(open.warnings).toContainEqual(
      expect.stringMatching(/^Ancestry Lashunta: a flaw to choose/)
    );
    expect(open.check?.ok).toBe(false);
  });

  it('a fixed flaw is not exported', async () => {
    const { actor } = await build(smallPlan());
    expect((await exportActor(actor)).plan.boosts.flaws).toBeUndefined();
  });

  it('prepared slots: spells by slug; expended ones and strangers are warnings', async () => {
    const { actor } = await build(fixturePlan('technomancer'));
    const entry = actor.items.find((i: any) => i.name === 'Arcane Prepared Spells');
    let result = await exportActor(actor);
    expect(result.plan.spellcasting!.prepared.prepared).toEqual(
      fixturePlan('technomancer').spellcasting!.technomancer.prepared
    );
    expect(result.warnings).toEqual([]);

    entry.system.slots.slot1.prepared[0].expended = true;
    const command = actor.items.find(
      (i: any) => i.slug === 'command' && i.system.location.value !== entry.id
    );
    entry.system.slots.slot1.prepared.push({ id: command.id, expended: false });
    result = await exportActor(actor);
    expect(result.plan.spellcasting!.prepared.prepared!['1']).toEqual(['delete', 'charm', 'alarm']);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        "Arcane Prepared Spells: a spell prepared at rank 1 (Command) is not one of the entry's exported spells; it is not prepared in the plan",
        'Arcane Prepared Spells: expended prepared spells are not in the plan; a rebuild has them ready',
      ])
    );
  });

  it('upgrades are exported inside their item, not as items; one not installed is a warning', async () => {
    const { actor } = await build(fixturePlan('mechanic'));
    const skin = itemOf(actor, 'carbon-skin');
    expect(skin.system.subitems).toHaveLength(1);
    let result = await exportActor(actor);
    expect(result.plan.items.find(i => i.slug === 'carbon-skin')!.upgrades).toEqual([
      'thermal-capacitor-commercial',
    ]);
    expect(result.plan.items.map(i => i.slug)).not.toContain('thermal-capacitor-commercial');

    skin.system.subitems[0].system.equipped.carryType = 'worn';
    result = await exportActor(actor);
    expect(result.plan.items.find(i => i.slug === 'carbon-skin')!.upgrades).toBeUndefined();
    expect(result.warnings).toEqual([
      expect.stringMatching(
        /in Carbon Skin is not installed; the plan has only installed upgrades$/
      ),
    ]);
  });

  it('equipped as the system means it: a two-handed weapon in one hand is held, not equipped', async () => {
    const plan = smallPlan({
      items: [
        { slug: 'plasma-doshko', quantity: 1, equipped: false, held: 'primary', grade: null },
        { slug: 'veskarium-imperial-plate', quantity: 1, equipped: false, held: null, grade: null },
        { slug: 'battery-commercial', quantity: 2, equipped: false, held: null, grade: null },
      ],
    });
    const { actor } = await build(plan);
    const result = await exportActor(actor);
    expect(result.plan.items).toEqual(plan.items);
    expect(fingerprint((await build(result.plan)).actor)).toEqual(fingerprint(actor));
  });

  it('spellcasting proficiency and signature spells come from the entry and the spell', async () => {
    const { actor } = await build(fixturePlan('witchwarper'));
    const result = await exportActor(actor);
    expect(result.plan.spellcasting!.spontaneous.proficiency).toBe(4);
    expect(result.plan.spells.filter(s => s.signature).map(s => s.slug)).toEqual(
      fixturePlan('witchwarper')
        .spells.filter(s => s.signature)
        .map(s => s.slug)
    );
    expect(result.plan.spells.every(s => s.signature === undefined || s.signature)).toBe(true);
  });
});

describe('what sf2e 1.7.2 stores', () => {
  it('the source keeps answers only in the rules, and they are exported from there', async () => {
    const { actor, world } = await build(fixturePlan('mystic'));
    const source = actor.toObject();
    const connection = source.items.find((i: any) => i.system?.slug === 'connection');
    expect(connection.flags.sf2e?.rulesSelections).toBeUndefined();
    expect(connection.system.rules.find((r: any) => r.key === 'ChoiceSet').selection).toBe(
      world.uuidOf('sf2e.class-features', 'healing')
    );
    expect((await exportActor(actor)).plan.choices).toEqual({
      connection: { connection: 'healing' },
    });
  });

  it('nested answers: the specialization, its own feat and bonus feat, a feat answer', async () => {
    const { actor } = await build(fixturePlan('operative'));
    expect((await exportActor(actor)).plan.choices).toEqual(fixturePlan('operative').choices);
    expect(fixturePlan('operative').choices).toMatchObject({
      'operatives-specialization': { specialization: 'sniper' },
      sniper: { feat: 'experienced-smuggler', bonusFeat: 'keep-them-in-your-sights' },
      'terrain-stalker': { terrainStalker: 'rubble' },
    });
  });

  it('a background skill answered from the system list', async () => {
    const plan = smallPlan({
      background: 'hustler',
      boosts: { ...smallPlan().boosts, background: ['cha', 'str'] },
      choices: { ...smallPlan().choices, hustler: { skill: 'society' } },
    });
    const { actor } = await build(plan);
    expect((await exportActor(actor)).plan.choices).toEqual(plan.choices);
  });

  it('an answer only in older prepared-style flags is still read', async () => {
    const { actor } = await build(fixturePlan('soldier'));
    const style = itemOf(actor, 'soldier-fighting-style');
    const toObject = actor.toObject;
    actor.toObject = () => {
      const source = toObject();
      const item = source.items.find((i: any) => i._id === style.id);
      const rule = item.system.rules.find((r: any) => r.key === 'ChoiceSet');
      item.flags.sf2e.rulesSelections = { fightingStyle: rule.selection };
      delete rule.selection;
      return source;
    };
    expect((await exportActor(actor)).plan.choices).toEqual(fixturePlan('soldier').choices);
  });

  it('the system writes a flag on a GrantItem rule and closes void elements: not edits', async () => {
    const { actor } = await build(fixturePlan('soldier'));
    const background = actor.toObject().items.find((i: any) => i.type === 'background');
    expect(background.system.rules.find((r: any) => r.key === 'GrantItem').flag).toBe('barricade');
    expect((await exportActor(actor)).warnings).toEqual([]);

    // A GrantItem rule that grants something else is an edit, its flag or not.
    actor.items.find((i: any) => i.type === 'background').system.rules[0].uuid =
      'Compendium.sf2e.feats.Item.somethingElse000';
    // A description that differs only in how <hr> is written is not.
    itemOf(actor, 'fleet').system.description = { value: '<p>a</p><hr>' };
    const docs = clone(COMPENDIUM);
    const fleetUuid = itemOf(actor, 'fleet').sourceId;
    docs.docs[fleetUuid].system.description = { value: '<p>a</p>\n<hr />' };
    new FakeSf2eWorld(docs).install();
    const result = await exportActor(actor);
    expect(result.warnings).toEqual([
      'Trooper (background): edited after it was created (rules changed); a rebuild creates it as the compendium has it',
    ]);
  });

  it('comparableHtml and comparableRules', () => {
    expect(comparableHtml('<p>a</p>\n<hr />  <br/>')).toBe(comparableHtml('<p>a</p><hr><br>'));
    expect(comparableHtml('<p>a</p>')).not.toBe(comparableHtml('<p>b</p>'));
    const doc = [
      { key: 'GrantItem', uuid: 'x' },
      { key: 'ChoiceSet', flag: 'f' },
    ];
    expect(
      comparableRules(
        [
          { key: 'GrantItem', uuid: 'x', flag: 'y' },
          { key: 'ChoiceSet', flag: 'f', selection: 1 },
        ],
        doc
      )
    ).toBe(comparableRules(doc, doc));
    expect(
      comparableRules([{ key: 'ChoiceSet', flag: 'g' }], [{ key: 'ChoiceSet', flag: 'f' }])
    ).not.toBe(
      comparableRules([{ key: 'ChoiceSet', flag: 'f' }], [{ key: 'ChoiceSet', flag: 'f' }])
    );
  });

  it('ammunition loaded in a weapon is exported as carried ammunition, with a warning', async () => {
    const plan = fixturePlan('operative');
    const { actor } = await build(plan);
    const pistol = itemOf(actor, 'rotating-pistol');
    const ammo = compendiumItem('projectile-ammo', t => t === 'ammo', {});
    ammo._id = 'loadedammo000001';
    ammo.system = { ...ammo.system, quantity: 6, equipped: { carryType: 'worn', handsHeld: 0 } };
    pistol.system.subitems = [ammo];
    const result = await exportActor(actor);
    const exported = result.plan.items.find(i => i.slug === 'rotating-pistol')!;
    expect(exported.upgrades).toBeUndefined();
    expect(result.plan.items.filter(i => i.slug === 'projectile-ammo')).toEqual([
      { slug: 'projectile-ammo', quantity: 4, equipped: false, held: null, grade: null },
      { slug: 'projectile-ammo', quantity: 6, equipped: false, held: null, grade: null },
    ]);
    expect(result.warnings).toEqual([
      'Projectile Ammo (6) is loaded in Rotating Pistol; the plan cannot load it, so it is exported as carried and must be loaded again after a rebuild',
    ]);
    // The plan stays buildable.
    expect(result.check?.ok).toBe(true);
  });

  it('a character that breaks the rules still exports whole, and the check says what to fix', async () => {
    const { actor } = await build(fixturePlan('soldier'));
    // Two feats in the ancestry 1 slot, as on a real character.
    const fleet = addItem(
      actor,
      compendiumItem('fleet', t => t === 'feat')
    );
    fleet.system.location = 'ancestry-1';
    fleet.system.level = { ...fleet.system.level, taken: 1 };
    const result = await exportActor(actor);
    expect(result.plan.feats).toEqual(
      expect.arrayContaining([
        { slug: 'fearless', group: 'ancestry', level: 1 },
        { slug: 'fleet', group: 'ancestry', level: 1 },
      ])
    );
    expect(result.check?.ok).toBe(false);
    expect(result.check?.problems).toContainEqual(
      expect.stringMatching(
        /feats "fearless" and "fleet" are both in the ancestry feat slot at level 1/
      )
    );
    expect(result.warnings).toContainEqual(
      expect.stringMatching(
        /^sf2e-build-character would refuse this plan as it is: \d+ problem\(s\).*Fix them on the character or in the plan before rebuilding: .*feats "fearless" and "fleet"/
      )
    );
  });

  it('an empty feat slot (a level-up not finished) is exported open, and rebuilds empty', async () => {
    const first = await build(fixturePlan('soldier'));
    // The player has not chosen the level 4 skill feat yet: in Foundry that is no feat
    // with the location skill-4 (the slot itself is not stored).
    const leap = itemOf(first.actor, 'powerful-leap');
    expect(leap.system.location).toBe('skill-4');
    expect(first.actor.items.filter((i: any) => i.flags?.sf2e?.grantedBy?.id === leap.id)).toEqual(
      []
    );
    first.actor.items.splice(first.actor.items.indexOf(leap), 1);

    const result = await exportActor(first.actor);
    expect(result.plan.openSlots).toEqual([{ group: 'skill', level: 4 }]);
    expect(featSlugs(result.plan)).not.toContain('powerful-leap');
    expect(result.warnings).toEqual([
      'The skill feat slot at level 4 is empty; the plan leaves it open (openSlots) for the ' +
        'player to choose',
    ]);
    expect(result.check).toEqual({
      ok: true,
      problems: [],
      notes: expect.arrayContaining([
        'the skill feat slot at level 4 is left open for the player to choose',
      ]),
    });

    const second = await build(result.plan);
    expect(fingerprint(second.actor)).toEqual(fingerprint(first.actor));
    expect((await exportActor(second.actor)).plan).toEqual(result.plan);
  });

  it('a full character exports no openSlots', async () => {
    const { actor } = await build(fixturePlan('soldier'));
    expect((await exportActor(actor)).plan).not.toHaveProperty('openSlots');
  });

  it('a granted feat keeps no level of its own in the plan (the builder grants it again)', async () => {
    const { actor } = await build(fixturePlan('soldier'));
    const barricade = actor.items.find((i: any) => i.name === 'Barricade');
    barricade.system.level = { ...barricade.system.level, taken: 1 };
    const result = await exportActor(actor);
    expect(result.plan.feats.map(f => f.slug)).not.toContain('barricade');
  });
});

describe('warnings only for what a rebuild loses', () => {
  it('a flag the system adds to an answered ChoiceSet is not an edit', async () => {
    const { actor } = await build(fixturePlan('envoy'));
    const predatory = actor
      .toObject()
      .items.find((i: any) => i.system?.slug === 'predatory')
      .system.rules.find((r: any) => r.key === 'ChoiceSet');
    expect(predatory).toMatchObject({ selection: 'claw', flag: 'predatory' });
    const result = await exportActor(actor);
    expect(result.plan.choices!.predatory).toEqual({ predatory: 'claw' });
    expect(result.warnings).toEqual([]);
  });

  it('effects created from an item or by a module are reported once, others each', async () => {
    const { actor } = await build(fixturePlan('soldier'));
    const armor = itemOf(actor, 'veskarium-imperial-plate');
    addItem(actor, {
      name: 'Environmental Protection OFF',
      type: 'effect',
      flags: { 'some-automation-module': { armor: armor.id } },
      system: {},
    });
    addItem(actor, {
      name: 'Braced',
      type: 'effect',
      system: { context: { origin: { item: `Actor.${actor.id}.Item.${armor.id}` } } },
    });
    addItem(actor, { name: 'Inspired', type: 'effect', flags: { core: {} }, system: {} });
    const toObject = actor.toObject;
    actor.toObject = () => ({
      ...toObject(),
      effects: [
        { _id: 'e1', name: 'Shield Raised', origin: `Actor.${actor.id}.Item.${armor.id}` },
        { _id: 'e2', name: 'Bless' },
      ],
    });
    expect((await exportActor(actor)).warnings).toEqual([
      "2 effect(s) created automatically from the character's items or by a module (Environmental Protection OFF, Braced) are not in the plan; they are recreated when a rebuild creates their items (check them after the rebuild)",
      '1 effect(s) not from a compendium (Inspired) are not in the plan; a module may recreate them on rebuild, otherwise add them by hand',
      'Active effect Bless is not in the plan',
      "1 effect(s) created automatically from the character's items or by a module (Shield Raised) are not in the plan; they are recreated when a rebuild creates their items (check them after the rebuild)",
    ]);
  });

  it("a SpecialResource's current pool is reported only below its maximum", async () => {
    const plan = smallPlan({
      feats: [...SMALL_FEATS, { slug: 'fleet', group: null, level: 1 }],
    });
    const { actor } = await build(plan);
    const resource = {
      key: 'SpecialResource',
      slug: 'vitality-network',
      label: 'Vitality Network',
      max: 22,
    };
    const docs = clone(COMPENDIUM);
    docs.docs[itemOf(actor, 'fleet').sourceId].system.rules = [resource];
    new FakeSf2eWorld(docs).install();
    itemOf(actor, 'fleet').system.rules = [{ ...resource, value: 22 }];
    expect((await exportActor(actor)).warnings).toEqual([]);
    itemOf(actor, 'fleet').system.rules = [{ ...resource, value: 9 }];
    expect((await exportActor(actor)).warnings).toEqual([
      'The current Vitality Network pool 9 of 22 is not in the plan; a rebuild starts it at its maximum',
    ]);
    // Anything else changed on it is still an edit.
    itemOf(actor, 'fleet').system.rules = [{ ...resource, max: 30, value: 30 }];
    expect((await exportActor(actor)).warnings).toEqual([
      expect.stringMatching(/^Fleet \(feat\): edited after it was created \(rules changed\)/),
    ]);
  });

  it('a question whose asking item the character lacks says so', async () => {
    const { actor } = await build(fixturePlan('operative'));
    const spec = itemOf(actor, 'operatives-specialization');
    actor.items.splice(actor.items.indexOf(spec), 1);
    const result = await exportActor(actor);
    expect(result.plan.choices!['operatives-specialization']).toBeUndefined();
    expect(result.check?.problems).toContainEqual(
      expect.stringMatching(/^Operative's Specialization asks "specialization"/)
    );
    expect(result.warnings).toContainEqual(
      expect.stringMatching(
        /^The character has no Operative's Specialization \(operatives-specialization\), so it has no answer to export for "specialization"\. A rebuild adds Operative's Specialization \(the build grants it\) and needs that answer: add choices\.operatives-specialization\.specialization to the plan \(one of: .*sniper/
      )
    );
  });
});

describe('effects and resources as sf2e stores them', () => {
  it('a bare effect a module adds with armor: one plain warning, and the rebuild matches', async () => {
    const first = await build(fixturePlan('soldier'), { armorEffect: true });
    const effect = first.actor.toObject().items.find((i: any) => i.type === 'effect');
    expect(effect).toMatchObject({
      name: 'Environmental Protection OFF',
      flags: {},
      system: { context: null, slug: 'environmental-protection-off', rules: [] },
      _stats: { compendiumSource: null },
    });
    const result = await exportActor(first.actor);
    expect(result.warnings).toEqual([
      '1 effect(s) not from a compendium (Environmental Protection OFF) are not in the plan; a module may recreate them on rebuild, otherwise add them by hand',
    ]);
    // With the module in the world, the rebuild has it again, once.
    const second = await build(result.plan, { armorEffect: true });
    expect(fingerprint(second.actor)).toEqual(fingerprint(first.actor));
  });

  it('an effect without a source but with rules, or with an origin, is not grouped as bare', async () => {
    const { actor } = await build(smallPlan());
    addItem(actor, {
      name: 'Homebrew Buff',
      type: 'effect',
      flags: {},
      system: { rules: [{ key: 'FlatModifier', selector: 'ac', value: 1 }] },
    });
    expect((await exportActor(actor)).warnings).toEqual([
      'Effect Homebrew Buff is not in the plan',
    ]);
  });

  it('Vitality Network: a formula max, the pool under the camel-case key, silent at max', async () => {
    const plan = smallPlan({
      feats: [...SMALL_FEATS, { slug: 'fleet', group: null, level: 1 }],
    });
    const { actor } = await build(plan);
    const resource = { key: 'SpecialResource', max: '6 + @actor.level*4' };
    const docs = clone(COMPENDIUM);
    const fleet = itemOf(actor, 'fleet');
    docs.docs[fleet.sourceId].system.rules = [resource];
    new FakeSf2eWorld(docs).install();
    // The real item: Vitality Network, slug vitality-network, pool at resources.vitalityNetwork.
    fleet.name = 'Vitality Network';
    fleet.system.slug = 'vitality-network';
    docs.docs[fleet.sourceId].name = 'Vitality Network';
    docs.docs[fleet.sourceId].system.slug = 'vitality-network';
    actor.system.resources.vitalityNetwork = { value: 22, max: 22 };
    fleet.system.rules = [{ ...resource, value: 22 }];
    expect((await exportActor(actor)).warnings).toEqual([]);
    fleet.system.rules = [{ ...resource, value: 15 }];
    actor.system.resources.vitalityNetwork = { value: 15, max: 22 };
    expect((await exportActor(actor)).warnings).toEqual([
      'The current Vitality Network pool 15 of 22 is not in the plan; a rebuild starts it at its maximum',
    ]);
  });
});

/**
 * Generates fixtures/sf2e-compendium.json, the sf2e compendium documents the builder tests
 * use. Skipped unless SF2E_PACKS is set; run it after changing a fixture plan or a test
 * plan, or to move the fixture to a new sf2e version:
 *
 * 1. Unpack the sf2e system's Item packs to JSON, one file per document, one folder per
 *    pack, e.g. with Foundry's CLI (https://github.com/foundryvtt/foundryvtt-cli):
 *    `fvtt package unpack <pack> --type System --id sf2e --out <dir>/<pack>` for each pack
 *    in the system's packs folder (on a copy if Foundry is running).
 * 2. From packages/foundry-module:
 *    `SF2E_PACKS=<dir> SF2E_VERSION=<version> npx vitest run src/sf2e-compendium-fixture.generator.test.ts`
 * 3. `npx prettier --write src/fixtures/sf2e-compendium.json`
 *
 * It builds every fixture plan (fixtures/sf2e-plan-*.json) in the fake world, against every
 * document of the packs, and runs the test plans below (fragments on the soldier plan) as
 * dry runs; it keeps the documents they load, the compendium index entries for every slug
 * they resolve, and the entries a tag-filtered question lists as its options. Descriptions
 * and publication data are dropped.
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sf2eCharacterBuilder, itemSlug, type Sf2eBuildPlan } from './sf2e-character-builder.js';
import { FakeSf2eWorld, type CompendiumFixture } from './sf2e-fake-world.test.helpers.js';

const PACKS = process.env.SF2E_PACKS;
const FIXTURES = new URL('./fixtures/', import.meta.url);

/** The test plans' ABC items, answers and feats beyond the fixture plans. */
const TEST_PLANS: Partial<Sf2eBuildPlan>[] = [
  {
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
  },
  { background: 'hustler', choices: { hustler: { skill: 'society' } } },
  {
    ancestry: 'lashunta',
    heritage: 'static-mind-lashunta',
    feats: [{ slug: 'psychic-talent', group: 'ancestry', level: 1 }],
  },
  {
    feats: [{ slug: 'ancestral-unarmed-attack', group: 'ancestry', level: 1 }],
    choices: { 'ancestral-unarmed-attack': { ancestralUnarmedAttack: 'claw' } },
  },
  {
    background: 'saw-the-afterlight',
    feats: [{ slug: 'additional-lore', group: 'skill', level: 1 }],
  },
];

function readPacks(dir: string): CompendiumFixture {
  const full: CompendiumFixture = { packs: {}, docs: {} };
  for (const pack of readdirSync(dir).sort()) {
    const collection = `sf2e.${pack}`;
    const files: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d).sort()) {
        const p = path.join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith('.json')) files.push(p);
      }
    };
    walk(path.join(dir, pack));
    for (const file of files) {
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      // Items only (folders and other documents have no system data).
      if (!doc?._id || !doc.type || !doc.system || (doc._key && !doc._key.startsWith('!items!'))) {
        continue;
      }
      const uuid = `Compendium.${collection}.Item.${doc._id}`;
      full.docs[uuid] = doc;
      (full.packs[collection] ??= []).push({
        _id: doc._id,
        uuid,
        name: doc.name,
        type: doc.type,
        system: {
          slug: doc.system.slug ?? null,
          traits: { otherTags: doc.system.traits?.otherTags ?? [] },
        },
      });
    }
  }
  return full;
}

afterEach(() => vi.unstubAllGlobals());

describe.skipIf(!PACKS)('sf2e compendium fixture', () => {
  it('is generated from the unpacked sf2e packs', async () => {
    const full = readPacks(PACKS!);
    const fixturePlans: Sf2eBuildPlan[] = readdirSync(FIXTURES)
      .filter(name => /^sf2e-plan-.+\.json$/.test(name))
      .sort()
      .map(name => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')));
    const base = fixturePlans.find(p => p.class === 'soldier')!;
    const testPlans: Sf2eBuildPlan[] = TEST_PLANS.map(p => ({
      ...base,
      level: 1,
      feats: [],
      spells: [],
      items: [],
      customItems: [],
      ...p,
      choices: { ...base.choices, ...p.choices },
    }));

    const used = new Set<string>();
    const slugs = new Set<string>();
    for (const plan of [...fixturePlans, ...testPlans]) {
      const world = new FakeSf2eWorld(full);
      world.install();
      // A fixture plan must build; a test plan is a fragment, and its dry run loads every
      // document the builder checks it against.
      const dryRun = !fixturePlans.includes(plan);
      const report = await new Sf2eCharacterBuilder(plan, { dryRun })
        .build(world.createActor({ name: 'Generator' }))
        .catch(e => ({ error: e.message, problems: e.problems }));
      expect(report, plan.name).not.toHaveProperty('error');
      for (const uuid of world.fetched) used.add(uuid);
      for (const r of (report as any).resolved) slugs.add(r.slug);
      vi.unstubAllGlobals();
    }
    // Options of inline lists are shown by slug; tag-filtered questions list their options.
    const tagSets: string[][] = [];
    for (const uuid of [...used]) {
      for (const rule of full.docs[uuid]?.system?.rules ?? []) {
        if (rule.key !== 'ChoiceSet') continue;
        const filter = rule.choices?.filter;
        if (Array.isArray(filter) && filter.every((f: any) => /^item:tag:/.test(f))) {
          tagSets.push(filter.map((f: string) => f.slice('item:tag:'.length)));
        }
        for (const choice of Array.isArray(rule.choices) ? rule.choices : []) {
          const values =
            choice.value && typeof choice.value === 'object'
              ? Object.values(choice.value)
              : [choice.value];
          for (const v of values)
            if (typeof v === 'string' && v.startsWith('Compendium.')) used.add(v);
        }
      }
    }
    for (const uuid of used) if (full.docs[uuid]) slugs.add(itemSlug(full.docs[uuid]));

    const fixture: CompendiumFixture & { _source: string } = {
      _source:
        `Generated by src/sf2e-compendium-fixture.generator.test.ts from the sf2e ` +
        `${process.env.SF2E_VERSION ?? '(version not given)'} system packs: the documents ` +
        'the fixture and test plans use, without descriptions.',
      packs: {},
      docs: {},
    };
    for (const [collection, entries] of Object.entries(full.packs)) {
      const kept = entries.filter(
        e =>
          used.has(e.uuid) ||
          slugs.has(e.system.slug || itemSlug(e)) ||
          tagSets.some(tags => tags.every(t => (e.system.traits?.otherTags ?? []).includes(t)))
      );
      if (kept.length > 0) fixture.packs[collection] = kept;
    }
    for (const uuid of [...used].sort()) {
      const doc = full.docs[uuid];
      if (!doc) continue;
      const system = { ...doc.system, description: { value: '' } };
      for (const key of [
        'publication',
        '_migration',
        'overlays',
        'price',
        'prerequisites',
        'material',
        'subfeatures',
      ]) {
        delete system[key];
      }
      fixture.docs[uuid] = { _id: doc._id, name: doc.name, type: doc.type, system };
    }
    // Compact: prettier then lays it out the way the committed file is (step 3).
    writeFileSync(new URL('sf2e-compendium.json', FIXTURES), JSON.stringify(fixture));
  }, 120_000);
});

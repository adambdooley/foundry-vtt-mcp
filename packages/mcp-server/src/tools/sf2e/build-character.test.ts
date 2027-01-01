/**
 * sf2e-build-character tool tests: the build plan schema (real plans of four classes, the
 * documented defaults, readable refusals) and how the tool reads the plan and forwards it
 * to the Foundry module.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  SF2E_BUILD_TIMEOUT_MS,
  Sf2eBuildCharacterTools,
  sf2eBuildPlanSchema,
} from './build-character.js';

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../foundry-module/src/fixtures'
);
const CLASSES = [
  'envoy',
  'mechanic',
  'mystic',
  'operative',
  'solarian',
  'soldier',
  'technomancer',
  'witchwarper',
];

async function fixture(name: string): Promise<any> {
  return JSON.parse(await readFile(path.join(FIXTURES, `sf2e-plan-${name}.json`), 'utf8'));
}

function makeTools(queryImpl?: (method: string, data: any, options?: any) => unknown) {
  const query = vi.fn(
    queryImpl ??
      (async (_method: string, data: any) => ({
        actor: { id: 'a1', name: data.plan.name },
        dryRun: data.dryRun,
        resolved: [],
        unresolved: [],
        needsManualChoice: [],
        notes: [],
      }))
  );
  const logger: any = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), child: () => logger };
  const tools = new Sf2eBuildCharacterTools({ foundryClient: { query } as any, logger });
  return { tools, query };
}

const minimal = {
  name: 'Vex',
  level: 1,
  ancestry: 'human',
  heritage: null,
  background: null,
  class: 'soldier',
};

describe('sf2eBuildPlanSchema', () => {
  it.each(CLASSES)('accepts the %s fixture plan unchanged', async name => {
    const plan = await fixture(name);
    const parsed = sf2eBuildPlanSchema.safeParse(plan);
    expect(parsed.success, JSON.stringify(!parsed.success && parsed.error.issues)).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.class).toBe(name);
    expect(parsed.data.name).toBe(plan.name);
    expect(parsed.data.feats.length).toBe(plan.feats.length);
    expect(parsed.data.items.length).toBe(plan.items.length);
    expect(parsed.data.boosts).toEqual(plan.boosts);
    expect(parsed.data.skillSteps).toEqual(plan.skillSteps);
  });

  it('fills the documented defaults into a minimal plan', () => {
    const plan = sf2eBuildPlanSchema.parse({
      ...minimal,
      feats: [{ slug: 'toughness' }],
      spells: [{ slug: 'shield', rank: 0, entry: 'main' }],
      items: [{ slug: 'laser-pistol' }],
      customItems: [{ name: 'Lucky Coin' }],
    });
    expect(plan.boosts).toEqual({ ancestry: [], background: [], levels: {} });
    expect(plan.skillSteps).toEqual({});
    expect(plan.loreSteps).toEqual({});
    expect(plan.spellcasting).toEqual({});
    expect(plan.feats).toEqual([{ slug: 'toughness', group: null, level: null }]);
    expect(plan.spells).toEqual([{ slug: 'shield', rank: 0, entry: 'main' }]);
    expect(plan.items).toEqual([
      { slug: 'laser-pistol', quantity: 1, equipped: false, held: null, grade: null },
    ]);
    expect(plan.customItems).toEqual([{ name: 'Lucky Coin', type: 'equipment', quantity: 1 }]);
  });

  it('defaults an empty plan list to empty lists and partial boosts to empty slots', () => {
    const plan = sf2eBuildPlanSchema.parse({ ...minimal, boosts: { ancestry: ['str'] } });
    expect(plan.boosts).toEqual({ ancestry: ['str'], background: [], levels: {} });
    expect(plan.feats).toEqual([]);
    expect(plan.spells).toEqual([]);
    expect(plan.items).toEqual([]);
  });

  it('requires the ABC fields to be present, even as null', () => {
    const withoutHeritage: Record<string, unknown> = { ...minimal };
    delete withoutHeritage.heritage;
    const parsed = sf2eBuildPlanSchema.safeParse(withoutHeritage);
    expect(parsed.success).toBe(false);
    expect(!parsed.success && parsed.error.issues[0].path).toEqual(['heritage']);
  });
});

describe('sf2e-build-character plan validation', () => {
  it('refuses an unknown field, naming it', async () => {
    const { tools, query } = makeTools();
    await expect(
      tools.handleBuildCharacter({ jsonPayload: { ...minimal, deity: 'triune' } })
    ).rejects.toThrow(/The build plan is not valid: \(plan\): Unrecognized key\(s\).*'deity'/);
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses an unknown field inside a feat, naming its path', async () => {
    const { tools } = makeTools();
    await expect(
      tools.handleBuildCharacter({
        jsonPayload: { ...minimal, feats: [{ slug: 'toughness', lvl: 1 }] },
      })
    ).rejects.toThrow(/feats\.0: Unrecognized key\(s\).*'lvl'/);
  });

  it('refuses a bad attribute, naming its path', async () => {
    const { tools } = makeTools();
    await expect(
      tools.handleBuildCharacter({
        jsonPayload: { ...minimal, boosts: { ancestry: ['str', 'luck'] } },
      })
    ).rejects.toThrow(/boosts\.ancestry\.1: Invalid enum value.*'luck'/);
  });

  it('refuses a bad proficiency rank, naming its path', async () => {
    const { tools } = makeTools();
    await expect(
      tools.handleBuildCharacter({ jsonPayload: { ...minimal, skillSteps: { medicine: 5 } } })
    ).rejects.toThrow(/skillSteps\.medicine: Number must be less than or equal to 4/);
  });

  it('refuses a boost level key that is not a boost level', async () => {
    const { tools } = makeTools();
    await expect(
      tools.handleBuildCharacter({
        jsonPayload: { ...minimal, boosts: { levels: { five: ['str'] } } },
      })
    ).rejects.toThrow(/boosts\.levels\.five/);
    await expect(
      tools.handleBuildCharacter({
        jsonPayload: { ...minimal, boosts: { levels: { '3': ['str'] } } },
      })
    ).rejects.toThrow(/boosts\.levels\.3: characters get boosts at levels 1, 5, 10, 15 and 20/);
  });

  it('refuses a slug that is not a compendium slug', async () => {
    const { tools } = makeTools();
    await expect(
      tools.handleBuildCharacter({ jsonPayload: { ...minimal, class: 'Soldier (.*)' } })
    ).rejects.toThrow(/class: must be a compendium slug/);
    await expect(
      tools.handleBuildCharacter({
        jsonPayload: { ...minimal, spells: [{ slug: 'shield', rank: 0, entry: '' }] },
      })
    ).rejects.toThrow(/spells\.0\.entry: must be a compendium slug/);
  });

  it('refuses a feat group that is not a slot group', async () => {
    const { tools } = makeTools();
    await expect(
      tools.handleBuildCharacter({
        jsonPayload: { ...minimal, feats: [{ slug: 'toughness', group: 'wizardry', level: 1 }] },
      })
    ).rejects.toThrow(/feats\.0\.group: Invalid enum value/);
  });

  it('takes choices keyed by item slug and flag, with text or object answers', () => {
    const choices = {
      'operatives-specialization': { specialization: 'sniper' },
      sniper: { feat: 'experienced-smuggler', bonusFeat: 'keep-them-in-your-sights' },
      'off-the-grid-owner': { 'off-the-grid-owner': { skill: 'nature' } },
    };
    const plan = sf2eBuildPlanSchema.parse({ ...minimal, keyAttribute: 'int', choices });
    expect(plan.choices).toEqual(choices);
    expect(plan.keyAttribute).toBe('int');
    expect(
      sf2eBuildPlanSchema.safeParse({ ...minimal, choices: { Sniper: { feat: 'x' } } }).success
    ).toBe(false);
    expect(
      sf2eBuildPlanSchema.safeParse({ ...minimal, choices: { sniper: { 'feat.x': 'x' } } }).success
    ).toBe(false);
    expect(
      sf2eBuildPlanSchema.safeParse({ ...minimal, choices: { sniper: { feat: '' } } }).success
    ).toBe(false);
  });

  it('refuses the removed shorthands: the plan states its answers in choices', () => {
    for (const extra of [
      { classChoices: ['diplomacy'] },
      { classFeatureChoices: ['healing'] },
      { feats: [{ slug: 'predatory', choices: ['claw'] }] },
      { feats: [{ slug: 'fleet', name: 'Fleet' }] },
      { spellSlots: { main: { '1': 3 } } },
      { spells: [{ slug: 'shield', rank: 0 }] },
    ]) {
      expect(
        sf2eBuildPlanSchema.safeParse({ ...minimal, ...extra }).success,
        JSON.stringify(extra)
      ).toBe(false);
    }
  });

  it('takes spellcasting entries and refuses an incomplete or unknown one', () => {
    const spellcasting = {
      main: {
        name: 'Divine Spontaneous Spells',
        tradition: 'divine',
        type: 'spontaneous',
        attribute: 'wis',
        slots: { '1': 4, '2': 3 },
      },
      focus: { name: 'Divine Focus Spells', tradition: 'divine', type: 'focus', attribute: 'wis' },
    };
    expect(sf2eBuildPlanSchema.parse({ ...minimal, spellcasting }).spellcasting).toEqual(
      spellcasting
    );
    const bad = [
      { main: { ...spellcasting.main, tradition: 'cosmic' } },
      { main: { ...spellcasting.main, type: 'innate-ish' } },
      { main: { ...spellcasting.main, slots: { '11': 1 } } },
      { main: { name: 'x', tradition: 'divine', type: 'focus' } },
      { main: { ...spellcasting.main, proficiency: 5 } },
      { main: { ...spellcasting.main, proficiency: 0 } },
      { main: { ...spellcasting.main, prepared: { '1': ['Heal'] } } },
    ];
    for (const entries of bad) {
      expect(sf2eBuildPlanSchema.safeParse({ ...minimal, spellcasting: entries }).success).toBe(
        false
      );
    }
  });

  it('takes the entry rank, prepared slots with cantrips at 0, and signature spells', () => {
    const plan = sf2eBuildPlanSchema.parse({
      ...minimal,
      spellcasting: {
        arcane: {
          name: 'Arcane Prepared Spells',
          tradition: 'arcane',
          type: 'prepared',
          attribute: 'int',
          slots: { '0': 5, '1': 2 },
          proficiency: 2,
          prepared: { '0': ['shield'], '1': ['fear', 'fear'] },
        },
      },
      spells: [{ slug: 'fear', rank: 1, entry: 'arcane', signature: true }],
    });
    expect(plan.spellcasting.arcane).toMatchObject({
      slots: { '0': 5, '1': 2 },
      proficiency: 2,
      prepared: { '0': ['shield'], '1': ['fear', 'fear'] },
    });
    expect(plan.spells[0].signature).toBe(true);
  });

  it('takes held hands and upgrades; there is no off hand in the system', () => {
    const items = (more: Record<string, unknown>) => ({
      ...minimal,
      items: [{ slug: 'quilted-armor', ...more }],
    });
    const parsed = sf2eBuildPlanSchema.parse(
      items({ equipped: true, held: 'both', upgrades: ['force-field-tactical'] })
    );
    expect(parsed.items[0]).toMatchObject({ held: 'both', upgrades: ['force-field-tactical'] });
    expect(sf2eBuildPlanSchema.safeParse(items({ held: 'offhand' })).success).toBe(false);
    expect(sf2eBuildPlanSchema.safeParse(items({ upgrades: ['Force Field'] })).success).toBe(false);
  });

  it('takes chosen ancestry flaws as attributes', () => {
    const plan = (flaws: unknown) => ({ ...minimal, boosts: { ancestry: ['dex'], flaws } });
    expect(sf2eBuildPlanSchema.parse(plan(['str'])).boosts.flaws).toEqual(['str']);
    expect(sf2eBuildPlanSchema.safeParse(plan(['strength'])).success).toBe(false);
  });

  it('takes the item grades of the system and refuses others', () => {
    for (const grade of [
      'commercial',
      'tactical',
      'advanced',
      'superior',
      'elite',
      'ultimate',
      'paragon',
    ]) {
      const plan = sf2eBuildPlanSchema.parse({
        ...minimal,
        items: [{ slug: 'laser-pistol', grade }],
      });
      expect(plan.items[0].grade).toBe(grade);
    }
    const parsed = sf2eBuildPlanSchema.safeParse({
      ...minimal,
      items: [{ slug: 'laser-pistol', grade: 'Tactical' }],
    });
    expect(parsed.success).toBe(false);
    expect(!parsed.success && parsed.error.issues[0].path).toEqual(['items', 0, 'grade']);
  });

  it('takes alternate ancestry boosts', () => {
    const plan = sf2eBuildPlanSchema.parse({
      ...minimal,
      boosts: { ancestry: ['cha', 'str'], alternateAncestry: true },
    });
    expect(plan.boosts).toEqual({
      ancestry: ['cha', 'str'],
      background: [],
      levels: {},
      alternateAncestry: true,
    });
  });

  it('takes feat slots left open by group and level, and refuses anything else in them', () => {
    const openSlots = [
      { group: 'skill', level: 4 },
      { group: 'archetype', level: 2 },
    ];
    expect(sf2eBuildPlanSchema.parse({ ...minimal, openSlots }).openSlots).toEqual(openSlots);
    expect(sf2eBuildPlanSchema.parse(minimal)).not.toHaveProperty('openSlots');
    const issue = (slot: unknown) => {
      const parsed = sf2eBuildPlanSchema.safeParse({ ...minimal, openSlots: [slot] });
      return parsed.success ? null : parsed.error.issues[0];
    };
    expect(issue({ group: 'wizardry', level: 2 })?.path).toEqual(['openSlots', 0, 'group']);
    expect(issue({ group: 'skill', level: 21 })?.path).toEqual(['openSlots', 0, 'level']);
    expect(issue({ group: 'skill' })?.path).toEqual(['openSlots', 0, 'level']);
    expect(issue({ group: 'skill', level: 4, slug: 'toughness' })?.message).toMatch(
      /Unrecognized key\(s\).*'slug'/
    );
  });
});

describe('sf2e-build-character input', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'sf2e-plan-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('takes jsonPayload as an object', async () => {
    const { tools, query } = makeTools();
    const result = await tools.handleBuildCharacter({ jsonPayload: minimal });
    expect(query.mock.calls[0][1].plan.name).toBe('Vex');
    expect(result.source).toBe('jsonPayload');
  });

  it('takes jsonPayload as a JSON string', async () => {
    const { tools, query } = makeTools();
    await tools.handleBuildCharacter({ jsonPayload: JSON.stringify(minimal) });
    expect(query.mock.calls[0][1].plan.class).toBe('soldier');
  });

  it('refuses a jsonPayload string that is not JSON', async () => {
    const { tools, query } = makeTools();
    await expect(tools.handleBuildCharacter({ jsonPayload: '{ name: Vex' })).rejects.toThrow(
      'Payload is not valid JSON.'
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('reads the plan from filePath', async () => {
    const file = path.join(dir, 'operative.json');
    await writeFile(file, JSON.stringify(await fixture('operative')));
    const { tools, query } = makeTools();

    const result = await tools.handleBuildCharacter({ filePath: file, dry_run: true });

    expect(query.mock.calls[0][1].plan.class).toBe('operative');
    expect(result.source).toBe(`file:${file}`);
    expect(result.dryRun).toBe(true);
  });

  it('refuses a filePath that is not a .json file, including the DSA5 .tdc', async () => {
    const { tools, query } = makeTools();
    for (const name of ['plan.txt', 'plan.tdc']) {
      const file = path.join(dir, name);
      await writeFile(file, JSON.stringify(minimal));
      await expect(tools.handleBuildCharacter({ filePath: file })).rejects.toThrow(
        'The build plan file must be a .json file'
      );
    }
    expect(query).not.toHaveBeenCalled();
  });

  it('needs exactly one of jsonPayload and filePath', async () => {
    const { tools, query } = makeTools();
    await expect(tools.handleBuildCharacter({})).rejects.toThrow(/either jsonPayload or filePath/);
    await expect(
      tools.handleBuildCharacter({ jsonPayload: minimal, filePath: path.join(dir, 'x.json') })
    ).rejects.toThrow(/either jsonPayload or filePath/);
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses unknown arguments with a readable message', async () => {
    const { tools } = makeTools();
    await expect(
      tools.handleBuildCharacter({ jsonPayload: minimal, dryRun: true })
    ).rejects.toThrow(/Invalid arguments: .*'dryRun'/);
  });

  it('refuses replace without an actor before doing anything', async () => {
    const { tools, query } = makeTools();
    await expect(
      tools.handleBuildCharacter({ jsonPayload: minimal, replace: true })
    ).rejects.toThrow('replace needs actor: the character to rebuild');
    expect(query).not.toHaveBeenCalled();
  });
});

describe('sf2e-build-character forwarding', () => {
  it('forwards the parsed plan and options to the module query', async () => {
    const { tools, query } = makeTools();
    await tools.handleBuildCharacter({
      jsonPayload: minimal,
      actor: 'Vex',
      replace: true,
      dry_run: true,
      folder: 'Party',
    });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      'foundry-mcp-bridge.sf2e-build-character',
      {
        plan: sf2eBuildPlanSchema.parse(minimal),
        actorIdentifier: 'Vex',
        replace: true,
        dryRun: true,
        folder: 'Party',
      },
      { timeoutMs: SF2E_BUILD_TIMEOUT_MS }
    );
  });

  it('waits long enough for a failed build and its restore', async () => {
    const { tools, query } = makeTools();
    await tools.handleBuildCharacter({ jsonPayload: minimal });
    expect(query.mock.calls[0][2]).toEqual({ timeoutMs: 120_000 });
  });

  it("explains the connector's query timeout: the build may still be running", async () => {
    // FoundryClient.query wraps FoundryConnector.query's own timeout error like this.
    const { tools } = makeTools(async () => {
      throw new Error(
        'Query foundry-mcp-bridge.sf2e-build-character failed: ' +
          'Query timeout: foundry-mcp-bridge.sf2e-build-character'
      );
    });
    await expect(tools.handleBuildCharacter({ jsonPayload: minimal })).rejects.toThrow(
      /Query timeout: foundry-mcp-bridge\.sf2e-build-character\. The build did not answer within 120 s and may still be running in Foundry .*a second build of the same actor is refused while the first one runs\.$/
    );
  });

  it('passes other errors that mention a timeout through unchanged', async () => {
    const message =
      'Query foundry-mcp-bridge.sf2e-build-character failed: Character build failed: ' +
      'socket timeout while creating items. The new actor was deleted again.';
    const { tools } = makeTools(async () => {
      throw new Error(message);
    });
    const error = await tools.handleBuildCharacter({ jsonPayload: minimal }).catch(e => e);
    expect(error.message).toBe(message);
  });

  it('defaults to a real build of a new actor, without replace', async () => {
    const { tools, query } = makeTools();
    await tools.handleBuildCharacter({ jsonPayload: minimal });
    expect(query.mock.calls[0][1]).toMatchObject({
      actorIdentifier: undefined,
      replace: false,
      dryRun: false,
      folder: undefined,
    });
  });

  it('returns the module report with a short summary of the character', async () => {
    const { tools } = makeTools();
    const result = await tools.handleBuildCharacter({ jsonPayload: await fixture('mystic') });
    expect(result.character).toEqual({
      name: expect.any(String),
      level: 4,
      class: 'mystic',
      ancestry: expect.any(String),
    });
    expect(result.actor).toEqual({ id: 'a1', name: result.character.name });
    expect(result.unresolved).toEqual([]);
  });

  it('throws when the module refuses the request', async () => {
    const { tools } = makeTools(async () => ({ error: 'Access denied', success: false }));
    await expect(tools.handleBuildCharacter({ jsonPayload: minimal })).rejects.toThrow(
      'Character build refused: Access denied'
    );
  });

  it('passes a module error through', async () => {
    const { tools } = makeTools(async () => {
      throw new Error('Character build failed: boom. The new actor was deleted again.');
    });
    await expect(tools.handleBuildCharacter({ jsonPayload: minimal })).rejects.toThrow(
      /The new actor was deleted again/
    );
  });
});

describe('sf2e-build-character description', () => {
  it('its example plan is a valid plan, and the help stays short', () => {
    const { tools } = makeTools();
    const [definition] = tools.getToolDefinitions();
    const example = /skills shortened\): (\{.*\})\. Example plans for every class/.exec(
      definition.description
    );
    expect(example).not.toBeNull();
    const parsed = sf2eBuildPlanSchema.safeParse(JSON.parse(example![1]));
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    // Sent with every tools/list.
    expect(definition.description.length).toBeLessThan(3500);
  });
});

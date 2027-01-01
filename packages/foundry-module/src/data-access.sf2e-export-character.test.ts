/**
 * sf2eExportCharacter and its query handler: which actor is exported (by id or an exact,
 * unique name; characters only, sf2e only), the GM check, and that the export result is
 * what the exporter makes of that actor.
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FoundryDataAccess } from './data-access.js';
import { QueryHandlers } from './queries.js';
import { Sf2eCharacterBuilder, type Sf2eBuildPlan } from './sf2e-character-builder.js';
import { FakeSf2eWorld, type CompendiumFixture } from './sf2e-fake-world.test.helpers.js';
import { realSf2eSource } from './sf2e-real-source.test.helpers.js';

const COMPENDIUM: CompendiumFixture = JSON.parse(
  readFileSync(new URL('./fixtures/sf2e-compendium.json', import.meta.url), 'utf8')
);
const SOLDIER: Sf2eBuildPlan = JSON.parse(
  readFileSync(new URL('./fixtures/sf2e-plan-soldier.json', import.meta.url), 'utf8')
);

/** A world with a built soldier "Test Soldier" and whatever other actors a test adds. */
async function setup(options: { system?: string; isGM?: boolean } = {}) {
  const world = new FakeSf2eWorld(COMPENDIUM);
  world.install();
  const soldier = realSf2eSource(world.createActor({ name: 'Blank' }));
  await new Sf2eCharacterBuilder(SOLDIER, { dryRun: false }).build(soldier);
  const actors: any[] = [soldier];
  Object.assign(actors, { get: (id: string) => actors.find(a => a.id === id) });
  const game = (globalThis as any).game;
  Object.assign(game, {
    world: { id: 'world-1' },
    user: { id: 'user-1', name: 'GM', isGM: options.isGM ?? true },
    system: { id: options.system ?? 'sf2e' },
    settings: { get: vi.fn(() => true) },
    actors,
  });
  vi.stubGlobal('Hooks', { on: vi.fn() });
  return { world, soldier, actors, dataAccess: new FoundryDataAccess() };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sf2eExportCharacter', () => {
  it('exports the character found by exact name, and by id', async () => {
    const { soldier, dataAccess } = await setup();
    const byName = await dataAccess.sf2eExportCharacter({ actorIdentifier: 'Test Soldier' });
    expect(byName.actor).toEqual({ id: soldier.id, name: 'Test Soldier' });
    expect(byName.plan.class).toBe('soldier');
    expect(byName.plan.feats.map(f => f.slug)).toEqual(SOLDIER.feats.map(f => f.slug));
    expect(byName.check?.ok).toBe(true);
    const byId = await dataAccess.sf2eExportCharacter({ actorIdentifier: soldier.id });
    expect(byId.plan).toEqual(byName.plan);
  });

  it('refuses a name two actors have, naming their ids', async () => {
    const { world, soldier, actors, dataAccess } = await setup();
    const twin = world.createActor({ name: 'Test Soldier' });
    actors.push(twin);
    await expect(
      dataAccess.sf2eExportCharacter({ actorIdentifier: 'Test Soldier' })
    ).rejects.toThrow(`2 actors are named "Test Soldier"; pass the id of the one you mean`);
    await expect(
      dataAccess.sf2eExportCharacter({ actorIdentifier: 'Test Soldier' })
    ).rejects.toThrow(`${soldier.id}, ${twin.id}`);
  });

  it('refuses an unknown actor, a non-character and another system', async () => {
    const { world, actors, dataAccess } = await setup();
    await expect(dataAccess.sf2eExportCharacter({ actorIdentifier: 'Nobody' })).rejects.toThrow(
      'No actor with id or exact name "Nobody"'
    );
    const npc = world.createActor({ name: 'Space Goblin' });
    npc.type = 'npc';
    actors.push(npc);
    await expect(
      dataAccess.sf2eExportCharacter({ actorIdentifier: 'Space Goblin' })
    ).rejects.toThrow('Space Goblin is a npc, not a character');
    await expect(dataAccess.sf2eExportCharacter({ actorIdentifier: '' })).rejects.toThrow(
      'actorIdentifier is required'
    );

    const pf2e = await setup({ system: 'pf2e' });
    await expect(
      pf2e.dataAccess.sf2eExportCharacter({ actorIdentifier: 'Test Soldier' })
    ).rejects.toThrow('Starfinder 2e character exports need the sf2e system (active: pf2e)');
  });

  it('changes nothing', async () => {
    const { soldier, dataAccess } = await setup();
    const before = JSON.stringify(soldier.toObject());
    soldier.update.mockClear();
    soldier.createEmbeddedDocuments.mockClear();
    await dataAccess.sf2eExportCharacter({ actorIdentifier: 'Test Soldier' });
    expect(JSON.stringify(soldier.toObject())).toBe(before);
    expect(soldier.update).not.toHaveBeenCalled();
    expect(soldier.createEmbeddedDocuments).not.toHaveBeenCalled();
    expect(soldier.deleteEmbeddedDocuments).not.toHaveBeenCalled();
  });
});

describe('the sf2e-export-character query', () => {
  function register(): Record<string, (...args: any[]) => any> {
    (globalThis as any).CONFIG.queries = {};
    const handlers = new QueryHandlers();
    handlers.registerHandlers();
    return (globalThis as any).CONFIG.queries;
  }

  it('is registered and answers a GM with the export', async () => {
    const { soldier } = await setup();
    const result = await register()['foundry-mcp-bridge.sf2e-export-character']({
      actorIdentifier: 'Test Soldier',
    });
    expect(result.actor).toEqual({ id: soldier.id, name: 'Test Soldier' });
    expect(result.plan.name).toBe('Test Soldier');
  });

  it('refuses a player, through the query guard and in the handler', async () => {
    await setup({ isGM: false });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const query = register()['foundry-mcp-bridge.sf2e-export-character'];
    await expect(
      query({ actorIdentifier: 'Test Soldier' }, { user: { isGM: false, name: 'Player' } })
    ).rejects.toThrow('Access denied');
    await expect(query({ actorIdentifier: 'Test Soldier' })).resolves.toEqual({
      error: 'Access denied',
      success: false,
    });
  });
});

/**
 * sf2eBuildCharacter: the guards around the Starfinder 2e builder (system check, refusing
 * to overwrite a built character, dry run) and what happens when a build fails part way:
 * a new actor is deleted again, an existing one is put back exactly as it was.
 *
 * The builder needs the sf2e compendiums for real ABC items, so most tests stub its
 * build(); the plan check runs for real (with no compendium, a plan without slugs passes
 * and any slug is unresolved). Builds against real compendium documents are in
 * sf2e-character-builder.build.test.ts.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { FoundryDataAccess } from './data-access.js';
import { Sf2eCharacterBuilder, type Sf2eBuildPlan } from './sf2e-character-builder.js';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

/** An embedded collection: iterable like an array, with Foundry's get() and size. */
class FakeCollection extends Array<any> {
  get(id: string) {
    return this.find(doc => doc.id === id);
  }
  get size() {
    return this.length;
  }
}

function makeItem(source: any) {
  const item: any = { ...clone(source), id: source._id };
  // JSON cloning drops the mock functions; the id goes back to _id as in Foundry's source.
  item.toObject = () => {
    const source = clone(item);
    delete source.id;
    return { ...source, _id: item.id };
  };
  item.update = vi.fn(async (data: any) => Object.assign(item, data));
  return item;
}

let nextId = 1;

/**
 * A character actor with Foundry's update semantics where they matter here: an update with
 * recursive: false replaces top-level fields, and an `items` array replaces the collection.
 */
function createActor(
  data: any,
  opts: { dropCreated?: boolean; onCreate?: (actor: any, docs: any[]) => void } = {}
) {
  const actor: any = {
    id: data._id ?? `actor-${nextId++}`,
    name: data.name,
    type: data.type ?? 'character',
    folder: data.folder ?? null,
    ownership: clone(data.ownership ?? { default: 0 }),
    img: data.img ?? 'icons/svg/mystery-man.svg',
    system: clone(data.system ?? { attributes: { hp: { value: 0, max: 0 } } }),
    flags: clone(data.flags ?? {}),
    prototypeToken: clone(data.prototypeToken ?? { name: data.name, texture: { src: '' } }),
    items: new FakeCollection(),
  };
  for (const item of data.items ?? []) actor.items.push(makeItem(item));

  actor.toObject = () =>
    clone({
      _id: actor.id,
      name: actor.name,
      type: actor.type,
      img: actor.img,
      system: actor.system,
      flags: actor.flags,
      prototypeToken: actor.prototypeToken,
      items: actor.items.map((i: any) => i.toObject()),
    });
  actor.update = vi.fn(async (changes: any, options: any = {}) => {
    for (const [key, value] of Object.entries(clone(changes))) {
      if (key === 'items' && options.recursive === false) {
        actor.items.length = 0;
        for (const source of value as any[]) actor.items.push(makeItem(source));
      } else if (key === '_id') {
        continue;
      } else if (!key.includes('.')) {
        actor[key] = value;
      }
    }
    return actor;
  });
  actor.createEmbeddedDocuments = vi.fn(async (_type: string, docs: any[], options: any = {}) => {
    if (opts.dropCreated) return [];
    opts.onCreate?.(actor, docs);
    return docs.map(doc => {
      const item = makeItem({
        ...doc,
        _id: options.keepId && doc._id ? doc._id : `item-${nextId++}`,
      });
      actor.items.push(item);
      return item;
    });
  });
  actor.deleteEmbeddedDocuments = vi.fn(async (_type: string, ids: string[]) => {
    const gone = actor.items.filter((i: any) => ids.includes(i.id));
    const kept = actor.items.filter((i: any) => !ids.includes(i.id));
    actor.items.length = 0;
    actor.items.push(...kept);
    return gone;
  });
  actor.delete = vi.fn(async () => actor);
  return actor;
}

function setupFoundry(options: { system?: string; dropCreated?: boolean; folders?: any[] } = {}) {
  const actors: any[] = [];
  Object.assign(actors, { get: (id: string) => actors.find(a => a.id === id) });
  const folders: any[] = options.folders ?? [
    { id: 'folder-1', name: 'Foundry MCP Imported Actors', type: 'Actor' },
  ];
  Object.assign(folders, { get: (id: string) => folders.find(f => f.id === id) });
  const create = vi.fn(async (data: any) => {
    const actor = createActor(data, { dropCreated: options.dropCreated });
    // sf2e's Actor._preCreate makes every new character LIMITED for players, whatever the
    // creation data says; only a later update can change it.
    if (actor.type === 'character') actor.ownership = { ...actor.ownership, default: 1 };
    // Deleting a world actor takes it out of game.actors.
    actor.delete = vi.fn(async () => {
      actors.splice(actors.indexOf(actor), 1);
      return actor;
    });
    actors.push(actor);
    return actor;
  });

  vi.stubGlobal('Hooks', { on: vi.fn() });
  vi.stubGlobal('Actor', { create });
  vi.stubGlobal('Folder', {
    create: vi.fn(async (data: any) => {
      const folder: any = { ...data, id: `folder-${nextId++}`, children: [] };
      folder.delete = vi.fn(async () => {
        folders.splice(folders.indexOf(folder), 1);
        return folder;
      });
      folders.push(folder);
      return folder;
    }),
  });
  vi.stubGlobal('CONFIG', { PF2E: { skills: {} } });
  vi.stubGlobal('game', {
    ready: true,
    world: { id: 'world-1' },
    user: { id: 'user-1', name: 'GM', isGM: true },
    system: { id: options.system ?? 'sf2e' },
    settings: { get: vi.fn(() => true) },
    actors,
    packs: [],
    folders,
  });

  const dataAccess = new FoundryDataAccess();
  // Wait for other modules' late writes only briefly in tests.
  (dataAccess as any).sf2eSettleMs = 5;
  return { actors, create, folders, dataAccess };
}

function plan(overrides: Partial<Sf2eBuildPlan> = {}): Sf2eBuildPlan {
  return {
    name: 'Test Envoy',
    level: 4,
    ancestry: null,
    heritage: null,
    background: null,
    class: null,
    boosts: { ancestry: [], background: [], levels: { '1': ['str', 'dex', 'con', 'cha'] } },
    skillSteps: {},
    loreSteps: {},
    feats: [],
    spells: [],
    items: [],
    ...overrides,
  };
}

/** An already built character: class and a granted feature, plus some data of its own. */
function builtActor() {
  return createActor({
    _id: 'actor-built',
    name: 'Kesh',
    img: 'portraits/kesh.webp',
    system: { details: { level: { value: 3 } }, attributes: { hp: { value: 20, max: 30 } } },
    flags: { sf2e: { envoy: { note: 'kept' } } },
    prototypeToken: { name: 'Kesh', texture: { src: 'tokens/kesh.webp' } },
    items: [
      { _id: 'cls00000000001', name: 'Envoy', type: 'class', system: { items: { a: {} } } },
      { _id: 'feat0000000001', name: 'Get Em', type: 'feat', system: {} },
      { _id: 'gear0000000001', name: 'Laser Pistol', type: 'weapon', system: {} },
    ],
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('FoundryDataAccess.sf2eBuildCharacter guards', () => {
  it('refuses to run outside the sf2e system', async () => {
    const { dataAccess, create } = setupFoundry({ system: 'pf2e' });
    const apply = vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply');

    await expect(dataAccess.sf2eBuildCharacter({ plan: plan() })).rejects.toThrow(
      /sf2e system \(active: pf2e\)/
    );
    expect(create).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it('refuses an already built character without replace and changes nothing', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);
    const apply = vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply');

    await expect(
      dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh' })
    ).rejects.toThrow(/^Kesh already has 3 item\(s\) \(Envoy\)\. Pass replace to clear them/);
    expect(apply).not.toHaveBeenCalled();
    expect(actor.update).not.toHaveBeenCalled();
    expect(actor.deleteEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.items.map((i: any) => i.id)).toHaveLength(3);
  });

  it('refuses an actor that is not a character, and an unknown actor', async () => {
    const { dataAccess, actors } = setupFoundry();
    actors.push(createActor({ _id: 'npc-1', name: 'Goon', type: 'npc' }));

    await expect(
      dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Goon' })
    ).rejects.toThrow(/Goon is a npc, not a character/);
    await expect(
      dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Nobody' })
    ).rejects.toThrow(/No actor with id or exact name "Nobody"/);
  });

  it('dry run reports what it would do and changes nothing, even with replace', async () => {
    const { dataAccess, actors, create } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);

    const report = await dataAccess.sf2eBuildCharacter({
      plan: plan({ ancestry: 'pahtra', class: 'envoy' }),
      actorIdentifier: 'actor-built',
      replace: true,
      dryRun: true,
    });

    expect(report.dryRun).toBe(true);
    // No compendium in this world, so nothing resolves; the report says so.
    expect(report.ok).toBe(false);
    expect(report.problems).toEqual([
      'ancestry "pahtra" matches nothing in the compendiums',
      'class "envoy" matches nothing in the compendiums',
    ]);
    expect(report.unresolved).toEqual(
      expect.arrayContaining([
        { kind: 'ancestry', slug: 'pahtra' },
        { kind: 'class', slug: 'envoy' },
      ])
    );
    expect(create).not.toHaveBeenCalled();
    expect(actor.update).not.toHaveBeenCalled();
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.deleteEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.items).toHaveLength(3);
  });

  it('dry run works with write operations disabled; a real build is refused', async () => {
    const { dataAccess, actors, create } = setupFoundry();
    // The module setting that allows write operations is off.
    (game as any).settings.get = vi.fn(() => false);
    const actor = builtActor();
    actors.push(actor);

    const report = await dataAccess.sf2eBuildCharacter({
      plan: plan(),
      actorIdentifier: 'Kesh',
      replace: true,
      dryRun: true,
    });
    expect(report.dryRun).toBe(true);
    expect(report.actor).toEqual({ id: 'actor-built', name: 'Kesh' });

    await expect(
      dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true })
    ).rejects.toThrow(/^Access denied - feature is disabled: Create Actor is disabled/);
    await expect(dataAccess.sf2eBuildCharacter({ plan: plan() })).rejects.toThrow(/^Access denied/);
    expect(create).not.toHaveBeenCalled();
    expect(actor.deleteEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.update).not.toHaveBeenCalled();
  });

  it('dry run without an actor creates none', async () => {
    const { dataAccess, create } = setupFoundry();
    const report = await dataAccess.sf2eBuildCharacter({ plan: plan(), dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(report.actor).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('FoundryDataAccess.sf2eBuildCharacter failure handling', () => {
  it('deletes a newly created actor when the build throws, and says so', async () => {
    const { dataAccess, create } = setupFoundry();
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockRejectedValue(
      new Error('class item rejected')
    );

    const error = await dataAccess.sf2eBuildCharacter({ plan: plan() }).catch(e => e);

    expect(create).toHaveBeenCalledTimes(1);
    const created = await create.mock.results[0].value;
    expect(created.delete).toHaveBeenCalledTimes(1);
    expect(error.message).toBe(
      'Character build failed: class item rejected. The new actor was deleted again.'
    );
  });

  it('restores an existing actor on replace when the build throws part way', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);
    const before = actor.toObject();

    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockImplementation(async (a: any) => {
      // What a real build does before it fails: rename, change data and flags, add items.
      await a.update({ name: 'Half Built', system: { details: { level: { value: 4 } } } });
      a.flags = { sf2e: { envoy: { tradition: 'none' } } };
      await a.createEmbeddedDocuments('Item', [{ name: 'Pahtra', type: 'ancestry' }]);
      throw new Error('Foundry rejected 1 of 1 items (Envoy)');
    });

    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true })
      .catch(e => e);

    // Replace cleared the old items before building.
    expect(actor.deleteEmbeddedDocuments).toHaveBeenCalledWith(
      'Item',
      ['cls00000000001', 'feat0000000001', 'gear0000000001'],
      expect.anything()
    );
    // Everything is back: same item ids and data, name, system, flags, token.
    expect(actor.toObject()).toEqual(before);
    expect(actor.items.map((i: any) => i.id)).toEqual([
      'cls00000000001',
      'feat0000000001',
      'gear0000000001',
    ]);
    // Restored as stored, not recreated through createEmbeddedDocuments (which would run
    // the system's grant workflow again and duplicate granted features).
    const restoreCall = actor.update.mock.calls.at(-1);
    expect(restoreCall[0]).toEqual(before);
    expect(restoreCall[1]).toMatchObject({ diff: false, recursive: false });
    expect(actor.createEmbeddedDocuments).toHaveBeenCalledTimes(1);
    expect(actor.delete).not.toHaveBeenCalled();
    expect(error.message).toBe(
      'Character build failed: Foundry rejected 1 of 1 items (Envoy). ' +
        'Kesh was restored to how it was before the build.'
    );
  });

  it('restores an existing empty actor filled without replace', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = createActor({ _id: 'actor-empty', name: 'New Hero' });
    actors.push(actor);
    const before = actor.toObject();
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockImplementation(async (a: any) => {
      await a.update({ name: 'Test Envoy' });
      throw new Error('boom');
    });

    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'New Hero' })
      .catch(e => e);

    expect(actor.toObject()).toEqual(before);
    expect(error.message).toMatch(/New Hero was restored to how it was before the build\.$/);
  });

  it('says so when the restore fails too', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockRejectedValue(new Error('boom'));
    actor.update.mockRejectedValue(new Error('socket closed'));

    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true })
      .catch(e => e);

    const backup = actors.find(a => a.id !== 'actor-built');
    expect(error.message).toBe(
      'Character build failed: boom. Restoring the actor failed too (socket closed); ' +
        'a copy of the actor before the build is in folder "sf2e builder backups": ' +
        `${backup.name} (${backup.id}).`
    );
  });

  it('a successful replace returns the report and does not restore', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockImplementation(async (a: any) => {
      await a.createEmbeddedDocuments('Item', [{ name: 'Envoy', type: 'class' }]);
    });

    const report = await dataAccess.sf2eBuildCharacter({
      plan: plan(),
      actorIdentifier: 'Kesh',
      replace: true,
    });

    expect(report.actor).toEqual({ id: 'actor-built', name: 'Kesh' });
    expect(report.ok).toBe(true);
    // Only the current values were set; the copy was not applied.
    expect(actor.update.mock.calls.map((c: any[]) => Object.keys(c[0]))).toEqual([
      [
        'system.resources.heroPoints.value',
        'system.resources.focus.value',
        'system.attributes.hp.value',
      ],
    ]);
    expect(actor.items.map((i: any) => i.name)).toEqual(['Envoy']);
    expect(actor.items[0].id).not.toBe('cls00000000001');
  });
});

describe('Sf2eCharacterBuilder through sf2eBuildCharacter (no compendium needed)', () => {
  it('creates custom items as plain items with an escaped description', async () => {
    const { dataAccess, create } = setupFoundry();

    const report = await dataAccess.sf2eBuildCharacter({
      plan: plan({
        customItems: [
          { name: 'Lucky Coin', type: 'treasure', description: 'Shiny <b>& old</b>', quantity: 2 },
          { name: 'Map', type: 'equipment' },
        ],
      }),
    });

    const actor = await create.mock.results[0].value;
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Test Envoy', type: 'character', folder: 'folder-1' })
    );
    const coin = actor.items.find((i: any) => i.name === 'Lucky Coin');
    expect(coin.type).toBe('treasure');
    expect(coin.system.quantity).toBe(2);
    expect(coin.system.description.value).toBe('<p>Shiny &lt;b&gt;&amp; old&lt;/b&gt;</p>');
    const map = actor.items.find((i: any) => i.name === 'Map');
    expect(map.system.quantity).toBe(1);
    expect(map.system.description).toBeUndefined();
    expect(report.notes).toContain('Added 2 item(s) not from a compendium: Lucky Coin, Map');
    expect(actor.delete).not.toHaveBeenCalled();
  });

  it('fails when Foundry silently creates fewer items than asked, and cleans up', async () => {
    const { dataAccess, create } = setupFoundry({ dropCreated: true });

    const error = await dataAccess
      .sf2eBuildCharacter({
        plan: plan({ customItems: [{ name: 'Homebrew Widget', type: 'equipment' }] }),
      })
      .catch(e => e);

    expect(error.message).toMatch(
      /^Character build failed: Foundry rejected 1 of 1 items \(Homebrew Widget\); see the browser console/
    );
    expect(error.message).toMatch(/The new actor was deleted again\.$/);
    const actor = await create.mock.results[0].value;
    expect(actor.delete).toHaveBeenCalledTimes(1);
  });
});

describe('FoundryDataAccess.sf2eBuildCharacter reports after the build, outside the rollback', () => {
  /** An empty character to fill; the real builder runs (the plan needs no compendium). */
  function emptyActor(data: any = {}) {
    const { dataAccess, actors } = setupFoundry();
    const actor = createActor({ _id: 'actor-empty', name: 'New Hero', ...data });
    actors.push(actor);
    return { dataAccess, actor };
  }
  const restores = (actor: any) =>
    actor.update.mock.calls.filter((c: any[]) => c[1]?.recursive === false).length;

  it('reads stats defensively: a character without HP data still gets its report', async () => {
    const { dataAccess, actor } = emptyActor({ system: { details: { level: { value: 1 } } } });

    const report = await dataAccess.sf2eBuildCharacter({
      plan: plan(),
      actorIdentifier: 'actor-empty',
    });

    expect(report.ok).toBe(true);
    expect(report.stats).toMatchObject({ hp: { value: null, max: null } });
    expect(restores(actor)).toBe(0);
    expect(actor.name).toBe('Test Envoy');
  });

  it('keeps a complete build when reading its statistics throws, with a note', async () => {
    const { dataAccess, actor } = emptyActor();
    // Prepared data the system failed to compute: its getter throws.
    Object.defineProperty(actor, 'skills', {
      get() {
        throw new TypeError("Cannot read properties of undefined (reading 'rank')");
      },
    });

    const report = await dataAccess.sf2eBuildCharacter({
      plan: plan(),
      actorIdentifier: 'actor-empty',
    });

    expect(report.stats).toBeUndefined();
    expect(report.notes).toContain(
      'The character is built, but its statistics could not be read for this report ' +
        "(Cannot read properties of undefined (reading 'rank')); check them on the sheet."
    );
    expect(restores(actor)).toBe(0);
    expect(actor.name).toBe('Test Envoy');
  });

  it('keeps a complete build when setting the current values fails, with a note', async () => {
    const { dataAccess, actor } = emptyActor();
    const realUpdate = actor.update;
    actor.update = vi.fn(async (changes: any, options: any) => {
      if ('system.resources.heroPoints.value' in changes) throw new Error('socket closed');
      return realUpdate(changes, options);
    });

    const report = await dataAccess.sf2eBuildCharacter({
      plan: plan(),
      actorIdentifier: 'actor-empty',
    });

    expect(report.notes).toContain(
      'The character is built, but setting its current HP, Hero Points and Focus Points ' +
        'failed (socket closed); set them on the sheet.'
    );
    expect(report.stats).toBeDefined();
    expect(restores(actor)).toBe(0);
    expect(actor.name).toBe('Test Envoy');
  });
});

describe('FoundryDataAccess.sf2eBuildCharacter checks the plan before changing anything', () => {
  it('refuses a rebuild with an unresolvable class: nothing deleted, nothing changed', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);
    const before = actor.toObject();
    const apply = vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply');

    const error = await dataAccess
      .sf2eBuildCharacter({
        plan: plan({ class: 'soldiar' }),
        actorIdentifier: 'Kesh',
        replace: true,
      })
      .catch(e => e);

    expect(error.message).toBe(
      'Character build refused: The build plan cannot be applied completely: class "soldiar" ' +
        'matches nothing in the compendiums. Run it with dry_run for the full report. ' +
        'Nothing was changed.'
    );
    expect(apply).not.toHaveBeenCalled();
    expect(actor.deleteEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.update).not.toHaveBeenCalled();
    expect(actor.toObject()).toEqual(before);
  });

  it('creates no actor for a plan that cannot be applied completely', async () => {
    const { dataAccess, create } = setupFoundry();
    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan({ ancestry: 'pahtra' }) })
      .catch(e => e);
    expect(error.message).toMatch(/^Character build refused: .*ancestry "pahtra" matches nothing/);
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses to fill an actor that has items without replace', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = createActor({
      _id: 'actor-gear',
      name: 'Geared',
      items: [{ _id: 'gear0000000001', name: 'Laser Pistol', type: 'weapon', system: {} }],
    });
    actors.push(actor);
    await expect(
      dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Geared' })
    ).rejects.toThrow(/Geared already has 1 item\(s\)\. Pass replace/);
    expect(actor.update).not.toHaveBeenCalled();
  });

  it('refuses a name two actors share, and takes the id', async () => {
    const { dataAccess, actors } = setupFoundry();
    actors.push(
      createActor({ _id: 'twin-1', name: 'Twin' }),
      createActor({ _id: 'twin-2', name: 'Twin' })
    );
    await expect(
      dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Twin', dryRun: true })
    ).rejects.toThrow(
      /2 actors are named "Twin"; pass the id of the one you mean \(twin-1, twin-2\)/
    );
    const report = await dataAccess.sf2eBuildCharacter({
      plan: plan(),
      actorIdentifier: 'twin-2',
      dryRun: true,
    });
    expect(report.actor?.id).toBe('twin-2');
  });

  it('removes the folder it created for a new actor whose build failed', async () => {
    const { dataAccess, create, folders } = setupFoundry({ folders: [] });
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockRejectedValue(new Error('boom'));

    await dataAccess.sf2eBuildCharacter({ plan: plan(), folder: 'New Crew' }).catch(e => e);

    const folder = await (Folder as any).create.mock.results[0].value;
    expect(folder.name).toBe('New Crew');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ folder: folder.id }));
    expect(folder.delete).toHaveBeenCalledTimes(1);
    expect(folders).toHaveLength(0);
  });
});

describe('FoundryDataAccess.sf2eBuildCharacter keeps a backup actor while it changes one', () => {
  const backupsOf = (actors: any[]) =>
    actors.filter(a => a.flags?.['foundry-mcp-bridge']?.sf2eBuildBackup);

  it('saves a GM-only, flagged copy in the backups folder before deleting anything', async () => {
    const { dataAccess, actors, folders } = setupFoundry();
    const actor = builtActor();
    actor.ownership = { default: 0, 'player-1': 3 };
    actors.push(actor);
    const before = actor.toObject();
    let seen: any = null;
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockImplementation(async () => {
      // What is in the world mid-build, e.g. when the GM's tab reloads now.
      const [backup] = backupsOf(actors);
      seen = { backup, folder: folders.find(f => f.id === backup?.folder) };
      seen.items = backup?.items.map((i: any) => i.toObject());
      seen.actorItems = actor.items.length;
    });

    await dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true });

    expect(seen.actorItems).toBe(0);
    expect(seen.backup.name).toMatch(/^Kesh \(backup \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\)$/);
    expect(seen.folder.name).toBe('sf2e builder backups');
    // sf2e creates characters LIMITED for players; the backup is set back to GM only.
    expect(seen.backup.ownership).toEqual({ default: 0 });
    expect(seen.backup.flags['foundry-mcp-bridge'].sf2eBuildBackup).toEqual({
      sourceActorId: 'actor-built',
      createdAt: expect.any(String),
    });
    // The rest is the actor as it was.
    expect(seen.backup.flags.sf2e).toEqual(before.flags.sf2e);
    expect(seen.backup.system).toEqual(before.system);
    expect(seen.backup.img).toBe('portraits/kesh.webp');
    expect(seen.items).toEqual(before.items);
    expect(seen.backup.id).not.toBe('actor-built');
    // Done: the backup and its folder are gone.
    expect(backupsOf(actors)).toHaveLength(0);
    expect(folders.find(f => f.name === 'sf2e builder backups')).toBeUndefined();
  });

  it('deletes the backup after a successful restore', async () => {
    const { dataAccess, actors, folders } = setupFoundry();
    actors.push(builtActor());
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockRejectedValue(new Error('boom'));

    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true })
      .catch(e => e);

    expect(error.message).toMatch(/Kesh was restored to how it was before the build\.$/);
    expect(actors.map(a => a.id)).toEqual(['actor-built']);
    expect(folders.find(f => f.name === 'sf2e builder backups')).toBeUndefined();
  });

  it('keeps the backup when the restore fails, as the actor was before the build', async () => {
    const { dataAccess, actors, folders } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);
    const before = actor.toObject();
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockRejectedValue(new Error('boom'));
    actor.update.mockRejectedValue(new Error('socket closed'));

    await dataAccess
      .sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true })
      .catch(e => e);

    const [backup] = backupsOf(actors);
    expect(backup.items.map((i: any) => i.toObject())).toEqual(before.items);
    expect(folders.find(f => f.id === backup.folder)?.name).toBe('sf2e builder backups');
  });

  it('keeps the backups folder while other backups are in it', async () => {
    const { dataAccess, actors, folders } = setupFoundry({
      folders: [{ id: 'backups', name: 'sf2e builder backups', type: 'Actor', delete: vi.fn() }],
    });
    actors.push(builtActor(), createActor({ _id: 'old-backup', name: 'Old', folder: 'backups' }));
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockResolvedValue(undefined);

    await dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true });

    expect(actors.map(a => a.id)).toEqual(['actor-built', 'old-backup']);
    expect(folders[0].delete).not.toHaveBeenCalled();
  });

  it('changes nothing when the backup cannot be saved', async () => {
    const { dataAccess, actors, create } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);
    create.mockRejectedValueOnce(new Error('You do not have permission to create Actor'));
    const apply = vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply');

    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true })
      .catch(e => e);

    expect(error.message).toBe(
      'Character build refused: saving a backup of Kesh failed (You do not have permission ' +
        'to create Actor). Nothing was changed.'
    );
    expect(apply).not.toHaveBeenCalled();
    expect(actor.deleteEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.items).toHaveLength(3);
  });

  it('a new actor needs no backup', async () => {
    const { dataAccess, actors, folders } = setupFoundry();
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockResolvedValue(undefined);
    await dataAccess.sf2eBuildCharacter({ plan: plan() });
    expect(actors.map(a => a.name)).toEqual(['Test Envoy']);
    expect(folders.map(f => f.name)).toEqual(['Foundry MCP Imported Actors']);
  });
});

describe('FoundryDataAccess.sf2eBuildCharacter folders and concurrent builds', () => {
  it('a failed build does not remove a new folder another build is creating its actor in', async () => {
    const { dataAccess, create, folders, actors } = setupFoundry({ folders: [] });
    const realCreate = create.getMockImplementation()!;
    // Lucky takes a while to be created (a slow server round trip): Doomed has failed and
    // cleaned up by the time it exists.
    create.mockImplementation(async (data: any) => {
      if (data.name === 'Lucky') await new Promise(resolve => setTimeout(resolve, 60));
      return realCreate(data);
    });
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockImplementation(async function (
      this: any
    ) {
      if (this.plan.name === 'Doomed') throw new Error('boom');
    });

    const [failed, built] = await Promise.allSettled([
      dataAccess.sf2eBuildCharacter({ plan: plan({ name: 'Doomed' }), folder: 'New Crew' }),
      dataAccess.sf2eBuildCharacter({ plan: plan({ name: 'Lucky' }), folder: 'New Crew' }),
    ]);

    expect(failed).toMatchObject({ status: 'rejected' });
    expect(built).toMatchObject({ status: 'fulfilled' });
    const crew = folders.filter(f => f.name === 'New Crew');
    expect(crew).toHaveLength(1);
    expect(actors.map(a => [a.name, a.folder])).toEqual([['Lucky', crew[0].id]]);
  });

  it('two builds into the same new folder create it once', async () => {
    const { dataAccess, folders, actors } = setupFoundry({ folders: [] });
    const realFolderCreate = (Folder as any).create.getMockImplementation();
    // Creating a folder is a server round trip; it is in game.folders only afterwards.
    (Folder as any).create.mockImplementation(async (data: any) => {
      await new Promise(resolve => setTimeout(resolve, 20));
      return realFolderCreate(data);
    });
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockResolvedValue(undefined);

    await Promise.all([
      dataAccess.sf2eBuildCharacter({ plan: plan({ name: 'A' }), folder: 'New Crew' }),
      dataAccess.sf2eBuildCharacter({ plan: plan({ name: 'B' }), folder: 'New Crew' }),
    ]);

    const crew = folders.filter(f => f.name === 'New Crew');
    expect(crew).toHaveLength(1);
    expect(actors.map(a => a.folder)).toEqual([crew[0].id, crew[0].id]);
  });

  it('removes the folder after both builds into it failed', async () => {
    const { dataAccess, folders, actors } = setupFoundry({ folders: [] });
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockRejectedValue(new Error('boom'));

    await Promise.allSettled([
      dataAccess.sf2eBuildCharacter({ plan: plan({ name: 'A' }), folder: 'New Crew' }),
      dataAccess.sf2eBuildCharacter({ plan: plan({ name: 'B' }), folder: 'New Crew' }),
    ]);

    expect(actors).toHaveLength(0);
    expect(folders.filter(f => f.name === 'New Crew')).toHaveLength(0);
    expect((Folder as any).create).toHaveBeenCalledTimes(1);
  });

  it('keeps a folder it created when something else was put in it meanwhile', async () => {
    const { dataAccess, folders, actors } = setupFoundry({ folders: [] });
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockImplementation(async () => {
      // Someone drags another actor into the new folder while the build runs.
      const crew = folders.find(f => f.name === 'New Crew');
      actors.push(createActor({ _id: 'other', name: 'Other', folder: crew.id }));
      throw new Error('boom');
    });

    await dataAccess.sf2eBuildCharacter({ plan: plan(), folder: 'New Crew' }).catch(e => e);

    expect(folders.filter(f => f.name === 'New Crew')).toHaveLength(1);
  });
});

describe('FoundryDataAccess.sf2eBuildCharacter restore against late writes', () => {
  it('removes an item another module adds after the restore, and checks the ids', async () => {
    const lateIds: string[] = [];
    const { dataAccess, actors } = setupFoundry();
    // Like an automation module: on armor creation, it adds an effect a little later.
    const actor = builtActor();
    const realCreate = actor.createEmbeddedDocuments;
    actor.createEmbeddedDocuments = vi.fn(async (type: string, docs: any[], options: any) => {
      const created = await realCreate(type, docs, options);
      if (docs.some(d => d.type === 'armor')) {
        setTimeout(() => {
          void realCreate('Item', [{ name: 'Environmental Protection', type: 'effect' }], {}).then(
            (made: any[]) => lateIds.push(...made.map(i => i.id))
          );
        }, 8);
      }
      return created;
    });
    actors.push(actor);
    const before = actor.toObject();
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockImplementation(async (a: any) => {
      await a.createEmbeddedDocuments('Item', [{ name: 'Second Skin', type: 'armor' }], {});
      throw new Error('feat rejected');
    });

    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true })
      .catch(e => e);

    expect(lateIds).toHaveLength(1);
    expect(error.message).toMatch(/Kesh was restored to how it was before the build\.$/);
    expect(actor.items.map((i: any) => i.id)).toEqual([
      'cls00000000001',
      'feat0000000001',
      'gear0000000001',
    ]);
    expect(actor.toObject()).toEqual(before);
  });

  it('removes a late write that lands after the restore', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);
    const realUpdate = actor.update;
    let restores = 0;
    actor.update = vi.fn(async (changes: any, options: any = {}) => {
      const result = await realUpdate(changes, options);
      if (options.recursive === false && restores++ === 0) {
        // A module reacting to the build lands its write just after the restore.
        setTimeout(() => {
          actor.items.push(
            makeItem({ _id: 'late0000000001', name: 'Stray Effect', type: 'effect' })
          );
        }, 2);
      }
      return result;
    });
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockRejectedValue(new Error('boom'));

    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true })
      .catch(e => e);

    expect(error.message).toMatch(/Kesh was restored/);
    // The snapshot was applied a second time, after the late write.
    expect(actor.update.mock.calls.filter((c: any[]) => c[1]?.recursive === false)).toHaveLength(2);
    expect(actor.items.map((i: any) => i.id)).toEqual([
      'cls00000000001',
      'feat0000000001',
      'gear0000000001',
    ]);
  });

  it('fails the restore when an item comes back with another id, even with the same count', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);
    const realUpdate = actor.update;
    actor.update = vi.fn(async (changes: any, options: any = {}) => {
      const result = await realUpdate(changes, options);
      // Something recreates one item under a new id on every restore.
      if (options.recursive === false) actor.items[1].id = `new${nextId++}`;
      return result;
    });
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockRejectedValue(new Error('boom'));

    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true })
      .catch(e => e);

    expect(actor.items).toHaveLength(3);
    expect(error.message).toMatch(
      /^Character build failed: boom\. Restoring the actor failed too \(the actor does not match its copy after the restore \(differs in: items\.feat0000000001, items\.new\d+\)\); a copy of the actor before the build is in folder "sf2e builder backups": Kesh \(backup [-:.\dTZ]+\) \(actor-\d+\)\.$/
    );
  });
});

describe('FoundryDataAccess.sf2eBuildCharacter restore compares content, not only ids', () => {
  it('applies the copy again when a late write changes data or an item after the restore', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);
    const before = actor.toObject();
    const realUpdate = actor.update;
    let restores = 0;
    actor.update = vi.fn(async (changes: any, options: any = {}) => {
      const result = await realUpdate(changes, options);
      if (options.recursive === false && restores++ === 0) {
        // Same ids, other content: HP and an item's quantity changed by a late hook.
        setTimeout(() => {
          actor.system.attributes.hp.value = 5;
          actor.items[2].system = { quantity: 7 };
        }, 2);
      }
      return result;
    });
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockRejectedValue(new Error('boom'));

    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true })
      .catch(e => e);

    expect(error.message).toMatch(/Kesh was restored to how it was before the build\.$/);
    expect(actor.toObject()).toEqual(before);
    expect(restores).toBe(2);
  });

  it('fails, naming what differs, when the content does not come back', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = builtActor();
    actors.push(actor);
    const realUpdate = actor.update;
    actor.update = vi.fn(async (changes: any, options: any = {}) => {
      const result = await realUpdate(changes, options);
      if (options.recursive === false) actor.flags = { sf2e: { stuck: true } };
      return result;
    });
    vi.spyOn(Sf2eCharacterBuilder.prototype, 'apply').mockRejectedValue(new Error('boom'));

    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'Kesh', replace: true })
      .catch(e => e);

    expect(error.message).toMatch(
      /Restoring the actor failed too \(the actor does not match its copy after the restore \(differs in: flags\)\)/
    );
  });
});

describe('FoundryDataAccess.sf2eBuildCharacter one build per actor', () => {
  it('refuses a second build of an actor while the first still runs, and allows one after', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = createActor({ _id: 'actor-empty', name: 'New Hero' });
    actors.push(actor);
    let finish!: () => void;
    const apply = vi
      .spyOn(Sf2eCharacterBuilder.prototype, 'apply')
      .mockImplementationOnce(async () => {
        await new Promise<void>(resolve => (finish = resolve));
      })
      .mockImplementationOnce(async () => {});

    const first = dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'actor-empty' });
    await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    await expect(
      dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'actor-empty' })
    ).rejects.toThrow(/^A build of New Hero is still running in Foundry/);
    expect(apply).toHaveBeenCalledTimes(1);
    // A dry run changes nothing, so it is not blocked.
    await expect(
      dataAccess.sf2eBuildCharacter({
        plan: plan(),
        actorIdentifier: 'actor-empty',
        dryRun: true,
      })
    ).resolves.toMatchObject({ dryRun: true, ok: true });
    expect(apply).toHaveBeenCalledTimes(1);

    finish();
    await first;
    await expect(
      dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'actor-empty' })
    ).resolves.toMatchObject({ ok: true });
  });
});

describe("FoundryDataAccess.sf2eBuildCharacter leaves an existing actor's token alone", () => {
  const tokenKeys = (actor: any) =>
    actor.update.mock.calls.flatMap((c: any[]) =>
      Object.keys(c[0]).filter(k => k.startsWith('prototypeToken'))
    );

  it('a new actor gets a player character token', async () => {
    const { dataAccess, create } = setupFoundry();
    await dataAccess.sf2eBuildCharacter({ plan: plan() });
    const actor = await create.mock.results[0].value;
    expect(actor.update.mock.calls[0][0]).toMatchObject({
      'prototypeToken.name': 'Test Envoy',
      'prototypeToken.actorLink': true,
      'prototypeToken.sight.enabled': true,
      'prototypeToken.disposition': 1,
    });
  });

  it('an existing actor keeps its token as it is', async () => {
    const { dataAccess, actors } = setupFoundry();
    const actor = createActor({
      _id: 'actor-empty',
      name: 'New Hero',
      img: 'portraits/hero.webp',
      prototypeToken: { name: 'Hero', actorLink: false, disposition: 0, texture: { src: '' } },
    });
    actors.push(actor);
    await dataAccess.sf2eBuildCharacter({ plan: plan(), actorIdentifier: 'actor-empty' });
    expect(actor.update).toHaveBeenCalled();
    expect(tokenKeys(actor)).toEqual([]);
  });
});

describe('FoundryDataAccess.sf2eBuildCharacter when creating the actor fails', () => {
  it('removes the folder it created and does not claim nothing changed', async () => {
    const { dataAccess, create, folders } = setupFoundry({ folders: [] });
    create.mockResolvedValueOnce(null);

    const error = await dataAccess
      .sf2eBuildCharacter({ plan: plan(), folder: 'New Crew' })
      .catch(e => e);

    expect(error.message).toBe(
      'Character build failed: Failed to create actor "Test Envoy". No actor was created.'
    );
    const folder = await (Folder as any).create.mock.results[0].value;
    expect(folder.delete).toHaveBeenCalledTimes(1);
    expect(folders).toHaveLength(0);
  });
});

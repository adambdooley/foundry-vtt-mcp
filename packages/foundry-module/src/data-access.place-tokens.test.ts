/**
 * manage-actors "place" with tokens: placeTokens puts world actors on any scene at grid
 * positions, each with its own name, image and visibility, without changing the actor.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FoundryDataAccess } from './data-access.js';

/** Image stub: loads any path except ones containing "missing". */
class FakeImage {
  naturalWidth = 280;
  naturalHeight = 280;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(value: string) {
    queueMicrotask(() => (value.includes('missing') ? this.onerror?.() : this.onload?.()));
  }
}

function makeScene(id: string, name: string, active = false) {
  return {
    id,
    name,
    active,
    dimensions: { size: 140, sceneX: 420, sceneY: 560, sceneWidth: 3640, sceneHeight: 5460 },
    createEmbeddedDocuments: vi.fn(async (_type: string, docs: any[]) =>
      docs.map((d, i) => ({ ...d, id: `tok${i}` }))
    ),
    deleteEmbeddedDocuments: vi.fn(async (_type: string, ids: string[]) => ids),
  };
}

function stubWorld(scenes: any[]) {
  const actor = {
    id: 'z1',
    prototypeToken: {
      toObject: () => ({ name: 'Zombie', texture: { src: 'tokens/zombie.webp', scaleX: 1 } }),
    },
  };
  vi.stubGlobal('game', {
    ready: true,
    world: { id: 'world-1' },
    user: { id: 'gm', name: 'GM', isGM: true },
    settings: { get: () => true },
    scenes: { contents: scenes, current: scenes.find(s => s.active) },
    actors: { get: (id: string) => (id === 'z1' ? actor : undefined) },
  });
  vi.stubGlobal('Image', FakeImage);
  return actor;
}

const access = () => Object.create(FoundryDataAccess.prototype) as FoundryDataAccess;

describe('placeTokens', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('places tokens on a named, inactive scene at grid positions with their own look', async () => {
    const active = makeScene('a', 'Town', true);
    const target = makeScene('b', 'Swamp Path');
    stubWorld([active, target]);

    const result = await access().placeTokens({
      scene_identifier: 'Swamp Path',
      tokens: [
        {
          actorId: 'z1',
          x: 3,
          y: 2,
          name: 'Zombie 1',
          image: 'tokens/zombie-1.webp',
          hidden: true,
        },
        { actorId: 'z1', x: 4.5, y: 2 },
      ],
    });

    expect(active.createEmbeddedDocuments).not.toHaveBeenCalled();
    const [type, docs] = target.createEmbeddedDocuments.mock.calls[0];
    expect(type).toBe('Token');
    expect(docs[0]).toMatchObject({
      actorId: 'z1',
      x: 840,
      y: 840,
      name: 'Zombie 1',
      hidden: true,
      texture: { src: 'tokens/zombie-1.webp', scaleX: 1 },
    });
    expect(docs[1]).toMatchObject({ x: 1050, y: 840, name: 'Zombie' });
    expect(docs[1].texture.src).toBe('tokens/zombie.webp');
    expect(result).toMatchObject({ sceneName: 'Swamp Path', sceneActive: false, tokensCreated: 2 });
  });

  it('defaults to the active scene', async () => {
    const active = makeScene('a', 'Town', true);
    stubWorld([active]);
    await access().placeTokens({ tokens: [{ actorId: 'z1', x: 0, y: 0 }] });
    expect(active.createEmbeddedDocuments).toHaveBeenCalled();
  });

  it('refuses before creating anything on a missing actor, image or off-map position', async () => {
    const scene = makeScene('b', 'Swamp Path', true);
    stubWorld([scene]);
    const place = (t: any) => access().placeTokens({ tokens: [{ actorId: 'z1', x: 1, y: 1 }, t] });

    await expect(place({ actorId: 'nope', x: 1, y: 1 })).rejects.toThrow(/Token 2: actor nope/);
    await expect(
      place({ actorId: 'z1', x: 1, y: 1, image: 'tokens/missing.webp' })
    ).rejects.toThrow(/token 2 image/);
    await expect(place({ actorId: 'z1', x: 30, y: 1 })).rejects.toThrow(/outside the map/);
    expect(scene.createEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it('removes a partial result when Foundry silently drops tokens', async () => {
    const scene = makeScene('b', 'Swamp Path', true);
    stubWorld([scene]);
    scene.createEmbeddedDocuments.mockImplementation(async (_t: string, docs: any[]) => [
      { ...docs[0], id: 'tok0' },
    ]);

    await expect(
      access().placeTokens({
        tokens: [
          { actorId: 'z1', x: 1, y: 1 },
          { actorId: 'z1', x: 2, y: 1 },
        ],
      })
    ).rejects.toThrow(/rejected 1 of 2 tokens/);
    expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledWith('Token', ['tok0']);
  });

  describe("built like Foundry's own drag and drop", () => {
    /** An unlinked actor whose prototype uses a wildcard image and appends a number. */
    function wildcardActor(scene: any) {
      let calls = 0;
      const actor = {
        id: 'z1',
        prototypeToken: {
          toObject: () => ({ name: 'Zombie', texture: { src: 'tokens/zombie-*.webp' } }),
        },
        // Mimics Actor#getTokenDocument: picks a real image unless one is given, and numbers
        // by counting tokens already on the scene (so a batch would repeat the number).
        getTokenDocument: vi.fn(async (data: any, options: any) => {
          calls++;
          const onScene = options.parent.tokens.contents.length;
          const doc = {
            name: `Zombie (${onScene + 1})`,
            texture: { src: data.texture?.src ?? `tokens/zombie-${calls}.webp` },
          };
          return { toObject: () => doc };
        }),
      };
      (globalThis as any).game.actors = { get: (id: string) => (id === 'z1' ? actor : undefined) };
      scene.tokens = { contents: [{ name: 'Zombie (1)' }] };
      return actor;
    }

    it('resolves wildcard images and numbers each token in a batch', async () => {
      const scene = makeScene('b', 'Swamp Path', true);
      stubWorld([scene]);
      const actor = wildcardActor(scene);

      await access().placeTokens({
        tokens: [
          { actorId: 'z1', x: 1, y: 1 },
          { actorId: 'z1', x: 2, y: 1 },
          { actorId: 'z1', x: 3, y: 1, image: 'tokens/boss.webp' },
        ],
      });

      const docs = scene.createEmbeddedDocuments.mock.calls[0][1];
      expect(actor.getTokenDocument).toHaveBeenCalledWith({}, { parent: scene });
      expect(docs.map((d: any) => d.texture.src)).toEqual([
        'tokens/zombie-1.webp',
        'tokens/zombie-2.webp',
        'tokens/boss.webp',
      ]);
      // "Zombie (1)" is already on the scene; Foundry would call all three "Zombie (2)".
      expect(docs.map((d: any) => d.name)).toEqual(['Zombie (2)', 'Zombie (3)', 'Zombie (4)']);
      expect(docs.every((d: any) => d.actorId === 'z1')).toBe(true);
    });

    it('does the same for placement on the current scene', async () => {
      const scene = makeScene('b', 'Swamp Path', true);
      stubWorld([scene]);
      wildcardActor(scene);
      const a = access() as any;
      a.calculateTokenPosition = () => ({ x: 0, y: 0 });

      await a.addActorsToScene({ actorIds: ['z1', 'z1'], placement: 'grid', hidden: false });

      const docs = scene.createEmbeddedDocuments.mock.calls[0][1];
      expect(docs.map((d: any) => d.name)).toEqual(['Zombie (2)', 'Zombie (3)']);
      expect(docs.map((d: any) => d.texture.src)).toEqual([
        'tokens/zombie-1.webp',
        'tokens/zombie-2.webp',
      ]);
    });
  });
});

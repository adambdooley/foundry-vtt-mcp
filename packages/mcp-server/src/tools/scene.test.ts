/**
 * Scene setup tool tests: manage-scene (create / update) and add-scene-elements.
 *
 * These cover the MCP tool layer: schema shape, validation, and forwarding to the
 * bridge query. The Foundry document writes run browser-side and are covered in
 * foundry-module/src/data-access.scene-setup.test.ts.
 */

import { describe, it, expect, vi } from 'vitest';
import { SceneTools } from './scene.js';

function makeTools() {
  const query = vi.fn(async () => ({ success: true }));
  const logger: any = {
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    child: () => logger,
  };
  const tools = new SceneTools({ foundryClient: { query } as any, logger });
  return { tools, query };
}

function definition(name: string) {
  return makeTools()
    .tools.getToolDefinitions()
    .find(d => d.name === name)!;
}

describe('scene setup tool definitions', () => {
  it('advertises the two scene setup tools', () => {
    const names = makeTools()
      .tools.getToolDefinitions()
      .map(d => d.name);
    expect(names).toEqual(expect.arrayContaining(['manage-scene', 'add-scene-elements']));
    for (const old of ['create-scene', 'update-scene', 'add-walls', 'add-lights', 'add-drawings']) {
      expect(names).not.toContain(old);
    }
  });

  it('requires an action for manage-scene and a scene for add-scene-elements', () => {
    expect(definition('manage-scene').inputSchema.required).toEqual(['action']);
    expect(definition('add-scene-elements').inputSchema.required).toEqual(['scene_identifier']);
  });
});

describe('manage-scene create', () => {
  it('forwards validated settings with defaults', async () => {
    const { tools, query } = makeTools();

    await tools.handleManageScene({
      action: 'create',
      name: 'Swamp River',
      background_image: 'maps/swamp/river.jpg',
      grid_size: 140,
      token_vision: true,
    });

    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.manage-scene', {
      action: 'create',
      name: 'Swamp River',
      background_image: 'maps/swamp/river.jpg',
      grid_size: 140,
      token_vision: true,
      activate: false,
    });
  });

  it('requires an explicit token vision choice', async () => {
    const { tools, query } = makeTools();
    await expect(tools.handleManageScene({ action: 'create', name: 'A' })).rejects.toThrow(
      /ask the GM/
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects a null background and bad values', async () => {
    const { tools, query } = makeTools();

    await expect(
      tools.handleManageScene({
        action: 'create',
        name: 'A',
        background_image: null,
        token_vision: true,
      })
    ).rejects.toThrow(/cannot be null/);
    await expect(
      tools.handleManageScene({
        action: 'create',
        name: 'A',
        grid_type: 'triangle',
        token_vision: true,
      })
    ).rejects.toThrow();
    await expect(
      tools.handleManageScene({ action: 'create', name: 'A', darkness: 2, token_vision: true })
    ).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects colours Foundry would refuse', async () => {
    const { tools, query } = makeTools();
    for (const colour of ['orange', '#fff', 'ff9933', '#ff99331']) {
      await expect(
        tools.handleManageScene({
          action: 'create',
          name: 'A',
          token_vision: true,
          grid_color: colour,
        })
      ).rejects.toThrow(/#rrggbb/);
    }
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses a scene_identifier and an unknown action', async () => {
    const { tools, query } = makeTools();
    await expect(
      tools.handleManageScene({
        action: 'create',
        name: 'A',
        token_vision: true,
        scene_identifier: 'sc1',
      })
    ).rejects.toThrow(/action "update"/);
    await expect(tools.handleManageScene({ action: 'delete', name: 'A' })).rejects.toThrow(
      /create" or "update/
    );
    await expect(tools.handleManageScene({ name: 'A' })).rejects.toThrow(/create" or "update/);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('manage-scene update', () => {
  it('needs at least one change', async () => {
    const { tools, query } = makeTools();

    await expect(
      tools.handleManageScene({ action: 'update', scene_identifier: 'sc1' })
    ).rejects.toThrow(/Nothing to update/);
    expect(query).not.toHaveBeenCalled();
  });

  it('allows clearing the background', async () => {
    const { tools, query } = makeTools();

    await tools.handleManageScene({
      action: 'update',
      scene_identifier: 'sc1',
      background_image: null,
    });

    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.manage-scene', {
      action: 'update',
      scene_identifier: 'sc1',
      background_image: null,
    });
  });

  it('refuses create-only fields', async () => {
    const { tools, query } = makeTools();
    await expect(
      tools.handleManageScene({ action: 'update', scene_identifier: 'sc1', activate: true })
    ).rejects.toThrow(/only apply to action "create"/);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('add-scene-elements: walls', () => {
  it('forwards walls with defaults filled in', async () => {
    const { tools, query } = makeTools();

    await tools.handleAddSceneElements({
      scene_identifier: 'sc1',
      walls: [
        {
          points: [
            [0, 0],
            [1, 0],
          ],
        },
      ],
    });

    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.add-scene-elements', {
      scene_identifier: 'sc1',
      units: 'grid',
      clear_existing: false,
      walls: [
        {
          points: [
            [0, 0],
            [1, 0],
          ],
          closed: false,
          type: 'normal',
        },
      ],
    });
  });

  it('requires doors to be single segments', async () => {
    const { tools } = makeTools();

    await expect(
      tools.handleAddSceneElements({
        scene_identifier: 'sc1',
        walls: [
          {
            points: [
              [0, 0],
              [1, 0],
              [1, 1],
            ],
            type: 'door',
          },
        ],
      })
    ).rejects.toThrow(/single segment/);
  });

  it('rejects door_state on a plain wall', async () => {
    const { tools } = makeTools();

    await expect(
      tools.handleAddSceneElements({
        scene_identifier: 'sc1',
        walls: [
          {
            points: [
              [0, 0],
              [1, 0],
            ],
            door_state: 'open',
          },
        ],
      })
    ).rejects.toThrow(/door_state/);
  });

  it('caps the number of segments per call', async () => {
    const { tools, query } = makeTools();
    const points = Array.from({ length: 1002 }, (_, i) => [i % 2, i] as [number, number]);

    await expect(
      tools.handleAddSceneElements({ scene_identifier: 'sc1', walls: [{ points }] })
    ).rejects.toThrow(/Too many wall segments/);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('add-scene-elements: lights', () => {
  it('forwards lights', async () => {
    const { tools, query } = makeTools();

    await tools.handleAddSceneElements({
      scene_identifier: 'sc1',
      lights: [{ x: 3.5, y: 2.5, dim: 20, bright: 10, animation: 'torch' }],
    });

    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.add-scene-elements', {
      scene_identifier: 'sc1',
      units: 'grid',
      clear_existing: false,
      lights: [{ x: 3.5, y: 2.5, dim: 20, bright: 10, animation: 'torch' }],
    });
  });

  it('rejects bright larger than dim', async () => {
    const { tools } = makeTools();

    await expect(
      tools.handleAddSceneElements({
        scene_identifier: 'sc1',
        lights: [{ x: 1, y: 1, bright: 30, dim: 20 }],
      })
    ).rejects.toThrow(/bright radius/);
  });
});

describe('add-scene-elements: drawings', () => {
  it('forwards drawings with defaults', async () => {
    const { tools, query } = makeTools();

    await tools.handleAddSceneElements({
      scene_identifier: 'sc1',
      drawings: [{ x: 1, y: 5, width: 5, height: 4, fill_color: '#6b4a2b' }],
    });

    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.add-scene-elements', {
      scene_identifier: 'sc1',
      units: 'grid',
      clear_existing: false,
      drawings: [{ shape: 'rectangle', x: 1, y: 5, width: 5, height: 4, fill_color: '#6b4a2b' }],
    });
  });

  it('checks each shape gets the fields it needs', async () => {
    const { tools, query } = makeTools();
    const add = (d: any) =>
      tools.handleAddSceneElements({ scene_identifier: 'sc1', drawings: [d] });

    await expect(add({ x: 1, y: 1, width: 2 })).rejects.toThrow(/needs x, y, width and height/);
    await expect(add({ shape: 'polygon', x: 1, y: 1, width: 1, height: 1 })).rejects.toThrow(
      /needs points/
    );
    await expect(
      add({
        shape: 'polygon',
        points: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
        x: 2,
      })
    ).rejects.toThrow(/not x\/y/);
    await expect(
      add({
        shape: 'polygon',
        points: [
          [1, 1],
          [1, 1],
          [1, 1],
        ],
      })
    ).rejects.toThrow(/no area/);
    await expect(add({ shape: 'text', x: 1, y: 1, width: 2, height: 1 })).rejects.toThrow(
      /needs text/
    );
    await expect(add({ x: 1, y: 1, width: 2, height: 1, colour: 'red' })).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});

describe('add-scene-elements: combined', () => {
  it('forwards walls, lights and drawings together', async () => {
    const { tools, query } = makeTools();
    const walls = [
      {
        points: [
          [0, 0],
          [1, 0],
        ],
      },
    ];

    await tools.handleAddSceneElements({
      scene_identifier: 'sc1',
      clear_existing: true,
      walls,
      lights: [{ x: 1, y: 1, dim: 20, color: '#ff9933' }],
      drawings: [{ shape: 'text', x: 1, y: 1, width: 2, height: 1, text: 'Brama' }],
    });

    expect(query).toHaveBeenCalledWith(
      'foundry-mcp-bridge.add-scene-elements',
      expect.objectContaining({
        clear_existing: true,
        walls: [expect.objectContaining({ type: 'normal', closed: false })],
        lights: [{ x: 1, y: 1, dim: 20, bright: 0, color: '#ff9933' }],
        drawings: [expect.objectContaining({ shape: 'text', text: 'Brama' })],
      })
    );
  });

  it('needs at least one kind of element', async () => {
    const { tools, query } = makeTools();
    await expect(tools.handleAddSceneElements({ scene_identifier: 'sc1' })).rejects.toThrow(
      /at least one of walls, lights, drawings or tiles/
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects named colours and an animation intensity of 0 before anything is sent', async () => {
    const { tools, query } = makeTools();
    await expect(
      tools.handleAddSceneElements({
        scene_identifier: 'sc1',
        lights: [{ x: 1, y: 1, dim: 20, color: 'orange' }],
      })
    ).rejects.toThrow(/#rrggbb/);
    await expect(
      tools.handleAddSceneElements({
        scene_identifier: 'sc1',
        lights: [{ x: 1, y: 1, dim: 20, animation: 'torch', animation_intensity: 0 }],
      })
    ).rejects.toThrow();
    await expect(
      tools.handleAddSceneElements({
        scene_identifier: 'sc1',
        drawings: [{ x: 1, y: 1, width: 2, height: 1, fill_color: 'brown' }],
      })
    ).rejects.toThrow(/#rrggbb/);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('add-scene-elements: tiles', () => {
  it('forwards tiles and checks their fields', async () => {
    const { tools, query } = makeTools();

    await tools.handleAddSceneElements({
      scene_identifier: 'sc1',
      tiles: [{ image: 'props/barricade.webp', x: 2, y: 3, width: 4 }],
    });
    expect(query).toHaveBeenCalledWith(
      'foundry-mcp-bridge.add-scene-elements',
      expect.objectContaining({ tiles: [{ image: 'props/barricade.webp', x: 2, y: 3, width: 4 }] })
    );

    query.mockClear();
    const add = (t: any) => tools.handleAddSceneElements({ scene_identifier: 'sc1', tiles: [t] });
    await expect(add({ x: 1, y: 1 })).rejects.toThrow();
    await expect(add({ image: 'a.webp', x: 1, y: 1, width: 0 })).rejects.toThrow();
    await expect(add({ image: 'a.webp', x: 1, y: 1, alpha: 2 })).rejects.toThrow();
    await expect(add({ image: 'a.webp', x: 1, y: 1, src: 'b.webp' })).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});

describe('add-scene-elements: request size', () => {
  it('refuses a call too large to send to Foundry in one message', async () => {
    const { tools, query } = makeTools();
    // 900 separate two-point walls with long fractions: under the segment cap, over 60 KB.
    const walls = Array.from({ length: 900 }, (_, i) => ({
      points: [
        [i / 7, i / 11],
        [i / 7 + 1.123456789, i / 11 + 1.987654321],
      ],
    }));

    await expect(tools.handleAddSceneElements({ scene_identifier: 'sc1', walls })).rejects.toThrow(
      /too large to send to Foundry.*split the elements into several calls/
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('warns that clear_existing replaces every element of a kind', () => {
    const def = definition('add-scene-elements');
    expect(def.description).toMatch(/ALL existing elements/);
    expect((def.inputSchema.properties as any).clear_existing.description).toMatch(
      /not only ones this tool added/
    );
  });
});

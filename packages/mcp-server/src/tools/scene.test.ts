/**
 * Scene setup tool tests: create-scene, update-scene, add-walls, add-lights and add-drawings.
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
  it('advertises the four scene setup tools', () => {
    const names = makeTools()
      .tools.getToolDefinitions()
      .map(d => d.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'create-scene',
        'update-scene',
        'add-walls',
        'add-lights',
        'add-drawings',
      ])
    );
  });

  it('requires a name for create-scene and a scene for the others', () => {
    expect(definition('create-scene').inputSchema.required).toEqual(['name', 'token_vision']);
    expect(definition('update-scene').inputSchema.required).toEqual(['scene_identifier']);
    expect(definition('add-walls').inputSchema.required).toEqual(['scene_identifier', 'walls']);
    expect(definition('add-lights').inputSchema.required).toEqual(['scene_identifier', 'lights']);
  });
});

describe('create-scene', () => {
  it('forwards validated settings with defaults', async () => {
    const { tools, query } = makeTools();

    await tools.handleCreateScene({
      name: 'Swamp River',
      background_image: 'maps/swamp/river.jpg',
      grid_size: 140,
      token_vision: true,
    });

    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.create-scene', {
      name: 'Swamp River',
      background_image: 'maps/swamp/river.jpg',
      grid_size: 140,
      token_vision: true,
      activate: false,
    });
  });

  it('requires an explicit token vision choice', async () => {
    const { tools, query } = makeTools();
    await expect(tools.handleCreateScene({ name: 'A' })).rejects.toThrow(/ask the GM/);
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects a null background and bad values', async () => {
    const { tools, query } = makeTools();

    await expect(
      tools.handleCreateScene({ name: 'A', background_image: null, token_vision: true })
    ).rejects.toThrow(/cannot be null/);
    await expect(
      tools.handleCreateScene({ name: 'A', grid_type: 'triangle', token_vision: true })
    ).rejects.toThrow();
    await expect(
      tools.handleCreateScene({ name: 'A', darkness: 2, token_vision: true })
    ).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});

describe('update-scene', () => {
  it('needs at least one change', async () => {
    const { tools, query } = makeTools();

    await expect(tools.handleUpdateScene({ scene_identifier: 'sc1' })).rejects.toThrow(
      /Nothing to update/
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('allows clearing the background', async () => {
    const { tools, query } = makeTools();

    await tools.handleUpdateScene({ scene_identifier: 'sc1', background_image: null });

    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.update-scene', {
      scene_identifier: 'sc1',
      background_image: null,
    });
  });
});

describe('add-walls', () => {
  it('forwards walls with defaults filled in', async () => {
    const { tools, query } = makeTools();

    await tools.handleAddWalls({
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

    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.add-walls', {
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
      tools.handleAddWalls({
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
      tools.handleAddWalls({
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
      tools.handleAddWalls({ scene_identifier: 'sc1', walls: [{ points }] })
    ).rejects.toThrow(/Too many wall segments/);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('add-lights', () => {
  it('forwards lights', async () => {
    const { tools, query } = makeTools();

    await tools.handleAddLights({
      scene_identifier: 'sc1',
      lights: [{ x: 3.5, y: 2.5, dim: 20, bright: 10, animation: 'torch' }],
    });

    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.add-lights', {
      scene_identifier: 'sc1',
      units: 'grid',
      clear_existing: false,
      lights: [{ x: 3.5, y: 2.5, dim: 20, bright: 10, animation: 'torch' }],
    });
  });

  it('rejects bright larger than dim', async () => {
    const { tools } = makeTools();

    await expect(
      tools.handleAddLights({
        scene_identifier: 'sc1',
        lights: [{ x: 1, y: 1, bright: 30, dim: 20 }],
      })
    ).rejects.toThrow(/bright radius/);
  });
});

describe('add-drawings', () => {
  it('forwards drawings with defaults', async () => {
    const { tools, query } = makeTools();

    await tools.handleAddDrawings({
      scene_identifier: 'sc1',
      drawings: [{ x: 1, y: 5, width: 5, height: 4, fill_color: '#6b4a2b' }],
    });

    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.add-drawings', {
      scene_identifier: 'sc1',
      units: 'grid',
      clear_existing: false,
      drawings: [{ shape: 'rectangle', x: 1, y: 5, width: 5, height: 4, fill_color: '#6b4a2b' }],
    });
  });

  it('checks each shape gets the fields it needs', async () => {
    const { tools, query } = makeTools();
    const add = (d: any) => tools.handleAddDrawings({ scene_identifier: 'sc1', drawings: [d] });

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
    await expect(add({ shape: 'text', x: 1, y: 1, width: 2, height: 1 })).rejects.toThrow(
      /needs text/
    );
    await expect(add({ x: 1, y: 1, width: 2, height: 1, colour: 'red' })).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});

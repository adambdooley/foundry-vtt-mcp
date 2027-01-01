/**
 * manage-actors "place" action tests.
 *
 * The token placement itself runs browser-side (data-access.addActorsToScene),
 * so these cover the MCP tool layer: the action is advertised, and a valid call
 * forwards to the existing GM-gated addActorsToScene bridge query with defaults
 * applied.
 */

import { describe, it, expect, vi } from 'vitest';
import { ActorManagementTools } from './actor-management.js';

function makeTools(queryImpl?: (method: string, data: any) => unknown) {
  const query = vi.fn(queryImpl ?? (async () => ({ success: true, created: [] })));
  const logger: any = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), child: () => logger };
  const foundryClient: any = { query };
  const tools = new ActorManagementTools({ foundryClient, logger });
  return { tools, query };
}

describe('manage-actors place action', () => {
  it('advertises "place" in the action enum', () => {
    const { tools } = makeTools();
    const def = tools.getToolDefinitions()[0];
    const actionEnum = def.inputSchema.properties.action.enum;
    expect(actionEnum).toContain('place');
  });

  it('forwards to addActorsToScene with the given ids and options', async () => {
    const { tools, query } = makeTools();
    await tools.handleManageActors({
      action: 'place',
      actorIds: ['abc', 'def'],
      placement: 'grid',
      hidden: true,
    });
    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.addActorsToScene', {
      actorIds: ['abc', 'def'],
      placement: 'grid',
      hidden: true,
    });
  });

  it('defaults placement to random and hidden to false', async () => {
    const { tools, query } = makeTools();
    await tools.handleManageActors({ action: 'place', actorIds: ['abc'] });
    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.addActorsToScene', {
      actorIds: ['abc'],
      placement: 'random',
      hidden: false,
    });
  });

  it('rejects a place call with no actorIds', async () => {
    const { tools, query } = makeTools();
    await expect(tools.handleManageActors({ action: 'place', actorIds: [] })).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});

describe('manage-actors update-items action', () => {
  it('forwards supported Item fields and returns the update result', async () => {
    const updateResult = {
      updated: [{ id: 'item-id', name: 'Updated Item' }],
      total: 1,
    };
    const { tools, query } = makeTools(async () => updateResult);

    const result = await tools.handleManageActors({
      action: 'update-items',
      actorIdentifier: 'actor-id',
      itemUpdates: [
        {
          id: 'item-id',
          name: 'Updated Item',
          img: 'icons/updated.webp',
          system: { quantity: 2 },
        },
      ],
    });

    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.updateActorItems', {
      actorIdentifier: 'actor-id',
      itemUpdates: [
        {
          id: 'item-id',
          name: 'Updated Item',
          img: 'icons/updated.webp',
          system: { quantity: 2 },
        },
      ],
    });
    expect(result).toEqual(updateResult);
  });

  it('rejects Item ActiveEffects instead of reporting success', async () => {
    const { tools, query } = makeTools();

    await expect(
      tools.handleManageActors({
        action: 'update-items',
        actorIdentifier: 'actor-id',
        itemUpdates: [
          {
            id: 'item-id',
            effects: [{ _id: 'effect-id', disabled: true }],
          },
        ],
      })
    ).rejects.toThrow(
      'Item ActiveEffects are not supported by update-items and require dedicated effect management.'
    );
    expect(query).not.toHaveBeenCalled();
  });
});

describe('manage-actors place with tokens', () => {
  it('forwards tokens with the default visibility applied', async () => {
    const { tools, query } = makeTools();
    await tools.handleManageActors({
      action: 'place',
      scene: 'Swamp Path',
      hidden: true,
      tokens: [
        { actorId: 'z1', x: 3, y: 2, name: 'Zombie 1', image: 'tokens/zombie-1.webp' },
        { actorId: 'z1', x: 4, y: 2, hidden: false },
      ],
    });
    expect(query).toHaveBeenCalledWith('foundry-mcp-bridge.place-tokens', {
      scene_identifier: 'Swamp Path',
      units: 'grid',
      tokens: [
        {
          actorId: 'z1',
          x: 3,
          y: 2,
          name: 'Zombie 1',
          image: 'tokens/zombie-1.webp',
          hidden: true,
        },
        { actorId: 'z1', x: 4, y: 2, hidden: false },
      ],
    });
  });

  it('refuses mixing tokens with actorIds, scene without tokens, and unknown fields', async () => {
    const { tools, query } = makeTools();
    await expect(
      tools.handleManageActors({
        action: 'place',
        actorIds: ['a'],
        tokens: [{ actorId: 'a', x: 1, y: 1 }],
      })
    ).rejects.toThrow(/either "tokens" or "actorIds"/);
    await expect(
      tools.handleManageActors({ action: 'place', actorIds: ['a'], scene: 'X' })
    ).rejects.toThrow(/go with "tokens"/);
    await expect(
      tools.handleManageActors({
        action: 'place',
        tokens: [{ actorId: 'a', x: 1, y: 1, img: 'x.webp' }],
      })
    ).rejects.toThrow();
    await expect(tools.handleManageActors({ action: 'place', tokens: [] })).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});

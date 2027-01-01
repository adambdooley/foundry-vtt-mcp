/**
 * Actor Management Tools
 *
 * Generic CRUD operations for Foundry Actor documents and their embedded Items.
 * Works with any game system and any actor type — no hardcoded types.
 *
 * Actor actions:  create, update, delete
 * Item actions:   update-items, delete-items  (embedded items on an actor)
 * Listing actors is handled by the existing list-characters tool.
 * Adding items is handled by manage-world-items → add-to-actor.
 */

import { z } from 'zod';
import { FoundryClient } from '../foundry-client.js';
import { Logger } from '../logger.js';
import { SystemRegistry } from '../systems/system-registry.js';
import { detectGameSystem } from '../utils/system-detection.js';

// ─────────────────────────────────────────────────────────────────────────────

export interface ActorManagementToolsOptions {
  foundryClient: FoundryClient;
  logger: Logger;
  systemRegistry?: SystemRegistry;
}

export class ActorManagementTools {
  private foundryClient: FoundryClient;
  private logger: Logger;
  private systemRegistry: SystemRegistry | null;

  constructor({ foundryClient, logger, systemRegistry }: ActorManagementToolsOptions) {
    this.foundryClient = foundryClient;
    this.logger = logger.child({ component: 'ActorManagementTools' });
    this.systemRegistry = systemRegistry ?? null;
  }

  private async getAdapter() {
    if (!this.systemRegistry) return null;
    const gameSystem = await detectGameSystem(this.foundryClient, this.logger);
    return this.systemRegistry.getAdapter(gameSystem);
  }

  getToolDefinitions() {
    return [
      {
        name: 'manage-actors',
        description:
          'Create, update, or delete Actor documents in Foundry VTT. Works with any game system.\n' +
          '- "create": Create one or more actors of any type with arbitrary system data.\n' +
          '- "update": Update one or more existing actors by ID. Merges into existing system data.\n' +
          '- "delete": Permanently delete one or more actors by ID.\n' +
          '- "place": Put existing world actors on a scene as tokens: by layout on the current scene,\n' +
          '  or with "tokens" at exact grid positions on any scene, each with its own name, image and\n' +
          '  visibility (e.g. hidden, numbered enemies before a fight).\n' +
          '- "update-items": Update embedded items on an actor by item ID.\n' +
          '- "delete-items": Delete embedded items from an actor by item ID.\n' +
          '- "describe": Return system-specific actor schema notes (actor types, item restrictions,\n' +
          '  field paths, skill shorthands). Call this before creating actors in an unfamiliar system.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: [
                'create',
                'update',
                'delete',
                'place',
                'update-items',
                'delete-items',
                'describe',
              ],
              description:
                'Operation to perform: "create" / "update" / "delete" actors, ' +
                '"place" existing world actors as tokens on a scene, ' +
                '"update-items" / "delete-items" for embedded items, ' +
                'or "describe" to get system-specific schema notes.',
            },
            // ── create ──────────────────────────────────────────────────────
            actors: {
              type: 'array',
              minItems: 1,
              description:
                'Required for "create". One or more actor definitions. ' +
                'Each must have a name and a type valid for the active game system.',
              items: {
                type: 'object',
                properties: {
                  name: {
                    type: 'string',
                    description: 'Display name of the actor.',
                  },
                  type: {
                    type: 'string',
                    description:
                      'Actor type as defined by the game system ' +
                      '(e.g. "traveller", "npc", "creature", "spacecraft", "vehicle", "world").',
                  },
                  img: {
                    type: 'string',
                    description: 'Optional icon/portrait path.',
                  },
                  system: {
                    type: 'object',
                    description:
                      'System-specific data. Free-form object — use action:"describe" to get valid field names for the active system.',
                    additionalProperties: true,
                  },
                },
                required: ['name', 'type'],
              },
            },
            folder: {
              type: 'string',
              description:
                'For "create": folder name/ID to place actors in (created if absent). ' +
                'Defaults to "Foundry MCP Actors".',
            },
            // ── update ──────────────────────────────────────────────────────
            updates: {
              type: 'array',
              minItems: 1,
              description:
                'Required for "update". One or more actor patches. ' +
                'Each entry must include "id" plus at least one field to change.',
              items: {
                type: 'object',
                properties: {
                  id: {
                    type: 'string',
                    description: 'ID of the actor to update.',
                  },
                  name: {
                    type: 'string',
                    description: 'New display name.',
                  },
                  img: {
                    type: 'string',
                    description: 'New icon/portrait path.',
                  },
                  system: {
                    type: 'object',
                    description:
                      'System-specific fields to update. Merged into the existing system data ' +
                      '(top-level keys only — nested objects replace, not merge). ' +
                      'Use action:"describe" to get valid field names for the active system.',
                    additionalProperties: true,
                  },
                },
                required: ['id'],
              },
            },
            // ── delete ──────────────────────────────────────────────────────
            ids: {
              type: 'array',
              items: { type: 'string' },
              minItems: 1,
              description: 'Required for "delete". IDs of the actors to delete.',
            },
            // ── place ───────────────────────────────────────────────────────
            actorIds: {
              type: 'array',
              items: { type: 'string' },
              minItems: 1,
              description:
                'Required for "place". IDs of existing world actors to drop as tokens on the ' +
                'current scene.',
            },
            placement: {
              type: 'string',
              enum: ['random', 'grid', 'center'],
              description: 'For "place": token layout strategy. Defaults to "random".',
            },
            hidden: {
              type: 'boolean',
              description:
                'For "place": create the tokens hidden from players (default for every token; a ' +
                'token in "tokens" can override it). Defaults to false.',
            },
            scene: {
              type: 'string',
              description:
                'For "place" with "tokens": scene ID or exact name to place them on, which need not be ' +
                'the active scene. Defaults to the active scene.',
            },
            units: {
              type: 'string',
              enum: ['grid', 'pixels'],
              description:
                'For "place" with "tokens": units of x and y. "grid" (default) counts grid spaces from ' +
                "the top-left corner of the map, so [3, 2] puts the token's top-left corner 3 spaces " +
                'right and 2 down; "pixels" counts map image pixels.',
            },
            tokens: {
              type: 'array',
              minItems: 1,
              maxItems: 100,
              description:
                'For "place": tokens at exact positions, instead of actorIds and placement. The same ' +
                'actor can appear several times (e.g. three zombies with images zombie-1..3).',
              items: {
                type: 'object',
                properties: {
                  actorId: { type: 'string', description: 'ID of an existing world actor' },
                  x: { type: 'number', description: "Token's left edge" },
                  y: { type: 'number', description: "Token's top edge" },
                  name: {
                    type: 'string',
                    description: "Token name (default: the actor's prototype token name)",
                  },
                  image: {
                    type: 'string',
                    description:
                      "Token image path relative to the Foundry Data folder (default: the actor's " +
                      'token image). Only this token changes, not the actor.',
                  },
                  hidden: { type: 'boolean', description: 'Hidden from players' },
                },
                required: ['actorId', 'x', 'y'],
              },
            },
            // ── update-items ─────────────────────────────────────────────────
            actorIdentifier: {
              type: 'string',
              description: 'Required for "update-items" and "delete-items". Actor name or ID.',
            },
            itemUpdates: {
              type: 'array',
              minItems: 1,
              description:
                'Required for "update-items". Patches for embedded items. ' +
                'Each entry must include the item "id" plus fields to change. ' +
                'The "system" object is merged at the top level.',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: 'ID of the embedded item.' },
                  name: { type: 'string', description: 'New display name.' },
                  img: { type: 'string', description: 'New icon path.' },
                  system: {
                    type: 'object',
                    additionalProperties: true,
                    description: 'System fields to update. Passed directly to Foundry.',
                  },
                },
                required: ['id'],
              },
            },
            // ── delete-items ─────────────────────────────────────────────────
            itemIds: {
              type: 'array',
              items: { type: 'string' },
              minItems: 1,
              description: 'Required for "delete-items". IDs of the embedded items to delete.',
            },
          },
          required: ['action'],
        },
      },
    ];
  }

  async handleManageActors(args: any): Promise<any> {
    const { action } = z
      .object({
        action: z.enum([
          'create',
          'update',
          'delete',
          'place',
          'update-items',
          'delete-items',
          'describe',
        ]),
      })
      .parse(args);

    switch (action) {
      case 'create':
        return this.handleCreate(args);
      case 'update':
        return this.handleUpdate(args);
      case 'delete':
        return this.handleDelete(args);
      case 'place':
        return this.handlePlace(args);
      case 'update-items':
        return this.handleUpdateItems(args);
      case 'delete-items':
        return this.handleDeleteItems(args);
      case 'describe':
        return this.handleDescribe();
    }
  }

  // ── place ─────────────────────────────────────────────────────────────────

  private async handlePlace(args: any): Promise<any> {
    if (args?.tokens !== undefined) return this.handlePlaceTokens(args);
    if (args?.scene !== undefined || args?.units !== undefined) {
      throw new Error(
        '"scene" and "units" go with "tokens": give each token an actorId and x, y to place on a ' +
          'specific scene'
      );
    }

    const schema = z.object({
      actorIds: z.array(z.string().min(1)).min(1),
      placement: z.enum(['random', 'grid', 'center']).default('random'),
      hidden: z.boolean().default(false),
    });

    const { actorIds, placement, hidden } = schema.parse(args);

    this.logger.info('Placing existing actors on scene', {
      count: actorIds.length,
      placement,
      hidden,
    });

    // The module already exposes a GM-gated addActorsToScene query taking existing
    // world actor IDs; expose it here rather than only via create-from-compendium.
    return await this.foundryClient.query('foundry-mcp-bridge.addActorsToScene', {
      actorIds,
      placement,
      hidden,
    });
  }

  private async handlePlaceTokens(args: any): Promise<any> {
    if (args.actorIds !== undefined || args.placement !== undefined) {
      throw new Error('Use either "tokens" or "actorIds" with "placement", not both');
    }
    const schema = z.object({
      scene: z.string().min(1).optional(),
      units: z.enum(['grid', 'pixels']).default('grid'),
      hidden: z.boolean().default(false),
      tokens: z
        .array(
          z
            .object({
              actorId: z.string().min(1),
              x: z.number(),
              y: z.number(),
              name: z.string().min(1).optional(),
              image: z.string().min(1).optional(),
              hidden: z.boolean().optional(),
            })
            .strict()
        )
        .min(1)
        .max(100),
    });
    const { scene, units, hidden, tokens } = schema.parse(args);

    this.logger.info('Placing tokens at positions', {
      scene: scene ?? '(active)',
      count: tokens.length,
    });

    return await this.foundryClient.query('foundry-mcp-bridge.place-tokens', {
      scene_identifier: scene,
      units,
      tokens: tokens.map(t => ({ ...t, hidden: t.hidden ?? hidden })),
    });
  }

  private async handleDescribe(): Promise<any> {
    const adapter = await this.getAdapter();
    const notes = adapter?.describeActorSchema?.();
    if (notes) return { schema: notes };
    return { schema: 'No system-specific actor schema notes available for the active system.' };
  }

  // ── create ────────────────────────────────────────────────────────────────

  private async handleCreate(args: any): Promise<any> {
    const schema = z.object({
      actors: z
        .array(
          z.object({
            name: z.string().min(1),
            type: z.string().min(1),
            img: z.string().optional(),
            system: z.record(z.any()).optional(),
          })
        )
        .min(1),
      folder: z.string().optional(),
    });

    const { actors, folder } = schema.parse(args);

    this.logger.info('Creating actors', {
      count: actors.length,
      types: actors.map(a => a.type),
    });

    const adapter = await this.getAdapter();
    const normalizedActors = adapter?.normalizePayload
      ? actors.map(a =>
          a.system !== undefined ? { ...a, system: adapter.normalizePayload!(a.system) } : a
        )
      : actors;

    const result = await this.foundryClient.query('foundry-mcp-bridge.createActors', {
      actors: normalizedActors,
      folder,
    });

    return result;
  }

  // ── update ────────────────────────────────────────────────────────────────

  private async handleUpdate(args: any): Promise<any> {
    const schema = z.object({
      updates: z
        .array(
          z.object({
            id: z.string().min(1),
            name: z.string().optional(),
            img: z.string().optional(),
            system: z.record(z.any()).optional(),
          })
        )
        .min(1),
    });

    const { updates } = schema.parse(args);

    this.logger.info('Updating actors', { count: updates.length });

    const adapter = await this.getAdapter();
    const normalizedUpdates = adapter?.normalizePayload
      ? updates.map(u =>
          u.system !== undefined ? { ...u, system: adapter.normalizePayload!(u.system) } : u
        )
      : updates;

    const result = await this.foundryClient.query('foundry-mcp-bridge.updateActors', {
      updates: normalizedUpdates,
    });

    return result;
  }

  // ── delete ────────────────────────────────────────────────────────────────

  private async handleDelete(args: any): Promise<any> {
    const schema = z.object({
      ids: z.array(z.string().min(1)).min(1),
    });

    const { ids } = schema.parse(args);

    this.logger.info('Deleting actors', { count: ids.length });

    const result = await this.foundryClient.query('foundry-mcp-bridge.deleteActors', { ids });

    return result;
  }

  // ── update-items ────────────────────────────────────────────────────────────

  private async handleUpdateItems(args: any): Promise<any> {
    const schema = z.object({
      actorIdentifier: z.string().min(1),
      itemUpdates: z
        .array(
          z
            .object({
              id: z.string().min(1),
              name: z.string().optional(),
              img: z.string().optional(),
              system: z.record(z.any()).optional(),
              effects: z.unknown().optional(),
            })
            .superRefine((update, ctx) => {
              if (Object.prototype.hasOwnProperty.call(update, 'effects')) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ['effects'],
                  message:
                    'Item ActiveEffects are not supported by update-items and require dedicated effect management.',
                });
              }
            })
        )
        .min(1),
    });

    const { actorIdentifier, itemUpdates } = schema.parse(args);

    this.logger.info('Updating actor embedded items', {
      actorIdentifier,
      count: itemUpdates.length,
    });

    const result = await this.foundryClient.query('foundry-mcp-bridge.updateActorItems', {
      actorIdentifier,
      itemUpdates,
    });

    return result;
  }

  // ── delete-items ────────────────────────────────────────────────────────────

  private async handleDeleteItems(args: any): Promise<any> {
    const schema = z.object({
      actorIdentifier: z.string().min(1),
      itemIds: z.array(z.string().min(1)).min(1),
    });

    const { actorIdentifier, itemIds } = schema.parse(args);

    this.logger.info('Deleting actor embedded items', {
      actorIdentifier,
      count: itemIds.length,
    });

    const result = await this.foundryClient.query('foundry-mcp-bridge.deleteActorItems', {
      actorIdentifier,
      itemIds,
    });

    return result;
  }
}

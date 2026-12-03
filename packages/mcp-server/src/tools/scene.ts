import { z } from 'zod';
import { FoundryClient } from '../foundry-client.js';
import { Logger } from '../logger.js';

const GRID_TYPES = [
  'square',
  'gridless',
  'hex-odd-rows',
  'hex-even-rows',
  'hex-odd-columns',
  'hex-even-columns',
] as const;

const WALL_TYPES = ['normal', 'terrain', 'invisible', 'ethereal', 'door', 'secret-door'] as const;
const DOOR_STATES = ['closed', 'open', 'locked'] as const;
const COORDINATE_UNITS = ['grid', 'pixels'] as const;

/** Upper bounds so a single call can't flood a scene. */
const MAX_WALL_SEGMENTS = 1000;
const MAX_LIGHTS = 200;
const MAX_DRAWINGS = 200;
const DRAWING_SHAPES = ['rectangle', 'ellipse', 'polygon', 'text'] as const;

const sceneSettingsSchema = {
  background_image: z.string().min(1).nullable().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  padding: z.number().min(0).max(0.5).optional(),
  background_color: z.string().optional(),
  background_offset_x: z.number().int().optional(),
  background_offset_y: z.number().int().optional(),
  grid_type: z.enum(GRID_TYPES).optional(),
  grid_size: z.number().int().min(20).optional(),
  grid_distance: z.number().positive().optional(),
  grid_units: z.string().optional(),
  grid_color: z.string().optional(),
  grid_alpha: z.number().min(0).max(1).optional(),
  token_vision: z.boolean().optional(),
  darkness: z.number().min(0).max(1).optional(),
  global_light: z.boolean().optional(),
  navigation: z.boolean().optional(),
};

const createSceneSchema = z.object({
  name: z.string().min(1),
  folder: z.string().min(1).optional(),
  activate: z.boolean().default(false),
  ...sceneSettingsSchema,
  // Required: left to Foundry's default, a battle map can end up without vision.
  token_vision: z.boolean({
    required_error:
      'token_vision is required: on for battle maps with walls/lights, off for world maps or ' +
      'handouts; if the scene type is unclear, ask the GM',
  }),
});

const updateSceneSchema = z.object({
  scene_identifier: z.string().min(1),
  name: z.string().min(1).optional(),
  ...sceneSettingsSchema,
});

const pointSchema = z.tuple([z.number(), z.number()]);

const addWallsSchema = z.object({
  scene_identifier: z.string().min(1),
  units: z.enum(COORDINATE_UNITS).default('grid'),
  clear_existing: z.boolean().default(false),
  walls: z
    .array(
      z.object({
        points: z.array(pointSchema).min(2),
        closed: z.boolean().default(false),
        type: z.enum(WALL_TYPES).default('normal'),
        door_state: z.enum(DOOR_STATES).optional(),
      })
    )
    .min(1),
});

const addLightsSchema = z.object({
  scene_identifier: z.string().min(1),
  units: z.enum(COORDINATE_UNITS).default('grid'),
  clear_existing: z.boolean().default(false),
  lights: z
    .array(
      z.object({
        x: z.number(),
        y: z.number(),
        bright: z.number().min(0).default(0),
        dim: z.number().min(0),
        color: z.string().optional(),
        alpha: z.number().min(0).max(1).optional(),
        animation: z.string().optional(),
        animation_speed: z.number().int().min(0).max(10).optional(),
        animation_intensity: z.number().int().min(0).max(10).optional(),
        hidden: z.boolean().optional(),
      })
    )
    .min(1)
    .max(MAX_LIGHTS),
});

const addDrawingsSchema = z.object({
  scene_identifier: z.string().min(1),
  units: z.enum(COORDINATE_UNITS).default('grid'),
  clear_existing: z.boolean().default(false),
  drawings: z
    .array(
      z
        .object({
          shape: z.enum(DRAWING_SHAPES).default('rectangle'),
          x: z.number().optional(),
          y: z.number().optional(),
          width: z.number().positive().optional(),
          height: z.number().positive().optional(),
          points: z.array(pointSchema).min(3).optional(),
          fill_color: z.string().optional(),
          fill_alpha: z.number().min(0).max(1).optional(),
          stroke_color: z.string().optional(),
          stroke_width: z.number().int().min(0).max(64).optional(),
          stroke_alpha: z.number().min(0).max(1).optional(),
          text: z.string().optional(),
          font_size: z.number().int().min(8).max(256).optional(),
          text_color: z.string().optional(),
          hidden: z.boolean().optional(),
          locked: z.boolean().optional(),
        })
        .strict()
    )
    .min(1)
    .max(MAX_DRAWINGS),
});

/** Number of straight segments a wall polyline expands into. */
function countWallSegments(walls: z.infer<typeof addWallsSchema>['walls']): number {
  return walls.reduce((sum, w) => sum + (w.points.length - 1) + (w.closed ? 1 : 0), 0);
}

/** JSON-schema properties shared by create-scene and update-scene. */
const sceneSettingsProperties = {
  background_image: {
    type: ['string', 'null'],
    description:
      'Background image path relative to the Foundry Data folder, e.g. "maps/swamp/river.jpg". ' +
      'On create-scene, width and height default to the image size. null removes the background (update-scene only).',
  },
  width: {
    type: 'integer',
    description: 'Scene width in pixels (defaults to the background image width)',
  },
  height: {
    type: 'integer',
    description: 'Scene height in pixels (defaults to the background image height)',
  },
  padding: {
    type: 'number',
    description: 'Padding around the scene as a fraction of its size, 0 to 0.5',
  },
  background_color: { type: 'string', description: 'Background colour, e.g. "#000000"' },
  background_offset_x: {
    type: 'integer',
    description:
      'Shift the background image horizontally by this many pixels to line it up with the grid',
  },
  background_offset_y: {
    type: 'integer',
    description:
      'Shift the background image vertically by this many pixels to line it up with the grid',
  },
  grid_type: { type: 'string', enum: [...GRID_TYPES], description: 'Grid shape' },
  grid_size: {
    type: 'integer',
    description:
      'Size of one grid space in pixels. For a map image with a known grid, image width / squares across.',
  },
  grid_distance: { type: 'number', description: 'Distance one grid space represents, e.g. 5' },
  grid_units: { type: 'string', description: 'Distance units, e.g. "ft" or "m"' },
  grid_color: { type: 'string', description: 'Grid line colour, e.g. "#000000"' },
  grid_alpha: {
    type: 'number',
    description:
      "Grid line opacity 0-1. Use 0 to hide Foundry's grid when the map image has a grid drawn on it.",
  },
  token_vision: {
    type: 'boolean',
    description:
      'Whether tokens only see what their vision allows (needs walls and lights to be useful). ' +
      'On for battle maps, off for world maps and handouts; ask the GM if unsure.',
  },
  darkness: { type: 'number', description: 'Darkness level 0 (day) to 1 (night)' },
  global_light: {
    type: 'boolean',
    description: 'Global illumination: lights the whole scene regardless of light sources',
  },
  navigation: { type: 'boolean', description: 'Show the scene in the top navigation bar' },
};

const COORDINATE_HELP =
  'With units "grid" (the default), coordinates are measured in grid spaces from the top-left corner ' +
  'of the map: [0, 0] is the top-left corner, [3, 2] is the grid intersection 3 spaces right and 2 down, ' +
  'and 3.5 is the middle of the 4th column. Fractions are allowed. With units "pixels", coordinates are ' +
  'pixels from the top-left corner of the map image (padding is added automatically).';

const ADD_WALLS_HELP =
  'Add walls and doors to a scene. Each wall is a polyline: a list of points joined by straight segments ' +
  '(set closed to also join the last point back to the first, e.g. to outline a hut). ' +
  'Types: "normal" blocks movement, sight, light and sound; "terrain" blocks sight beyond the first wall ' +
  '(bushes, reeds); "invisible" blocks movement only; "ethereal" blocks sight but not movement; ' +
  '"door" and "secret-door" are single-segment doors.';

const ADD_LIGHTS_HELP =
  'Add light sources (lanterns, torches, campfires) to a scene. bright and dim are radii in the ' +
  "scene's grid distance units (e.g. feet).";

const ADD_DRAWINGS_HELP =
  'Add Foundry drawings (the same objects as the Drawing tools in the scene controls, editable by ' +
  'hand afterwards) to a scene: buildings and their floors, marked areas (a door, a trap, difficult ' +
  'terrain), labels. Shapes: "rectangle" and "ellipse" take x, y (top-left corner), width and height; ' +
  '"polygon" takes points (at least 3, closed automatically); "text" is a label in a box at x, y with ' +
  'width and height. Give fill_color for a filled shape (fill_alpha default 0.5); the outline uses ' +
  'stroke_color and stroke_width in pixels (default 4; 0 for none). text is drawn in the middle of any ' +
  'shape. Drawings do not block movement or sight: add walls and doors with add-walls.';

export interface SceneToolsOptions {
  foundryClient: FoundryClient;
  logger: Logger;
}

export class SceneTools {
  private foundryClient: FoundryClient;
  private logger: Logger;

  constructor({ foundryClient, logger }: SceneToolsOptions) {
    this.foundryClient = foundryClient;
    this.logger = logger.child({ component: 'SceneTools' });
  }

  /**
   * Tool definitions for scene operations
   */
  getToolDefinitions() {
    return [
      {
        name: 'get-current-scene',
        description:
          'Get information about the currently active scene, including tokens, layout, and the music binding (playlist + playlistSound)',
        inputSchema: {
          type: 'object',
          properties: {
            includeTokens: {
              type: 'boolean',
              description: 'Whether to include detailed token information (default: true)',
              default: true,
            },
            includeHidden: {
              type: 'boolean',
              description: 'Whether to include hidden tokens and elements (default: false)',
              default: false,
            },
          },
        },
      },
      {
        name: 'get-world-info',
        description: 'Get basic information about the Foundry world and system',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'update-scene-music',
        description:
          'Set or clear the music binding of a scene. Pass playlist and optionally playlist_sound (ids or unique names, null to clear). Writes through the scene document API and syncs live to connected clients.',
        inputSchema: {
          type: 'object',
          properties: {
            scene_identifier: {
              type: 'string',
              description: 'Scene id or exact name',
            },
            playlist: {
              type: ['string', 'null'],
              description: 'Playlist id or unique name, or null to clear',
            },
            playlist_sound: {
              type: ['string', 'null'],
              description: 'PlaylistSound id or unique name within the playlist, or null to clear',
            },
          },
          required: ['scene_identifier'],
        },
      },
      {
        name: 'create-scene',
        description:
          'Create a new scene from a battle map image: background, size, grid, vision and lighting. ' +
          'Width and height default to the image size. The scene is not activated for players unless activate is true. ' +
          'Use add-walls and add-lights afterwards to add walls, doors and light sources. ' +
          'token_vision is required: decide it from the kind of scene (on for battle maps with ' +
          'walls or lights, off for world/region maps, handouts or theatre-of-mind backdrops) and ' +
          'ask the GM when the kind of scene is unclear.',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Scene name' },
            folder: {
              type: 'string',
              description:
                'Scene folder name or ID (created if a folder with that name does not exist)',
            },
            activate: {
              type: 'boolean',
              description: 'Activate the scene for all players after creating it (default: false)',
              default: false,
            },
            ...sceneSettingsProperties,
          },
          required: ['name', 'token_vision'],
        },
      },
      {
        name: 'update-scene',
        description:
          'Change settings of an existing scene: name, background image, size, grid, vision, darkness and lighting. ' +
          'Only the fields passed are changed.',
        inputSchema: {
          type: 'object',
          properties: {
            scene_identifier: { type: 'string', description: 'Scene ID or exact name' },
            name: { type: 'string', description: 'New scene name' },
            ...sceneSettingsProperties,
          },
          required: ['scene_identifier'],
        },
      },
      {
        name: 'add-walls',
        description: `${ADD_WALLS_HELP} ${COORDINATE_HELP} At most ${MAX_WALL_SEGMENTS} segments per call.`,
        inputSchema: {
          type: 'object',
          properties: {
            scene_identifier: { type: 'string', description: 'Scene ID or exact name' },
            units: {
              type: 'string',
              enum: [...COORDINATE_UNITS],
              description: 'Coordinate units (default: grid)',
              default: 'grid',
            },
            clear_existing: {
              type: 'boolean',
              description: 'Delete all existing walls on the scene first (default: false)',
              default: false,
            },
            walls: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  points: {
                    type: 'array',
                    items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
                    minItems: 2,
                    description: 'Points [x, y] joined in order by wall segments',
                  },
                  closed: {
                    type: 'boolean',
                    description: 'Also join the last point back to the first (default: false)',
                    default: false,
                  },
                  type: {
                    type: 'string',
                    enum: [...WALL_TYPES],
                    description: 'Wall type (default: normal)',
                    default: 'normal',
                  },
                  door_state: {
                    type: 'string',
                    enum: [...DOOR_STATES],
                    description: 'Initial state for door and secret-door walls (default: closed)',
                  },
                },
                required: ['points'],
              },
            },
          },
          required: ['scene_identifier', 'walls'],
        },
      },
      {
        name: 'add-lights',
        description: `${ADD_LIGHTS_HELP} ${COORDINATE_HELP} At most ${MAX_LIGHTS} lights per call.`,
        inputSchema: {
          type: 'object',
          properties: {
            scene_identifier: { type: 'string', description: 'Scene ID or exact name' },
            units: {
              type: 'string',
              enum: [...COORDINATE_UNITS],
              description: 'Coordinate units for x and y (default: grid)',
              default: 'grid',
            },
            clear_existing: {
              type: 'boolean',
              description: 'Delete all existing lights on the scene first (default: false)',
              default: false,
            },
            lights: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  x: { type: 'number', description: 'Light centre x' },
                  y: { type: 'number', description: 'Light centre y' },
                  bright: { type: 'number', description: 'Bright light radius (default: 0)' },
                  dim: { type: 'number', description: 'Dim light radius' },
                  color: { type: 'string', description: 'Light colour, e.g. "#ff9933"' },
                  alpha: { type: 'number', description: 'Colour intensity 0-1' },
                  animation: {
                    type: 'string',
                    description: 'Animation type, e.g. "torch", "flame", "pulse", "fog"',
                  },
                  animation_speed: { type: 'integer', description: 'Animation speed 0-10' },
                  animation_intensity: { type: 'integer', description: 'Animation intensity 0-10' },
                  hidden: {
                    type: 'boolean',
                    description: 'Create the light switched off (hidden)',
                  },
                },
                required: ['x', 'y', 'dim'],
              },
            },
          },
          required: ['scene_identifier', 'lights'],
        },
      },
      {
        name: 'add-drawings',
        description: `${ADD_DRAWINGS_HELP} ${COORDINATE_HELP} Sizes use the same units. At most ${MAX_DRAWINGS} drawings per call.`,
        inputSchema: {
          type: 'object',
          properties: {
            scene_identifier: { type: 'string', description: 'Scene ID or exact name' },
            units: {
              type: 'string',
              enum: [...COORDINATE_UNITS],
              description: 'Units for positions and sizes (default: grid)',
              default: 'grid',
            },
            clear_existing: {
              type: 'boolean',
              description: 'Delete all existing drawings on the scene first (default: false)',
              default: false,
            },
            drawings: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  shape: {
                    type: 'string',
                    enum: [...DRAWING_SHAPES],
                    description: 'Shape (default: rectangle)',
                    default: 'rectangle',
                  },
                  x: { type: 'number', description: 'Left edge (rectangle, ellipse, text)' },
                  y: { type: 'number', description: 'Top edge (rectangle, ellipse, text)' },
                  width: { type: 'number', description: 'Width (rectangle, ellipse, text)' },
                  height: { type: 'number', description: 'Height (rectangle, ellipse, text)' },
                  points: {
                    type: 'array',
                    items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
                    description: 'Polygon corners [x, y] (polygon only)',
                  },
                  fill_color: { type: 'string', description: 'Fill colour, e.g. "#6b4a2b"' },
                  fill_alpha: { type: 'number', description: 'Fill opacity 0-1 (default 0.5)' },
                  stroke_color: { type: 'string', description: 'Outline colour' },
                  stroke_width: {
                    type: 'integer',
                    description: 'Outline width in pixels (default 4, 0 for none)',
                  },
                  stroke_alpha: { type: 'number', description: 'Outline opacity 0-1' },
                  text: { type: 'string', description: 'Label text (required for shape "text")' },
                  font_size: { type: 'integer', description: 'Font size 8-256 (default 48)' },
                  text_color: { type: 'string', description: 'Text colour (default white)' },
                  hidden: { type: 'boolean', description: 'Visible to the GM only' },
                  locked: { type: 'boolean', description: 'Lock against accidental editing' },
                },
              },
            },
          },
          required: ['scene_identifier', 'drawings'],
        },
      },
    ];
  }

  async handleCreateScene(args: any): Promise<any> {
    const parsed = createSceneSchema.parse(args);
    if (parsed.background_image === null) {
      throw new Error('background_image cannot be null when creating a scene; omit it instead');
    }
    this.logger.info('Creating scene', { name: parsed.name });
    return this.forward('create-scene', parsed, 'create scene');
  }

  async handleUpdateScene(args: any): Promise<any> {
    const parsed = updateSceneSchema.parse(args);
    const { scene_identifier, ...changes } = parsed;
    if (Object.keys(changes).length === 0) {
      throw new Error('Nothing to update: pass at least one scene setting');
    }
    this.logger.info('Updating scene', { scene_identifier });
    return this.forward('update-scene', parsed, 'update scene');
  }

  async handleAddWalls(args: any): Promise<any> {
    const parsed = addWallsSchema.parse(args);
    const segments = countWallSegments(parsed.walls);
    if (segments > MAX_WALL_SEGMENTS) {
      throw new Error(
        `Too many wall segments (${segments}); at most ${MAX_WALL_SEGMENTS} per call`
      );
    }
    for (const wall of parsed.walls) {
      const isDoor = wall.type === 'door' || wall.type === 'secret-door';
      if (isDoor && (wall.points.length !== 2 || wall.closed)) {
        throw new Error('A door must be a single segment: exactly two points and closed false');
      }
      if (!isDoor && wall.door_state) {
        throw new Error('door_state only applies to door and secret-door walls');
      }
    }
    this.logger.info('Adding walls', { scene_identifier: parsed.scene_identifier, segments });
    return this.forward('add-walls', parsed, 'add walls');
  }

  async handleAddLights(args: any): Promise<any> {
    const parsed = addLightsSchema.parse(args);
    for (const light of parsed.lights) {
      if (light.bright > light.dim) {
        throw new Error("A light's bright radius cannot be larger than its dim radius");
      }
    }
    this.logger.info('Adding lights', {
      scene_identifier: parsed.scene_identifier,
      count: parsed.lights.length,
    });
    return this.forward('add-lights', parsed, 'add lights');
  }

  async handleAddDrawings(args: any): Promise<any> {
    const parsed = addDrawingsSchema.parse(args);
    parsed.drawings.forEach((d, i) => {
      const where = `Drawing ${i + 1} (${d.shape})`;
      if (d.shape === 'polygon') {
        if (!d.points) throw new Error(`${where} needs points`);
        if (d.x !== undefined || d.y !== undefined || d.width || d.height) {
          throw new Error(`${where} takes points, not x/y/width/height`);
        }
      } else {
        if (d.points) throw new Error(`${where} takes x/y/width/height, not points`);
        if (d.x === undefined || d.y === undefined || !d.width || !d.height) {
          throw new Error(`${where} needs x, y, width and height`);
        }
      }
      if (d.shape === 'text' && !d.text) throw new Error(`${where} needs text`);
    });
    this.logger.info('Adding drawings', {
      scene_identifier: parsed.scene_identifier,
      count: parsed.drawings.length,
    });
    return this.forward('add-drawings', parsed, 'add drawings');
  }

  private async forward(query: string, data: any, action: string): Promise<any> {
    try {
      return await this.foundryClient.query(`foundry-mcp-bridge.${query}`, data);
    } catch (error) {
      this.logger.error(`Failed to ${action}`, error);
      throw new Error(
        `Failed to ${action}: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  async handleGetCurrentScene(args: any): Promise<any> {
    const schema = z.object({
      includeTokens: z.boolean().default(true),
      includeHidden: z.boolean().default(false),
    });

    const { includeTokens, includeHidden } = schema.parse(args);

    this.logger.info('Getting current scene information', { includeTokens, includeHidden });

    try {
      const sceneData = await this.foundryClient.query('foundry-mcp-bridge.getActiveScene');

      this.logger.debug('Successfully retrieved scene data', {
        sceneId: sceneData.id,
        sceneName: sceneData.name,
        tokenCount: sceneData.tokens?.length || 0,
      });

      return this.formatSceneResponse(sceneData, includeTokens, includeHidden);
    } catch (error) {
      this.logger.error('Failed to get current scene', error);
      throw new Error(
        `Failed to get current scene: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  async handleGetWorldInfo(_args: any): Promise<any> {
    this.logger.info('Getting world information');

    try {
      const worldData = await this.foundryClient.query('foundry-mcp-bridge.getWorldInfo');

      this.logger.debug('Successfully retrieved world data', {
        worldId: worldData.id,
        system: worldData.system,
      });

      return this.formatWorldResponse(worldData);
    } catch (error) {
      this.logger.error('Failed to get world information', error);
      throw new Error(
        `Failed to get world information: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  async handleUpdateSceneMusic(args: any): Promise<any> {
    const schema = z.object({
      scene_identifier: z.string().min(1),
      playlist: z.string().nullable().optional(),
      playlist_sound: z.string().nullable().optional(),
    });
    const parsed = schema.parse(args);

    this.logger.info('Updating scene music', { scene_identifier: parsed.scene_identifier });
    try {
      const result = await this.foundryClient.query(
        'foundry-mcp-bridge.update-scene-music',
        parsed
      );
      this.logger.info('Scene music updated', { scene_identifier: parsed.scene_identifier });
      return { success: true, ...result };
    } catch (error) {
      this.logger.error('Failed to update scene music', error);
      throw new Error(
        `Failed to update scene music: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  private formatSceneResponse(sceneData: any, includeTokens: boolean, includeHidden: boolean): any {
    const response: any = {
      id: sceneData.id,
      name: sceneData.name,
      active: sceneData.active,
      dimensions: {
        width: sceneData.width,
        height: sceneData.height,
        padding: sceneData.padding,
      },
      hasBackground: !!sceneData.background,
      navigation: sceneData.navigation,
      music: sceneData.music || { playlist: null, playlistSound: null },
      elements: {
        walls: sceneData.walls || 0,
        lights: sceneData.lights || 0,
        sounds: sceneData.sounds || 0,
        notes: sceneData.notes?.length || 0,
      },
    };

    if (includeTokens && sceneData.tokens) {
      response.tokens = this.formatTokens(sceneData.tokens, includeHidden);
      response.tokenSummary = this.createTokenSummary(sceneData.tokens, includeHidden);
    }

    if (sceneData.notes && sceneData.notes.length > 0) {
      response.notes = sceneData.notes.map((note: any) => ({
        id: note.id,
        text: this.truncateText(note.text, 100),
        position: { x: note.x, y: note.y },
      }));
    }

    return response;
  }

  private formatTokens(tokens: any[], includeHidden: boolean): any[] {
    return tokens
      .filter(token => includeHidden || !token.hidden)
      .map(token => ({
        id: token.id,
        name: token.name,
        position: {
          x: token.x,
          y: token.y,
        },
        size: {
          width: token.width,
          height: token.height,
        },
        actorId: token.actorId,
        disposition: this.getDispositionName(token.disposition),
        hidden: token.hidden,
        hasImage: !!token.img,
      }));
  }

  private createTokenSummary(tokens: any[], includeHidden: boolean): any {
    const visibleTokens = includeHidden ? tokens : tokens.filter(t => !t.hidden);

    const summary = {
      total: visibleTokens.length,
      byDisposition: {
        friendly: 0,
        neutral: 0,
        hostile: 0,
        unknown: 0,
      },
      hasActors: 0,
      withoutActors: 0,
    };

    visibleTokens.forEach(token => {
      // Count by disposition
      const disposition = this.getDispositionName(token.disposition);
      if (disposition in summary.byDisposition) {
        summary.byDisposition[disposition as keyof typeof summary.byDisposition]++;
      } else {
        summary.byDisposition.unknown++;
      }

      // Count actor association
      if (token.actorId) {
        summary.hasActors++;
      } else {
        summary.withoutActors++;
      }
    });

    return summary;
  }

  private formatWorldResponse(worldData: any): any {
    return {
      id: worldData.id,
      title: worldData.title,
      system: {
        id: worldData.system,
        version: worldData.systemVersion,
      },
      foundry: {
        version: worldData.foundryVersion,
      },
      users: {
        total: worldData.users?.length || 0,
        active: worldData.users?.filter((u: any) => u.active).length || 0,
        gms: worldData.users?.filter((u: any) => u.isGM).length || 0,
        players: worldData.users?.filter((u: any) => !u.isGM).length || 0,
      },
      activeUsers:
        worldData.users
          ?.filter((u: any) => u.active)
          .map((u: any) => ({
            id: u.id,
            name: u.name,
            isGM: u.isGM,
          })) || [],
    };
  }

  private getDispositionName(disposition: number): string {
    switch (disposition) {
      case -1:
        return 'hostile';
      case 0:
        return 'neutral';
      case 1:
        return 'friendly';
      default:
        return 'unknown';
    }
  }

  private truncateText(text: string, maxLength: number): string {
    if (!text || text.length <= maxLength) {
      return text;
    }
    return text.substring(0, maxLength - 3) + '...';
  }
}

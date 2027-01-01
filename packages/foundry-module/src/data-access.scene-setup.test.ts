/**
 * Scene setup: manage-scene (createScene / updateScene) and add-scene-elements.
 *
 * - manage-scene create sizes the scene from the background image, keeps it inactive unless
 *   asked, and passes the background in the legacy shape that v13 stores and v14's
 *   Scene#_preCreate converts into the first Level.
 * - manage-scene update writes the background to the first Level on v14 and to the Scene on v13.
 * - Wall and light coordinates are grid spaces (or image pixels) from the map's top-left
 *   corner and are shifted by the scene padding into canvas coordinates.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FoundryDataAccess } from './data-access.js';

const GRID_TYPES = { GRIDLESS: 0, SQUARE: 1, HEXODDR: 2, HEXEVENR: 3, HEXODDQ: 4, HEXEVENQ: 5 };
const SENSE = { NONE: 0, LIMITED: 10, NORMAL: 20, PROXIMITY: 30, DISTANCE: 40 };
const MOVE = { NONE: 0, NORMAL: 20 };
const DOORS = { NONE: 0, DOOR: 1, SECRET: 2 };
const DOOR_STATES = { CLOSED: 0, OPEN: 1, LOCKED: 2 };

/** A 26 x 39 map at 140 px per square with 0.1 padding (offset rounded to whole squares). */
function makeScene(version: 13 | 14 = 14) {
  const firstLevel = { background: { src: 'old.jpg' }, update: vi.fn().mockResolvedValue({}) };
  return {
    id: 'sc1',
    name: 'Swamp River',
    active: false,
    _source: {
      width: 3640,
      height: 5460,
      padding: 0.1,
      grid: { type: 1, size: 140, distance: 5, units: 'ft' },
      tokenVision: false,
      environment: { darknessLevel: 0 },
      background: version === 13 ? { src: 'old.jpg' } : undefined,
    },
    dimensions: { size: 140, sceneX: 420, sceneY: 560, sceneWidth: 3640, sceneHeight: 5460 },
    walls: { contents: [{ id: 'w1' }, { id: 'w2' }], size: 2 },
    lights: { contents: [{ id: 'l1' }], size: 1 },
    drawings: { contents: [{ id: 'd1' }], size: 1 },
    tiles: { contents: [{ id: 't1' }], size: 1 },
    levels: version === 14 ? { size: 1 } : undefined,
    firstLevel: version === 14 ? firstLevel : undefined,
    update: vi.fn().mockResolvedValue({}),
    activate: vi.fn().mockResolvedValue({}),
    createEmbeddedDocuments: vi.fn(async (_type: string, docs: any[]) => docs),
    deleteEmbeddedDocuments: vi.fn(async (_type: string, ids: string[]) => ids),
  };
}

/** Image stub: loads any path except ones containing "missing". */
class FakeImage {
  naturalWidth = 3640;
  naturalHeight = 5460;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(value: string) {
    queueMicrotask(() => (value.includes('missing') ? this.onerror?.() : this.onload?.()));
  }
}

function stubWorld(
  options: { scenes?: any[]; writesAllowed?: boolean; folders?: any[]; version?: 13 | 14 } = {}
) {
  const version = options.version ?? 14;
  const created: any[] = [];
  const sceneCreate = vi.fn(async (data: any) => {
    const scene = { ...makeScene(version), ...data, _source: data };
    created.push(scene);
    return scene;
  });
  const folderCreate = vi.fn(async (data: any) => ({ id: 'newFolder', ...data }));
  vi.stubGlobal('game', {
    ready: true,
    world: { id: 'world-1' },
    release: { generation: version },
    user: { id: 'gm', name: 'GM', isGM: true },
    settings: { get: () => options.writesAllowed ?? true },
    scenes: { contents: options.scenes ?? [] },
    folders: { contents: options.folders ?? [] },
  });
  vi.stubGlobal('CONST', {
    GRID_TYPES,
    EDGE_SENSE_TYPES: SENSE,
    WALL_MOVEMENT_TYPES: MOVE,
    WALL_DOOR_TYPES: DOORS,
    WALL_DOOR_STATES: DOOR_STATES,
  });
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('Scene', {
    create: sceneCreate,
    schema: { has: (key: string) => version === 14 && key === 'levels' },
  });
  vi.stubGlobal('Folder', { create: folderCreate });
  return { sceneCreate, folderCreate, created };
}

const access = () => Object.create(FoundryDataAccess.prototype) as FoundryDataAccess;

describe('scene setup', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('createScene', () => {
    it('sizes the scene from the image, keeps it inactive and sets the Level background on v14', async () => {
      const { sceneCreate, created } = stubWorld();

      const result = await access().createScene({
        name: 'Swamp River',
        background_image: 'maps/swamp/river.jpg',
        grid_type: 'square',
        grid_size: 140,
        grid_distance: 5,
        grid_units: 'ft',
        token_vision: false,
        darkness: 0.3,
      });

      const data = sceneCreate.mock.calls[0][0];
      expect(data).toMatchObject({
        name: 'Swamp River',
        active: false,
        width: 3640,
        height: 5460,
        tokenVision: false,
        grid: { type: GRID_TYPES.SQUARE, size: 140, distance: 5, units: 'ft' },
        environment: { darknessLevel: 0.3 },
      });
      // Scene.create() drops the legacy background key on v14, so it isn't sent.
      expect(data.background).toBeUndefined();
      expect(created[0].firstLevel.update).toHaveBeenCalledWith({
        background: { src: 'maps/swamp/river.jpg' },
      });
      expect(result).toMatchObject({ success: true, gridSpaces: { columns: 26, rows: 39 } });
    });

    it('keeps explicit dimensions and passes the offset as shiftX/shiftY on v14', async () => {
      const { sceneCreate } = stubWorld();

      await access().createScene({
        name: 'Cropped',
        background_image: 'maps/a.jpg',
        width: 2000,
        height: 1000,
        background_offset_x: 7,
        background_offset_y: -3,
      });

      expect(sceneCreate.mock.calls[0][0]).toMatchObject({
        width: 2000,
        height: 1000,
        shiftX: 7,
        shiftY: -3,
      });
    });

    it('passes the background on the Scene on v13', async () => {
      const { sceneCreate } = stubWorld({ version: 13 });

      await access().createScene({
        name: 'Cropped',
        background_image: 'maps/a.jpg',
        width: 2000,
        height: 1000,
        background_offset_x: 7,
        background_offset_y: -3,
        background_color: '#000000',
      });

      expect(sceneCreate.mock.calls[0][0]).toMatchObject({
        width: 2000,
        height: 1000,
        background: { src: 'maps/a.jpg', offsetX: 7, offsetY: -3 },
        backgroundColor: '#000000',
      });
    });

    it('activates only when asked', async () => {
      const { sceneCreate } = stubWorld();
      const activate = vi.fn().mockResolvedValue({});
      sceneCreate.mockImplementationOnce(async (data: any) => ({
        ...makeScene(),
        ...data,
        _source: data,
        activate,
      }));

      await access().createScene({ name: 'Now', activate: true });

      expect(activate).toHaveBeenCalled();
    });

    it('puts the scene in an existing folder or creates one', async () => {
      const { sceneCreate, folderCreate } = stubWorld({
        folders: [{ id: 'f1', name: 'Battles', type: 'Scene' }],
      });

      await access().createScene({ name: 'A', folder: 'battles' });
      await access().createScene({ name: 'B', folder: 'Swamps' });

      expect(sceneCreate.mock.calls[0][0].folder).toBe('f1');
      expect(folderCreate).toHaveBeenCalledWith({ name: 'Swamps', type: 'Scene' });
      expect(sceneCreate.mock.calls[1][0].folder).toBe('newFolder');
    });

    it('reads the size of an animated (.webm) map from the video', async () => {
      const { sceneCreate } = stubWorld();
      class FakeVideo {
        videoWidth = 2520;
        videoHeight = 1680;
        preload = '';
        muted = false;
        onloadedmetadata: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => this.onloadedmetadata?.());
        }
      }
      vi.stubGlobal('document', { createElement: () => new FakeVideo() });

      await access().createScene({ name: 'Anim', background_image: 'maps/cave.webm' });

      const data = sceneCreate.mock.calls[0][0];
      expect(data.width).toBe(2520);
      expect(data.height).toBe(1680);
    });

    it('fails clearly when the image cannot be loaded', async () => {
      const { sceneCreate } = stubWorld();

      await expect(
        access().createScene({ name: 'X', background_image: 'maps/missing.jpg' })
      ).rejects.toThrow(/Could not load background image "maps\/missing.jpg"/);
      expect(sceneCreate).not.toHaveBeenCalled();
    });

    it('refuses when write operations are disabled', async () => {
      const { sceneCreate } = stubWorld({ writesAllowed: false });

      await expect(access().createScene({ name: 'X' })).rejects.toThrow(/disabled/);
      expect(sceneCreate).not.toHaveBeenCalled();
    });
  });

  describe('updateScene', () => {
    it('writes the background to the first Level on v14', async () => {
      const scene = makeScene(14);
      stubWorld({ scenes: [scene] });

      await access().updateScene({
        scene_identifier: 'swamp river',
        background_image: 'maps/night.jpg',
        background_offset_x: 10,
        grid_alpha: 0,
      });

      expect(scene.firstLevel!.update).toHaveBeenCalledWith({
        background: { src: 'maps/night.jpg' },
      });
      expect(scene.update).toHaveBeenCalledWith({ grid: { alpha: 0 }, shiftX: 10 });
    });

    it('writes the background to the Scene on v13', async () => {
      const scene = makeScene(13);
      stubWorld({ scenes: [scene] });

      await access().updateScene({
        scene_identifier: 'sc1',
        background_image: 'maps/night.jpg',
        background_color: '#000000',
      });

      expect(scene.update).toHaveBeenCalledWith({
        background: { src: 'maps/night.jpg' },
        backgroundColor: '#000000',
      });
    });

    it('updates darkness and global light without touching the Level', async () => {
      const scene = makeScene(14);
      stubWorld({ scenes: [scene] });

      await access().updateScene({ scene_identifier: 'sc1', darkness: 0.8, global_light: false });

      expect(scene.update).toHaveBeenCalledWith({
        environment: { darknessLevel: 0.8, globalLight: { enabled: false } },
      });
      expect(scene.firstLevel!.update).not.toHaveBeenCalled();
    });

    it('reports a missing scene', async () => {
      stubWorld({ scenes: [makeScene()] });

      await expect(access().updateScene({ scene_identifier: 'Nope', darkness: 1 })).rejects.toThrow(
        /Scene not found/
      );
    });
  });

  describe('addSceneElements: walls', () => {
    it('converts grid points to canvas coordinates and expands polylines', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });

      const result = await access().addSceneElements({
        scene_identifier: 'sc1',
        walls: [
          {
            points: [
              [1, 1],
              [3, 1],
              [3, 2],
            ],
            closed: true,
          },
          {
            points: [
              [0, 0],
              [0, 0],
            ],
          },
        ],
      });

      const docs = scene.createEmbeddedDocuments.mock.calls[0][1];
      expect(scene.createEmbeddedDocuments.mock.calls[0][0]).toBe('Wall');
      // [1,1] -> (420 + 140, 560 + 140)
      expect(docs.map((d: any) => d.c)).toEqual([
        [560, 700, 840, 700],
        [840, 700, 840, 840],
        [840, 840, 560, 700],
      ]);
      expect(docs[0]).toMatchObject({ move: MOVE.NORMAL, sight: SENSE.NORMAL, door: DOORS.NONE });
      expect(result.walls).toMatchObject({ created: 3, deleted: 0, skippedZeroLength: 1 });
    });

    it('maps wall types and door states', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });

      await access().addSceneElements({
        scene_identifier: 'sc1',
        walls: [
          {
            points: [
              [0, 0],
              [1, 0],
            ],
            type: 'terrain',
          },
          {
            points: [
              [0, 1],
              [1, 1],
            ],
            type: 'ethereal',
          },
          {
            points: [
              [0, 2],
              [1, 2],
            ],
            type: 'door',
            door_state: 'locked',
          },
          {
            points: [
              [0, 3],
              [1, 3],
            ],
            type: 'secret-door',
          },
        ],
      });

      const docs = scene.createEmbeddedDocuments.mock.calls[0][1];
      expect(docs[0]).toMatchObject({
        move: MOVE.NORMAL,
        sight: SENSE.LIMITED,
        light: SENSE.LIMITED,
      });
      expect(docs[1]).toMatchObject({ move: MOVE.NONE, sight: SENSE.NORMAL });
      expect(docs[2]).toMatchObject({ door: DOORS.DOOR, ds: DOOR_STATES.LOCKED });
      expect(docs[3]).toMatchObject({ door: DOORS.SECRET, ds: DOOR_STATES.CLOSED });
    });

    it('accepts pixel coordinates', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });

      await access().addSceneElements({
        scene_identifier: 'sc1',
        units: 'pixels',
        walls: [
          {
            points: [
              [0, 0],
              [100, 50],
            ],
          },
        ],
      });

      expect(scene.createEmbeddedDocuments.mock.calls[0][1][0].c).toEqual([420, 560, 520, 610]);
    });

    it('rejects points outside the map', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });

      await expect(
        access().addSceneElements({
          scene_identifier: 'sc1',
          walls: [
            {
              points: [
                [0, 0],
                [27, 0],
              ],
            },
          ],
        })
      ).rejects.toThrow(/outside the map, which is 26 x 39 grid spaces/);
      expect(scene.createEmbeddedDocuments).not.toHaveBeenCalled();
    });

    it('clears existing walls only when asked', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });

      const result = await access().addSceneElements({
        scene_identifier: 'sc1',
        clear_existing: true,
        walls: [
          {
            points: [
              [0, 0],
              [1, 0],
            ],
          },
        ],
      });

      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledWith('Wall', ['w1', 'w2']);
      expect(result.walls.deleted).toBe(2);
    });
  });

  describe('addSceneElements: lights', () => {
    it('places lights in canvas coordinates with their config', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });

      const result = await access().addSceneElements({
        scene_identifier: 'sc1',
        lights: [
          {
            x: 3.5,
            y: 2.5,
            bright: 10,
            dim: 20,
            color: '#ff9933',
            alpha: 0.4,
            animation: 'torch',
            animation_speed: 3,
          },
        ],
      });

      expect(scene.createEmbeddedDocuments).toHaveBeenCalledWith('AmbientLight', [
        {
          x: 910,
          y: 910,
          config: {
            bright: 10,
            dim: 20,
            color: '#ff9933',
            alpha: 0.4,
            animation: { type: 'torch', speed: 3 },
          },
        },
      ]);
      expect(scene.deleteEmbeddedDocuments).not.toHaveBeenCalled();
      expect(result.lights).toMatchObject({ created: 1, deleted: 0 });
    });

    it('clears existing lights only when asked', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });

      await access().addSceneElements({
        scene_identifier: 'sc1',
        clear_existing: true,
        lights: [{ x: 1, y: 1, dim: 10 }],
      });

      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledWith('AmbientLight', ['l1']);
    });
  });

  describe('addSceneElements: drawings', () => {
    it('converts grid positions and sizes to a filled canvas rectangle and a text label', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });

      const result = await access().addSceneElements({
        scene_identifier: 'sc1',
        drawings: [
          {
            shape: 'rectangle',
            x: 1,
            y: 5,
            width: 5,
            height: 4,
            fill_color: '#6b4a2b',
            text: 'Shed',
          },
          { shape: 'text', x: 1, y: 9, width: 5, height: 1, text: 'Note', font_size: 32 },
        ],
      });

      const [type, docs] = scene.createEmbeddedDocuments.mock.calls[0];
      expect(type).toBe('Drawing');
      expect(docs[0]).toMatchObject({
        x: 560,
        y: 1260,
        shape: { type: 'r', width: 700, height: 560 },
        fillType: 1,
        fillColor: '#6b4a2b',
        fillAlpha: 0.5,
        strokeWidth: 4,
        text: 'Shed',
      });
      expect(docs[1]).toMatchObject({ fillType: 0, strokeWidth: 0, text: 'Note', fontSize: 32 });
      expect(result.drawings).toMatchObject({ created: 2, deleted: 0 });
    });

    it('makes polygon points relative to the top-left corner and closes the shape', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });

      await access().addSceneElements({
        scene_identifier: 'sc1',
        clear_existing: true,
        drawings: [
          {
            shape: 'polygon',
            points: [
              [1, 1],
              [3, 1],
              [2, 3],
            ],
            stroke_width: 0,
            fill_color: '#000000',
          },
        ],
      });

      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledWith('Drawing', ['d1']);
      const doc = scene.createEmbeddedDocuments.mock.calls[0][1][0];
      expect(doc).toMatchObject({ x: 560, y: 700, strokeWidth: 0 });
      expect(doc.shape).toEqual({
        type: 'p',
        points: [0, 0, 280, 0, 140, 280, 0, 0],
        width: 280,
        height: 280,
      });
    });
  });

  describe('addSceneElements: tiles', () => {
    it('anchors tiles at their centre on v14 and sizes them in grid spaces', async () => {
      const scene = makeScene(14);
      stubWorld({ scenes: [scene], version: 14 });

      const result = await access().addSceneElements({
        scene_identifier: 'sc1',
        tiles: [{ image: 'props/barricade.webp', x: 2, y: 3, width: 4, height: 2, locked: true }],
      });

      const [type, docs] = scene.createEmbeddedDocuments.mock.calls[0];
      expect(type).toBe('Tile');
      // top-left (420 + 280, 560 + 420) plus half of 560 x 280
      expect(docs[0]).toEqual({
        texture: { src: 'props/barricade.webp' },
        x: 980,
        y: 1120,
        width: 560,
        height: 280,
        locked: true,
      });
      expect(result.tiles).toMatchObject({ created: 1, deleted: 0 });
    });

    it('uses the top-left corner on v13', async () => {
      const scene = makeScene(13);
      stubWorld({ scenes: [scene], version: 13 });

      await access().addSceneElements({
        scene_identifier: 'sc1',
        tiles: [{ image: 'props/cart.webp', x: 2, y: 3, width: 1, height: 1 }],
      });

      expect(scene.createEmbeddedDocuments.mock.calls[0][1][0]).toMatchObject({ x: 700, y: 980 });
    });

    it("defaults to the image's size and keeps its proportions when one side is given", async () => {
      const scene = makeScene(13);
      stubWorld({ scenes: [scene], version: 13 });

      await access().addSceneElements({
        scene_identifier: 'sc1',
        units: 'pixels',
        tiles: [
          { image: 'props/a.webp', x: 0, y: 0 },
          { image: 'props/b.webp', x: 0, y: 0, width: 364 },
        ],
      });

      const docs = scene.createEmbeddedDocuments.mock.calls[0][1];
      // FakeImage is 3640 x 5460
      expect(docs[0]).toMatchObject({ width: 3640, height: 5460 });
      expect(docs[1]).toMatchObject({ width: 364, height: 546 });
    });

    it('fails before creating anything when a tile image is missing', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });

      await expect(
        access().addSceneElements({
          scene_identifier: 'sc1',
          clear_existing: true,
          walls: [
            {
              points: [
                [0, 0],
                [1, 0],
              ],
            },
          ],
          tiles: [{ image: 'props/missing.webp', x: 1, y: 1, width: 1, height: 1 }],
        })
      ).rejects.toThrow(/Could not load tile 1 image "props\/missing.webp".*Nothing was changed/);
      expect(scene.createEmbeddedDocuments).not.toHaveBeenCalled();
      expect(scene.deleteEmbeddedDocuments).not.toHaveBeenCalled();
    });

    it('replaces only the tiles when only tiles are passed', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });

      await access().addSceneElements({
        scene_identifier: 'sc1',
        clear_existing: true,
        tiles: [{ image: 'props/a.webp', x: 1, y: 1, width: 1, height: 1 }],
      });

      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledTimes(1);
      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledWith('Tile', ['t1']);
    });
  });

  describe('addSceneElements: replacing safely', () => {
    const wall = {
      points: [
        [0, 0],
        [1, 0],
      ],
    };

    it('creates every kind before deleting the old elements', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });
      const order: string[] = [];
      scene.createEmbeddedDocuments.mockImplementation(async (type: string, docs: any[]) => {
        order.push(`create ${type}`);
        return docs.map((d, i) => ({ ...d, id: `${type}-new-${i}` }));
      });
      scene.deleteEmbeddedDocuments.mockImplementation(async (type: string, ids: string[]) => {
        order.push(`delete ${type}`);
        return ids;
      });

      const result = await access().addSceneElements({
        scene_identifier: 'sc1',
        clear_existing: true,
        walls: [wall],
        lights: [{ x: 1, y: 1, dim: 10 }],
      });

      expect(order).toEqual([
        'create Wall',
        'create AmbientLight',
        'delete Wall',
        'delete AmbientLight',
      ]);
      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledWith('Wall', ['w1', 'w2']);
      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledWith('AmbientLight', ['l1']);
      // Drawings were not passed, so the existing drawing stays.
      expect(scene.deleteEmbeddedDocuments).not.toHaveBeenCalledWith('Drawing', expect.anything());
      expect(result).toMatchObject({
        walls: { created: 1, deleted: 2 },
        lights: { created: 1, deleted: 1 },
      });
      expect(result.drawings).toBeUndefined();
    });

    it('keeps the old elements and removes the new ones when Foundry rejects a document', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });
      scene.createEmbeddedDocuments.mockImplementation(async (type: string, docs: any[]) => {
        if (type === 'AmbientLight') throw new Error('Invalid color "orange"');
        return docs.map((d, i) => ({ ...d, id: `${type}-new-${i}` }));
      });

      await expect(
        access().addSceneElements({
          scene_identifier: 'sc1',
          clear_existing: true,
          walls: [wall],
          lights: [{ x: 1, y: 1, dim: 10 }],
        })
      ).rejects.toThrow(/Invalid color "orange".*Nothing was changed/);

      // Only this call's new walls were removed; the old walls and light were never touched.
      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledTimes(1);
      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledWith('Wall', ['Wall-new-0']);
    });

    it('treats documents Foundry silently drops as a failure', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });
      // Foundry logs a validation error and returns fewer documents instead of throwing,
      // e.g. for a polygon whose points are all the same.
      scene.createEmbeddedDocuments.mockImplementation(async (type: string, docs: any[]) =>
        type === 'Drawing' ? [] : docs.map((d, i) => ({ ...d, id: `${type}-new-${i}` }))
      );

      await expect(
        access().addSceneElements({
          scene_identifier: 'sc1',
          clear_existing: true,
          walls: [wall],
          drawings: [
            {
              shape: 'polygon',
              points: [
                [1, 1],
                [1, 1],
                [1, 1],
              ],
            },
          ],
        })
      ).rejects.toThrow(/rejected 1 of 1 drawings.*Nothing was changed/);

      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledTimes(1);
      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledWith('Wall', ['Wall-new-0']);
    });

    it('says so when the cleanup itself fails', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });
      scene.createEmbeddedDocuments.mockImplementation(async (type: string, docs: any[]) => {
        if (type === 'AmbientLight') throw new Error('rejected');
        return docs.map((d, i) => ({ ...d, id: `${type}-new-${i}` }));
      });
      scene.deleteEmbeddedDocuments.mockRejectedValue(new Error('offline'));

      await expect(
        access().addSceneElements({
          scene_identifier: 'sc1',
          walls: [wall],
          lights: [{ x: 1, y: 1, dim: 10 }],
        })
      ).rejects.toThrow(/Could not remove the Wall documents/);
    });

    it('needs at least one kind of element', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });
      await expect(access().addSceneElements({ scene_identifier: 'sc1' })).rejects.toThrow(
        /at least one of walls, lights, drawings or tiles/
      );
    });
  });

  describe('follow-ups', () => {
    const wall = {
      points: [
        [0, 0],
        [1, 0],
      ],
    };

    it('keeps the new elements when deleting the old ones fails part-way', async () => {
      const scene = makeScene();
      stubWorld({ scenes: [scene] });
      scene.createEmbeddedDocuments.mockImplementation(async (type: string, docs: any[]) =>
        docs.map((d, i) => ({ ...d, id: `${type}-new-${i}` }))
      );
      scene.deleteEmbeddedDocuments.mockImplementation(async (type: string, ids: string[]) => {
        if (type === 'AmbientLight') throw new Error('offline');
        return ids;
      });

      const result = await access().addSceneElements({
        scene_identifier: 'sc1',
        clear_existing: true,
        walls: [wall],
        lights: [{ x: 1, y: 1, dim: 10 }],
      });

      // The old walls are gone, so the new walls must stay; nothing new is deleted.
      expect(scene.deleteEmbeddedDocuments).toHaveBeenCalledTimes(2);
      expect(scene.deleteEmbeddedDocuments).not.toHaveBeenCalledWith('Wall', ['Wall-new-0']);
      expect(result).toMatchObject({
        success: false,
        walls: { created: 1, deleted: 2 },
        lights: { created: 1, deleted: 0, deleteError: 'offline' },
      });
      expect(result.warning).toMatch(/old lights could not be deleted/);
    });

    it('refuses a scene name that more than one scene has', async () => {
      const a = makeScene();
      const b = { ...makeScene(), id: 'sc2' };
      stubWorld({ scenes: [a, b] });

      await expect(
        access().updateScene({ scene_identifier: 'Swamp River', darkness: 1 })
      ).rejects.toThrow(/2 scenes are named "Swamp River"; use the scene ID instead \(sc1, sc2\)/);
      await access().updateScene({ scene_identifier: 'sc2', darkness: 1 });
      expect(b.update).toHaveBeenCalled();
      expect(a.update).not.toHaveBeenCalled();
    });

    it('refuses images from other websites but allows the world server and The Forge', async () => {
      const { sceneCreate } = stubWorld();
      vi.stubGlobal('window', {
        location: { href: 'https://vtt.example.com/game', origin: 'https://vtt.example.com' },
      });

      for (const src of [
        'https://tracker.example.net/pixel.png',
        '//tracker.example.net/pixel.png',
        'data:image/png;base64,AAAA',
        'javascript:alert(1)',
      ]) {
        await expect(access().createScene({ name: 'X', background_image: src })).rejects.toThrow(
          /not in this world's file storage/
        );
      }
      expect(sceneCreate).not.toHaveBeenCalled();

      await access().createScene({
        name: 'Same server',
        background_image: 'https://vtt.example.com/maps/a.jpg',
      });
      await access().createScene({
        name: 'Forge',
        background_image: 'https://assets.forge-vtt.com/abc/maps/a.jpg',
      });
      expect(sceneCreate).toHaveBeenCalledTimes(2);
    });

    it('allows the configured S3 bucket only', async () => {
      const { sceneCreate } = stubWorld();
      vi.stubGlobal('window', {
        location: { href: 'https://vtt.example.com/game', origin: 'https://vtt.example.com' },
      });
      (globalThis as any).game.data = { files: { s3: { buckets: ['my-maps'] } } };
      vi.stubGlobal('FilePicker', {
        matchS3URL: (url: string) => {
          const m = url.match(/^https:\/\/(?<bucket>[^.]+)\.s3\.amazonaws\.com\/(?<key>.*)/);
          return m;
        },
      });

      await access().createScene({
        name: 'S3',
        background_image: 'https://my-maps.s3.amazonaws.com/maps/a.jpg',
      });
      await expect(
        access().createScene({
          name: 'Other bucket',
          background_image: 'https://someone-else.s3.amazonaws.com/pixel.png',
        })
      ).rejects.toThrow(/not in this world's file storage/);
      expect(sceneCreate).toHaveBeenCalledTimes(1);
    });

    it('gives up on an image that never loads', async () => {
      vi.useFakeTimers();
      try {
        const { sceneCreate } = stubWorld();
        class HangingImage {
          onload: (() => void) | null = null;
          onerror: (() => void) | null = null;
          set src(_value: string) {}
        }
        vi.stubGlobal('Image', HangingImage);

        const pending = access().createScene({ name: 'X', background_image: 'maps/slow.jpg' });
        const assertion = expect(pending).rejects.toThrow(/Timed out loading background image/);
        await vi.advanceTimersByTimeAsync(8000);
        await assertion;
        expect(sceneCreate).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('refuses an audio-only file as a map', async () => {
      stubWorld();
      class AudioOnly {
        videoWidth = 0;
        videoHeight = 0;
        onloadedmetadata: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => this.onloadedmetadata?.());
        }
      }
      vi.stubGlobal('document', { createElement: () => new AudioOnly() });

      await expect(
        access().createScene({ name: 'X', background_image: 'music/theme.ogg' })
      ).rejects.toThrow(/has no video track/);
    });

    it('refuses grid coordinates on a hex grid but accepts pixels', async () => {
      const scene = makeScene();
      scene._source.grid.type = GRID_TYPES.HEXODDR;
      stubWorld({ scenes: [scene] });

      await expect(
        access().addSceneElements({ scene_identifier: 'sc1', walls: [wall] })
      ).rejects.toThrow(/hex grid.*units "pixels"/);
      expect(scene.createEmbeddedDocuments).not.toHaveBeenCalled();

      await access().addSceneElements({
        scene_identifier: 'sc1',
        units: 'pixels',
        walls: [
          {
            points: [
              [0, 0],
              [140, 0],
            ],
          },
        ],
      });
      expect(scene.createEmbeddedDocuments).toHaveBeenCalledTimes(1);
    });

    it('removes the new scene and folder when a later step fails', async () => {
      const { created } = stubWorld();
      const deletes: string[] = [];
      (globalThis as any).Scene.create = vi.fn(async (data: any) => {
        const scene = {
          ...makeScene(14),
          ...data,
          delete: vi.fn(async () => deletes.push('scene')),
        };
        scene.firstLevel = { update: vi.fn().mockRejectedValue(new Error('bad level')) };
        created.push(scene);
        return scene;
      });
      (globalThis as any).Folder.create = vi.fn(async (data: any) => ({
        id: 'newFolder',
        ...data,
        delete: vi.fn(async () => deletes.push('folder')),
      }));

      await expect(
        access().createScene({ name: 'X', folder: 'New', background_image: 'maps/a.jpg' })
      ).rejects.toThrow(/bad level.*What this call created was removed again/);
      expect(deletes).toEqual(['scene', 'folder']);
    });

    it('makes a thumbnail for a new v14 scene', async () => {
      const { created } = stubWorld();
      const sceneCreate = (globalThis as any).Scene.create;
      (globalThis as any).Scene.create = vi.fn(async (data: any) => {
        const scene = await sceneCreate(data);
        scene.createThumbnail = vi.fn().mockResolvedValue({ thumb: 'data:image/webp;base64,AA' });
        return scene;
      });

      await access().createScene({ name: 'X', background_image: 'maps/a.jpg' });

      expect(created[0].createThumbnail).toHaveBeenCalled();
      expect(created[0].update).toHaveBeenCalledWith({ thumb: 'data:image/webp;base64,AA' });
    });

    it('still creates the scene when the thumbnail fails', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { created } = stubWorld();
      const sceneCreate = (globalThis as any).Scene.create;
      (globalThis as any).Scene.create = vi.fn(async (data: any) => {
        const scene = await sceneCreate(data);
        scene.createThumbnail = vi.fn().mockRejectedValue(new Error('no canvas'));
        return scene;
      });

      const result = await access().createScene({ name: 'X', background_image: 'maps/a.jpg' });
      expect(result.success).toBe(true);
      expect(created[0].createThumbnail).toHaveBeenCalled();
    });

    it('repositions elements when a scene with a map changes size or padding', async () => {
      const scene = makeScene(13);
      stubWorld({ scenes: [scene], version: 13 });

      const result = await access().updateScene({ scene_identifier: 'sc1', padding: 0.25 });
      expect(scene.update).toHaveBeenCalledWith({ padding: 0.25 }, { autoReposition: true });
      expect(result.elementsRepositioned).toBe(true);

      await access().updateScene({ scene_identifier: 'sc1', darkness: 0.5 });
      expect(scene.update).toHaveBeenLastCalledWith({ environment: { darknessLevel: 0.5 } });
    });
  });
});

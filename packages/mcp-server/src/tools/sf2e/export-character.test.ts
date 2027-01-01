/**
 * sf2e-export-character tool tests: arguments, the query to the module, the check of the
 * exported plan against the build plan schema, and writing the plan to a file.
 */

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sf2eBuildPlanSchema } from './build-character.js';
import {
  SF2E_EXPORT_TIMEOUT_MS,
  Sf2eExportCharacterTools,
  isSf2ePlanFile,
} from './export-character.js';

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../foundry-module/src/fixtures'
);

async function fixture(name: string): Promise<any> {
  return JSON.parse(await readFile(path.join(FIXTURES, `sf2e-plan-${name}.json`), 'utf8'));
}

function makeTools(answer: (data: any) => unknown) {
  const query = vi.fn(async (_method: string, data: any) => answer(data));
  const logger: any = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), child: () => logger };
  const tools = new Sf2eExportCharacterTools({ foundryClient: { query } as any, logger });
  return { tools, query };
}

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sf2e-export-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('sf2e-export-character', () => {
  it('is described as read-only and as a plan for sf2e-build-character', () => {
    const [tool] = makeTools(() => ({})).tools.getToolDefinitions();
    expect(tool.name).toBe('sf2e-export-character');
    expect(tool.description).toMatch(/Read-only/);
    expect(tool.description).toMatch(/Changes nothing/);
    expect(tool.description).toMatch(/build plan for sf2e-build-character/);
    expect(tool.description).not.toMatch(/same character/);
    expect(tool.description).toMatch(/whatever the plan cannot carry is listed in warnings/);
    expect(tool.inputSchema.required).toEqual(['actor']);
  });

  it('asks the module for the actor and returns its plan, warnings and check', async () => {
    const plan = await fixture('operative');
    const { tools, query } = makeTools(() => ({
      actor: { id: 'a1', name: plan.name },
      plan,
      warnings: ['Effect Inspired is not in the plan'],
      check: { ok: true, problems: [], notes: [] },
    }));
    const result = await tools.handleExportCharacter({ actor: 'Test Operative' });
    expect(query).toHaveBeenCalledWith(
      'foundry-mcp-bridge.sf2e-export-character',
      { actorIdentifier: 'Test Operative' },
      { timeoutMs: SF2E_EXPORT_TIMEOUT_MS }
    );
    expect(result.actor).toEqual({ id: 'a1', name: 'Test Operative' });
    expect(result.plan).toEqual(sf2eBuildPlanSchema.parse(plan));
    expect(result.warnings).toEqual(['Effect Inspired is not in the plan']);
    expect(result.check).toEqual({ ok: true, problems: [], notes: [] });
    expect(result.file).toBeUndefined();
  });

  it('refuses bad arguments before asking the module', async () => {
    const { tools, query } = makeTools(() => ({}));
    await expect(tools.handleExportCharacter({})).rejects.toThrow('Invalid arguments: actor');
    await expect(tools.handleExportCharacter({ actor: 'X', jsonPayload: {} })).rejects.toThrow(
      'Invalid arguments'
    );
    await expect(
      tools.handleExportCharacter({ actor: 'X', filePath: path.join(dir, 'plan.txt') })
    ).rejects.toThrow('The plan file must be a .json file');
    expect(query).not.toHaveBeenCalled();
  });

  it('a plan the schema refuses is still returned and written, with the issues in check', async () => {
    const soldier = await fixture('soldier');
    const plan = {
      ...soldier,
      level: 0,
      customItems: Array.from({ length: 101 }, (_, i) => ({ name: `Trinket ${i}` })),
    };
    const { tools } = makeTools(() => ({
      actor: { id: 'a1', name: 'S' },
      plan,
      warnings: ['Effect Inspired is not in the plan'],
      check: { ok: true, problems: [], notes: ['a note'] },
    }));
    const file = path.join(dir, 'invalid.json');
    const result = await tools.handleExportCharacter({ actor: 'S', filePath: file });
    expect(result.plan).toEqual(plan);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(plan);
    expect(result.check.ok).toBe(false);
    expect(result.check.notes).toEqual(['a note']);
    expect(result.check.problems).toEqual([
      expect.stringMatching(/^plan schema: level: Number must be greater than or equal to 1/),
      expect.stringMatching(/^plan schema: customItems: Array must contain at most 100/),
    ]);
    expect(result.warnings[0]).toBe('Effect Inspired is not in the plan');
    expect(result.warnings[1]).toMatch(
      /^sf2e-build-character would refuse this plan as it is, because it does not fit the plan format.*level: .*customItems: /
    );

    // The builder's own problems are kept after the schema's.
    const { tools: both } = makeTools(() => ({
      actor: { id: 'a1', name: 'S' },
      plan: { ...soldier, level: 0 },
      warnings: [],
      check: { ok: false, problems: ['feat "x" needs a slot'], notes: [] },
    }));
    const second = await both.handleExportCharacter({ actor: 'S' });
    expect(second.check.problems).toEqual([
      expect.stringMatching(/^plan schema: level: /),
      'feat "x" needs a slot',
    ]);

    const { tools: noPlan } = makeTools(() => ({ actor: { id: 'a1', name: 'S' } }));
    await expect(noPlan.handleExportCharacter({ actor: 'S' })).rejects.toThrow(
      'The module returned no plan'
    );
  });

  it('a question flag from a non-English item name is valid in a plan', async () => {
    const plan = { ...(await fixture('soldier')), choices: { 'some-feat': { wybórŚcieżki: 'x' } } };
    expect(sf2eBuildPlanSchema.safeParse(plan).success).toBe(true);
    expect(
      sf2eBuildPlanSchema.safeParse({ ...plan, choices: { 'some-feat': { 'a b': 'x' } } }).success
    ).toBe(false);
  });

  it('a refusal from the module is an error', async () => {
    const { tools } = makeTools(() => ({ success: false, error: 'Access denied' }));
    await expect(tools.handleExportCharacter({ actor: 'S' })).rejects.toThrow(
      'Character export refused: Access denied'
    );
  });

  it('writes the plan to a new .json file that sf2e-build-character reads back', async () => {
    const plan = await fixture('mystic');
    const { tools } = makeTools(() => ({
      actor: { id: 'a1', name: plan.name },
      plan,
      warnings: [],
    }));
    const file = path.join(dir, 'mystic.JSON');
    const result = await tools.handleExportCharacter({ actor: 'Test Mystic', filePath: file });
    expect(result.file).toBe(path.resolve(file));
    const written = JSON.parse(await readFile(file, 'utf8'));
    expect(written).toEqual(result.plan);
    expect(sf2eBuildPlanSchema.parse(written)).toEqual(sf2eBuildPlanSchema.parse(plan));
  });

  it('replaces an existing file only with overwrite, and only if it holds a plan', async () => {
    const plan = await fixture('envoy');
    const { tools, query } = makeTools(() => ({
      actor: { id: 'a1', name: plan.name },
      plan,
      warnings: [],
    }));
    const file = path.join(dir, 'existing.json');
    await writeFile(file, JSON.stringify({ ...plan, name: 'Old Envoy' }), 'utf8');
    await expect(tools.handleExportCharacter({ actor: 'E', filePath: file })).rejects.toThrow(
      `${path.resolve(file)} already exists; pass overwrite: true to replace it`
    );
    expect(JSON.parse(await readFile(file, 'utf8')).name).toBe('Old Envoy');
    expect(query).not.toHaveBeenCalled();

    await tools.handleExportCharacter({ actor: 'E', filePath: file, overwrite: true });
    expect(JSON.parse(await readFile(file, 'utf8')).name).toBe('Test Envoy');
  });

  it('never replaces a file that is not an sf2e plan, even with overwrite', async () => {
    const { tools, query } = makeTools(() => ({}));
    for (const [name, content] of [
      ['text.json', 'keep me'],
      ['config.json', JSON.stringify({ name: 'server', level: 3, port: 8080 })],
      ['list.json', '[]'],
      ['empty.json', ''],
    ]) {
      const file = path.join(dir, name);
      await writeFile(file, content, 'utf8');
      await expect(
        tools.handleExportCharacter({ actor: 'E', filePath: file, overwrite: true })
      ).rejects.toThrow(
        `${file} does not hold an sf2e build plan, so it is not replaced even with overwrite`
      );
      expect(await readFile(file, 'utf8')).toBe(content);
    }
    expect(query).not.toHaveBeenCalled();
  });

  it('never replaces a link or a folder', async () => {
    const { tools } = makeTools(() => ({}));
    const target = path.join(dir, 'target.json');
    await writeFile(target, JSON.stringify(await fixture('envoy')), 'utf8');
    const link = path.join(dir, 'link.json');
    await symlink(target, link);
    await expect(
      tools.handleExportCharacter({ actor: 'E', filePath: link, overwrite: true })
    ).rejects.toThrow('is not a plain file (a link or a folder)');
    const folder = path.join(dir, 'folder.json');
    await mkdir(folder);
    await expect(
      tools.handleExportCharacter({ actor: 'E', filePath: folder, overwrite: true })
    ).rejects.toThrow('is not a plain file (a link or a folder)');
  });

  it('takes only an absolute path, with ~ as the home folder', async () => {
    const plan = await fixture('envoy');
    const { tools, query } = makeTools(() => ({
      actor: { id: 'a1', name: plan.name },
      plan,
      warnings: [],
    }));
    for (const relative of ['plan.json', './plan.json', '../plan.json', '~other/plan.json']) {
      await expect(tools.handleExportCharacter({ actor: 'E', filePath: relative })).rejects.toThrow(
        `filePath must be an absolute path (or start with ~ for the home folder): ${relative}`
      );
    }
    expect(query).not.toHaveBeenCalled();

    const home = process.env.HOME;
    process.env.HOME = dir;
    try {
      const result = await tools.handleExportCharacter({ actor: 'E', filePath: '~/home.json' });
      expect(result.file).toBe(path.join(dir, 'home.json'));
      expect(JSON.parse(await readFile(path.join(dir, 'home.json'), 'utf8')).name).toBe(
        'Test Envoy'
      );
    } finally {
      process.env.HOME = home;
    }
  });

  it('knows a plan file from other JSON', async () => {
    expect(isSf2ePlanFile(JSON.stringify(await fixture('soldier')))).toBe(true);
    // A plan the builder would refuse is still a plan (exports write those too).
    expect(isSf2ePlanFile(JSON.stringify({ name: 'X', level: 0, customItems: [] }))).toBe(true);
    expect(isSf2ePlanFile(JSON.stringify({ name: 'X' }))).toBe(false);
    expect(isSf2ePlanFile(JSON.stringify({ name: 'X', level: 1, extra: true }))).toBe(false);
    expect(isSf2ePlanFile('null')).toBe(false);
    expect(isSf2ePlanFile('{')).toBe(false);
  });

  it('creates missing folders, and still does not replace a file there', async () => {
    const plan = await fixture('envoy');
    const { tools } = makeTools(() => ({
      actor: { id: 'a1', name: plan.name },
      plan,
      warnings: [],
    }));
    const file = path.join(dir, 'new', 'nested', 'envoy.json');
    const result = await tools.handleExportCharacter({ actor: 'E', filePath: file });
    expect(result.file).toBe(path.resolve(file));
    expect(JSON.parse(await readFile(file, 'utf8')).name).toBe('Test Envoy');
    await expect(tools.handleExportCharacter({ actor: 'E', filePath: file })).rejects.toThrow(
      'already exists; pass overwrite: true'
    );
  });

  it('reports a file that cannot be written', async () => {
    const plan = await fixture('envoy');
    const { tools } = makeTools(() => ({
      actor: { id: 'a1', name: plan.name },
      plan,
      warnings: [],
    }));
    // A folder cannot be created under a file.
    const blocker = path.join(dir, 'blocker.json');
    await writeFile(blocker, '{}', 'utf8');
    await expect(
      tools.handleExportCharacter({ actor: 'E', filePath: path.join(blocker, 'plan.json') })
    ).rejects.toThrow(/^Could not write .*plan\.json/);
  });
});

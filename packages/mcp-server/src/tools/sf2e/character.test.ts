/**
 * sf2e-character: one tool for Starfinder 2e build plans, with action "build" (make or
 * rebuild a character from a plan) and "export" (turn a character into a plan, read-only).
 * The two actions' own behaviour is tested in build-character.test.ts and
 * export-character.test.ts; this covers the tool definition and the dispatch.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SF2E_BUILD_TIMEOUT_MS, sf2eBuildPlanSchema } from './build-character.js';
import { Sf2eCharacterTools } from './character.js';
import { SF2E_EXPORT_TIMEOUT_MS } from './export-character.js';

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../foundry-module/src/fixtures'
);

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sf2e-character-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function makeTools(answer: (method: string, data: any) => unknown = () => ({})) {
  const query = vi.fn(async (method: string, data: any) => answer(method, data));
  const logger: any = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), child: () => logger };
  const tools = new Sf2eCharacterTools({
    foundryClient: { query } as any,
    logger,
    planFolder: dir,
  });
  return { tools, query };
}

describe('sf2e-character', () => {
  it('is one tool with a build and an export action', () => {
    const defs = makeTools().tools.getToolDefinitions();
    expect(defs.map(d => d.name)).toEqual(['sf2e-character']);
    const [tool] = defs;
    expect(tool.inputSchema.required).toEqual(['action']);
    expect((tool.inputSchema.properties as any).action.enum).toEqual(['build', 'export']);
    expect(tool.description).toMatch(/"export" \(read-only\)/);
    expect(tool.description).toMatch(/Use dry_run first/);
    // Sent with every tools/list, in every world.
    expect(tool.description.length).toBeLessThan(4500);
  });

  it('its example plan is a valid plan', () => {
    const [tool] = makeTools().tools.getToolDefinitions();
    const example = /skills shortened\): (\{.*\})\. Example plans for every class/.exec(
      tool.description
    );
    expect(example).not.toBeNull();
    const parsed = sf2eBuildPlanSchema.safeParse(JSON.parse(example![1]));
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
  });

  it('sends build to the build query', async () => {
    const plan = JSON.parse(await readFile(path.join(FIXTURES, 'sf2e-plan-mechanic.json'), 'utf8'));
    const { tools, query } = makeTools(() => ({ success: true, dryRun: true }));
    await tools.handleCharacter({ action: 'build', jsonPayload: plan, dry_run: true });
    expect(query).toHaveBeenCalledWith(
      'foundry-mcp-bridge.sf2e-build-character',
      expect.objectContaining({ dryRun: true }),
      { timeoutMs: SF2E_BUILD_TIMEOUT_MS }
    );
  });

  it('sends export to the export query', async () => {
    const plan = JSON.parse(await readFile(path.join(FIXTURES, 'sf2e-plan-envoy.json'), 'utf8'));
    const { tools, query } = makeTools(() => ({
      actor: { id: 'a1', name: plan.name },
      plan,
      warnings: [],
    }));
    const result = await tools.handleCharacter({
      action: 'export',
      actor: 'Test Envoy',
      fileName: 'envoy.json',
    });
    expect(query).toHaveBeenCalledWith(
      'foundry-mcp-bridge.sf2e-export-character',
      { actorIdentifier: 'Test Envoy' },
      { timeoutMs: SF2E_EXPORT_TIMEOUT_MS }
    );
    expect(result.file).toBe(path.join(dir, 'envoy.json'));
  });

  it("refuses an unknown action and the other action's arguments", async () => {
    const { tools, query } = makeTools();
    await expect(tools.handleCharacter({ actor: 'X' })).rejects.toThrow(
      'action must be "build" or "export"'
    );
    await expect(
      tools.handleCharacter({ action: 'export', actor: 'X', replace: true })
    ).rejects.toThrow('Invalid arguments');
    await expect(
      tools.handleCharacter({ action: 'build', jsonPayload: {}, fileName: 'x.json' })
    ).rejects.toThrow('Invalid arguments');
    expect(query).not.toHaveBeenCalled();
  });
});

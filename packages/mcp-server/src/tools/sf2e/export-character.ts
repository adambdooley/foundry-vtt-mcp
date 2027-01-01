import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { FoundryClient } from '../../foundry-client.js';
import { Logger } from '../../logger.js';
import { MAX_PAYLOAD_FILE_SIZE } from '../../utils/json-payload.js';
import { sf2eBuildPlanSchema } from './build-character.js';

const exportSchema = z
  .object({
    actor: z.string().min(1),
    fileName: z.string().min(1).optional(),
    overwrite: z.boolean().default(false),
  })
  .strict();

/**
 * The only folder exports are written to. A fixed folder keeps a prompt-injected export from
 * dropping a file anywhere else on the GM's machine.
 */
export const SF2E_PLAN_FOLDER = path.join(homedir(), 'Documents', 'Foundry MCP', 'sf2e-plans');

/** A plain file name ending in .json: no folders, no leading dot, no control characters. */
const PLAN_FILE_NAME = /^[^\\/:*?"<>|.][^\\/:*?"<>|]*\.json$/i;
const hasControlCharacter = (name: string) => [...name].some(c => c.charCodeAt(0) < 32);

/** An export reads the character and the compendium entries its items come from. */
export const SF2E_EXPORT_TIMEOUT_MS = 60_000;

/** A zod error's issues as "path: message", the first `limit` of them. */
function describeIssues(error: z.ZodError, what: string, limit = 10): string[] {
  return error.issues
    .slice(0, limit)
    .map(issue => `${issue.path.join('.') || `(${what})`}: ${issue.message}`);
}

const PLAN_KEYS = new Set(Object.keys(sf2eBuildPlanSchema.shape));

/**
 * Whether a file's content is an sf2e build plan, the only kind of file an export may
 * replace: a JSON object with a name and a level and no field a plan does not have. A
 * plan the builder would refuse still counts (an export writes such plans too), anything
 * else (another tool's JSON, a config file) does not.
 */
export function isSf2ePlanFile(content: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return false;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.name === 'string' &&
    typeof record.level === 'number' &&
    Object.keys(record).every(key => PLAN_KEYS.has(key))
  );
}

/**
 * Where the plan goes, checked before anything is read from Foundry: a plain .json file
 * name inside the plan folder. An existing file is replaced only with overwrite and only if
 * it already holds an sf2e plan, and never through a link.
 */
async function planFile(folder: string, fileName: string, overwrite: boolean): Promise<string> {
  if (!PLAN_FILE_NAME.test(fileName) || fileName.includes('..') || hasControlCharacter(fileName)) {
    throw new Error(
      `fileName must be a plain file name ending in .json, e.g. "kix.json" (no folders): ${fileName}`
    );
  }
  const file = path.join(folder, fileName);
  let stats;
  try {
    stats = await lstat(file);
  } catch (error: any) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return file;
    throw new Error(`Could not check ${file}: ${error?.message ?? error}`);
  }
  if (!overwrite) {
    throw new Error(`${file} already exists; pass overwrite: true to replace it`);
  }
  if (!stats.isFile()) {
    throw new Error(`${file} is not a plain file (a link or a folder); it is not replaced`);
  }
  let content = '';
  if (stats.size <= MAX_PAYLOAD_FILE_SIZE) {
    try {
      content = await readFile(file, 'utf8');
    } catch (error: any) {
      throw new Error(`Could not read ${file}: ${error?.message ?? error}`);
    }
  }
  if (!isSf2ePlanFile(content)) {
    throw new Error(
      `${file} does not hold an sf2e build plan, so it is not replaced even with overwrite: ` +
        'true. overwrite only replaces an earlier export or plan; choose another file name.'
    );
  }
  return file;
}

export interface Sf2eExportCharacterToolsOptions {
  foundryClient: FoundryClient;
  logger: Logger;
  /** Folder exports are written to (tests only; defaults to SF2E_PLAN_FOLDER). */
  planFolder?: string;
}

/**
 * Starfinder 2e: turn an existing character into the build plan sf2e-character build
 * takes, to back up, move or share a character as JSON. Read-only.
 */
export class Sf2eExportCharacterTools {
  private foundryClient: FoundryClient;
  private logger: Logger;
  private planFolder: string;

  constructor({ foundryClient, logger, planFolder }: Sf2eExportCharacterToolsOptions) {
    this.foundryClient = foundryClient;
    this.logger = logger.child({ component: 'Sf2eExportCharacterTools' });
    this.planFolder = planFolder ?? SF2E_PLAN_FOLDER;
  }

  async handleExportCharacter(args: any): Promise<any> {
    const input = exportSchema.safeParse(args ?? {});
    if (!input.success) {
      throw new Error(`Invalid arguments: ${describeIssues(input.error, 'arguments').join('; ')}`);
    }
    const { actor, fileName, overwrite } = input.data;
    const file = fileName ? await planFile(this.planFolder, fileName, overwrite) : undefined;

    this.logger.info('Exporting sf2e character', { actor, fileName });
    const result = await this.foundryClient.query(
      'foundry-mcp-bridge.sf2e-export-character',
      { actorIdentifier: actor },
      { timeoutMs: SF2E_EXPORT_TIMEOUT_MS }
    );
    // The module answers a non-GM request with an error object instead of throwing.
    if (result?.success === false) {
      throw new Error(`Character export refused: ${result.error ?? 'unknown error'}`);
    }

    if (!result?.plan || typeof result.plan !== 'object') {
      throw new Error('The module returned no plan. This is a bug in the exporter.');
    }
    // A plan the build plan schema refuses (a character the format cannot quite
    // describe) is still returned and written, never lost: the schema's issues join the
    // builder's own problems in check, and the plan can be fixed by hand.
    const warnings: string[] = Array.isArray(result.warnings) ? [...result.warnings] : [];
    let check = result.check;
    let plan: unknown;
    const parsed = sf2eBuildPlanSchema.safeParse(result.plan);
    if (parsed.success) {
      plan = parsed.data;
    } else {
      plan = result.plan;
      const issues = describeIssues(parsed.error, 'plan', Infinity);
      check = {
        ok: false,
        problems: [...issues.map(issue => `plan schema: ${issue}`), ...(check?.problems ?? [])],
        notes: check?.notes ?? [],
      };
      warnings.push(
        `sf2e-character build would refuse this plan as it is, because it does not fit the ` +
          `plan format (also in check.problems): ${issues.join('; ')}. The plan is returned ` +
          'anyway; edit those fields before building it.'
      );
    }

    if (file) {
      try {
        await mkdir(path.dirname(file), { recursive: true });
      } catch (error: any) {
        throw new Error(`Could not write ${file}: ${error?.message ?? error}`);
      }
      // Checked again right before writing: the file may have been swapped for a link
      // while the character was read from Foundry.
      const now = await lstat(file).catch(() => null);
      if (now && !now.isFile()) {
        throw new Error(`${file} is not a plain file (a link or a folder); it is not replaced`);
      }
      try {
        await writeFile(file, `${JSON.stringify(plan, null, 2)}\n`, {
          encoding: 'utf8',
          flag: overwrite ? 'w' : 'wx',
        });
      } catch (error: any) {
        if (error?.code === 'EEXIST') {
          throw new Error(`${file} already exists; pass overwrite: true to replace it`);
        }
        throw new Error(`Could not write ${file}: ${error?.message ?? error}`);
      }
    }

    return {
      actor: result.actor,
      ...(file ? { file } : {}),
      plan,
      warnings,
      ...(check ? { check } : {}),
    };
  }
}

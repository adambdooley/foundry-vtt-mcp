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
    filePath: z.string().min(1).optional(),
    overwrite: z.boolean().default(false),
  })
  .strict();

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
 * Where the plan goes, checked before anything is read from Foundry. The path must be
 * absolute (a leading ~ is the home folder): a relative path would land wherever the MCP
 * server happens to run. Only a .json file, and an existing file only with overwrite and
 * only if it already holds an sf2e plan, so an export cannot destroy any other file.
 * Missing folders are created, as for any absolute path the server user may write to.
 */
async function planFile(filePath: string, overwrite: boolean): Promise<string> {
  const expanded = /^~(?=$|[\\/])/.test(filePath)
    ? path.join(homedir(), filePath.slice(1))
    : filePath;
  if (!path.isAbsolute(expanded)) {
    throw new Error(
      `filePath must be an absolute path (or start with ~ for the home folder): ${filePath}`
    );
  }
  const file = path.resolve(expanded);
  if (path.extname(file).toLowerCase() !== '.json') {
    throw new Error('The plan file must be a .json file');
  }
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
}

/**
 * Starfinder 2e: turn an existing character into the build plan sf2e-build-character
 * takes, to back up, move or share a character as JSON. Read-only.
 */
export class Sf2eExportCharacterTools {
  private foundryClient: FoundryClient;
  private logger: Logger;

  constructor({ foundryClient, logger }: Sf2eExportCharacterToolsOptions) {
    this.foundryClient = foundryClient;
    this.logger = logger.child({ component: 'Sf2eExportCharacterTools' });
  }

  getToolDefinitions() {
    return [
      {
        name: 'sf2e-export-character',
        description:
          '[Starfinder 2e only] Read-only: export an existing player character as a JSON build ' +
          'plan for sf2e-build-character, to back up, move or share it. Changes nothing in ' +
          'Foundry. Building the plan rebuilds the character the plan states, not a copy of ' +
          'the actor: whatever the plan cannot carry is listed in warnings instead. The plan ' +
          'names everything by compendium slug: ancestry, heritage, background, class, key ' +
          'attribute, the answers to the questions items asked (choices), boosts and chosen ' +
          'flaws, skill and lore ranks, feats in their slots (an empty slot as openSlots), ' +
          'spellcasting entries (proficiency, slots, prepared spells) and spells (rank, ' +
          'signature), equipment with ' +
          'quantity, equipped, held, grade and installed upgrades, plain homebrew equipment ' +
          'as customItems, credits, XP, hero points, current HP (null when full) and focus ' +
          'points. What the system grants by its own rules (class features, granted feats ' +
          'and spells) is left out, because the build grants it again. Returns { plan, ' +
          'warnings, check }: warnings list what a rebuild would lose or reset (the portrait ' +
          'and biography, effects, items edited after they were created, ammunition loaded ' +
          'in a weapon, current special resource pools, manual modifiers, other homebrew, ...) ' +
          "and values clamped to fit the plan; check is the builder's own plan check (its dry " +
          'run), with ok false and the reasons when the builder would refuse the plan, which ' +
          'is returned anyway. With filePath the plan is also written to a .json file.',
        inputSchema: {
          type: 'object',
          properties: {
            actor: {
              type: 'string',
              description:
                'The character to export: its exact name (no other actor may have it) or ID.',
            },
            filePath: {
              type: 'string',
              description:
                'Also write the plan to this .json file: an absolute path on the MCP server ' +
                'machine (~ is the home folder); missing folders are created. An existing ' +
                'file is not replaced unless overwrite is true.',
            },
            overwrite: {
              type: 'boolean',
              description:
                'Replace filePath if it exists, but only if that file already holds an sf2e ' +
                'build plan (an earlier export); any other file is never replaced. Default false.',
              default: false,
            },
          },
          required: ['actor'],
        },
      },
    ];
  }

  async handleExportCharacter(args: any): Promise<any> {
    const input = exportSchema.safeParse(args ?? {});
    if (!input.success) {
      throw new Error(`Invalid arguments: ${describeIssues(input.error, 'arguments').join('; ')}`);
    }
    const { actor, filePath, overwrite } = input.data;
    const file = filePath ? await planFile(filePath, overwrite) : undefined;

    this.logger.info('Exporting sf2e character', { actor, filePath });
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
    // A plan sf2e-build-character's schema refuses (a character the format cannot quite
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
        `sf2e-build-character would refuse this plan as it is, because it does not fit the ` +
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

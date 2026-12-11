import path from 'node:path';
import { z } from 'zod';
import { FoundryClient } from '../../foundry-client.js';
import { Logger } from '../../logger.js';
import { extractPayload } from '../../utils/json-payload.js';

/** Compendium slug, e.g. "pahtra", "mystic", "laser-pistol". */
const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be a compendium slug: lower case, digits and dashes');
/**
 * The flag a question stores its answer under, e.g. "specialization", "bonusFeat": the
 * characters the system's own flags are made of (any script's letters and digits, as its
 * sluggify keeps them), so a flag from a non-English item name is valid too.
 */
const flag = z
  .string()
  .regex(
    /^[-\p{Alphabetic}\p{Mark}\p{Decimal_Number}\p{Join_Control}]+$/u,
    'must be the flag of a question (letters, digits)'
  );
/** An answer: an item slug, a value from the question's list, or an object from that list. */
const answer = z.union([z.string().min(1), z.record(z.unknown())]);
const attribute = z.enum(['str', 'dex', 'con', 'int', 'wis', 'cha']);
/** Proficiency rank: 0 untrained, 1 trained, 2 expert, 3 master, 4 legendary. */
const rank = z.number().int().min(0).max(4);
/** A spell rank as a key: 0 (a prepared caster's cantrip slots) to 10. */
const spellRank = z.string().regex(/^([0-9]|10)$/, 'must be a spell rank 0-10');

const featGroup = z.enum(['ancestry', 'class', 'skill', 'general', 'archetype']);

/**
 * A Starfinder 2e build plan: the choices a player makes on the character sheet, as
 * compendium slugs. Any source can produce it (a character builder export, a script,
 * or written by hand); the Foundry module turns it into an actor with the system's own
 * items and rules, so all numbers are computed by Foundry.
 */
export const sf2eBuildPlanSchema = z
  .object({
    name: z.string().min(1),
    level: z.number().int().min(1).max(20),
    xp: z.number().int().min(0).nullable().optional(),
    heroPoints: z.number().int().min(0).max(3).nullable().optional(),
    hpCurrent: z.number().int().min(0).nullable().optional(),
    focusCurrent: z.number().int().min(0).max(3).nullable().optional(),
    credits: z.number().int().min(0).nullable().optional(),
    upb: z.number().int().min(0).nullable().optional(),
    ancestry: slug.nullable(),
    heritage: slug.nullable(),
    background: slug.nullable(),
    class: slug.nullable(),
    keyAttribute: attribute.nullable().optional(),
    choices: z.record(slug, z.record(flag, answer)).optional(),
    boosts: z
      .object({
        ancestry: z.array(attribute).default([]),
        background: z.array(attribute).default([]),
        levels: z
          .record(
            z.enum(['1', '5', '10', '15', '20'], {
              errorMap: () => ({ message: 'characters get boosts at levels 1, 5, 10, 15 and 20' }),
            }),
            z.array(attribute).max(4)
          )
          .default({}),
        alternateAncestry: z.boolean().optional(),
        flaws: z.array(attribute).optional(),
      })
      .strict()
      .default({}),
    skillSteps: z
      .record(z.string().regex(/^[a-z][a-z-]*$/, 'must be a skill key'), rank)
      .default({}),
    loreSteps: z.record(z.string().min(1), rank).default({}),
    feats: z
      .array(
        z
          .object({
            slug,
            group: featGroup.nullable().default(null),
            level: z.number().int().min(1).max(20).nullable().default(null),
          })
          .strict()
      )
      .default([]),
    /** Feat slots the player has not chosen a feat for yet; the build leaves them empty. */
    openSlots: z
      .array(z.object({ group: featGroup, level: z.number().int().min(1).max(20) }).strict())
      .optional(),
    spellcasting: z
      .record(
        slug,
        z
          .object({
            name: z.string().min(1),
            tradition: z.enum(['arcane', 'divine', 'occult', 'primal']),
            type: z.enum(['prepared', 'spontaneous', 'innate', 'focus']),
            attribute,
            slots: z.record(spellRank, z.number().int().min(0)).optional(),
            proficiency: z.number().int().min(1).max(4).optional(),
            prepared: z.record(spellRank, z.array(slug)).optional(),
          })
          .strict()
      )
      .default({}),
    spells: z
      .array(
        z
          .object({
            slug,
            rank: z.number().int().min(0).max(10),
            entry: slug,
            signature: z.boolean().optional(),
          })
          .strict()
      )
      .default([]),
    items: z
      .array(
        z
          .object({
            slug,
            quantity: z.number().int().min(1).default(1),
            equipped: z.boolean().default(false),
            held: z.enum(['primary', 'both']).nullable().default(null),
            grade: z
              .enum([
                'commercial',
                'tactical',
                'advanced',
                'superior',
                'elite',
                'ultimate',
                'paragon',
              ])
              .nullable()
              .default(null),
            upgrades: z.array(slug).optional(),
          })
          .strict()
      )
      .default([]),
    customItems: z
      .array(
        z
          .object({
            name: z.string().min(1),
            type: z.enum(['equipment', 'consumable', 'treasure']).default('equipment'),
            description: z.string().optional(),
            quantity: z.number().int().min(1).default(1),
          })
          .strict()
      )
      .max(100)
      .optional(),
  })
  .strict();

const buildSchema = z
  .object({
    jsonPayload: z.union([z.string(), z.record(z.unknown())]).optional(),
    filePath: z.string().min(1).optional(),
    actor: z.string().min(1).optional(),
    replace: z.boolean().default(false),
    dry_run: z.boolean().default(false),
    folder: z.string().min(1).optional(),
  })
  .strict()
  .refine(a => (a.jsonPayload === undefined) !== (a.filePath === undefined), {
    message: 'Pass the plan as either jsonPayload or filePath',
  });

const PLAN_HELP =
  'Plan (JSON; slugs are exact compendium slugs; unknown fields are refused): { name, level, ' +
  'ancestry, heritage, background, class, keyAttribute (only if the class offers a choice), ' +
  'choices: { <slug of the item that asks>: { <flag>: <item slug | list value> } } (dry_run ' +
  'lists every open question with its slug, flag and options), boosts: { ancestry: [], ' +
  'background: [], levels: { "1": [4 different], "5": [...], ... }, alternateAncestry?, flaws? } ' +
  '(str/dex/con/int/wis/cha), skillSteps: { <skill>: 1-4 }, loreSteps: { "<Name> Lore": 1-4 }, ' +
  'feats: [{ slug, group: ancestry|class|skill|general|archetype|null (null = bonus feat), ' +
  'level }], openSlots?: [{ group, level }] (feat slots left empty for the player to choose; ' +
  'every other slot up to the level needs a feat), spellcasting: { <key>: { name, tradition, ' +
  'type: prepared|spontaneous|innate|focus, attribute, slots: { <rank>: count }, ' +
  'proficiency: 1-4, prepared?: { <rank>: [slugs] } } }, ' +
  'spells: [{ slug, rank, entry: <spellcasting key>, signature? }], items: [{ slug, quantity, ' +
  'equipped, held: primary|both|null, grade, upgrades: [slugs] }], customItems: [{ name, type, ' +
  'description, quantity }] (homebrew), credits, upb, xp, heroPoints, hpCurrent, ' +
  'focusCurrent }. Class features and granted items come from the system. Example ' +
  '(sf2e-plan-mechanic.json, skills shortened): { "name": "Kix Tannerwhisk", "level": 1, ' +
  '"ancestry": "ysoki", "heritage": "deep-ysoki", "background": "combat-engineer", "class": ' +
  '"mechanic", "choices": { "exocortex": { "exocortex": "turret" } }, "boosts": { "ancestry": ' +
  '["con"], "background": ["int", "wis"], "levels": { "1": ["int", "dex", "con", "wis"] } }, ' +
  '"skillSteps": { "computers": 1, "crafting": 1 }, "loreSteps": { "Warfare Lore": 1 }, ' +
  '"feats": [{ "slug": "tinkering-fingers", "group": "ancestry", "level": 1 }, { "slug": ' +
  '"shielded-turret", "group": "class", "level": 1 }], "spellcasting": {}, "spells": [], ' +
  '"items": [{ "slug": "laser-pistol", "equipped": true, "held": "primary", "grade": ' +
  '"commercial" }] }. Example plans for every class: ' +
  'packages/foundry-module/src/fixtures/ (sf2e-plan-*.json, README.md) in the repository.';

/** "path.to.field: message; ..." for the first issues of a zod error. */
function describeIssues(error: z.ZodError, root: string): string {
  return error.issues
    .slice(0, 10)
    .map(i => `${i.path.join('.') || root}: ${i.message}`)
    .join('; ');
}

/**
 * How long to wait for a build. A build takes a few seconds; a failed one also waits for
 * other modules' late writes and restores the actor, which takes up to about 40 s.
 */
export const SF2E_BUILD_TIMEOUT_MS = 120_000;

const SF2E_BUILD_QUERY = 'foundry-mcp-bridge.sf2e-build-character';
/** The error FoundryConnector.query rejects with when the module does not answer in time. */
const QUERY_TIMEOUT = `Query timeout: ${SF2E_BUILD_QUERY}`;

export interface Sf2eBuildCharacterToolsOptions {
  foundryClient: FoundryClient;
  logger: Logger;
}

/**
 * Starfinder 2e: build a character from a JSON build plan, the way a player would through
 * the character sheet but without the choice dialogs.
 */
export class Sf2eBuildCharacterTools {
  private foundryClient: FoundryClient;
  private logger: Logger;

  constructor({ foundryClient, logger }: Sf2eBuildCharacterToolsOptions) {
    this.foundryClient = foundryClient;
    this.logger = logger.child({ component: 'Sf2eBuildCharacterTools' });
  }

  getToolDefinitions() {
    return [
      {
        name: 'sf2e-build-character',
        description:
          '[Starfinder 2e only] Build a player character from a JSON build plan: ancestry, ' +
          'heritage, background, class, the answers to every question those and the feats ask, ' +
          'attribute boosts, skills, feats, spells and equipment, all from the sf2e compendiums, ' +
          'with the answers given to the system instead of choice dialogs. Fills an existing character that has no items (actor), rebuilds ' +
          'one from scratch (replace), or creates a new one. The plan is checked completely ' +
          'before anything is changed; if the build still fails part way, a new actor is ' +
          'deleted again and a rebuilt one is restored as it was. Before an existing actor is ' +
          'changed, a GM-only copy of it is saved in the actor folder "sf2e builder backups" and ' +
          'deleted when the build is done; if the restore fails, the copy is kept and the error ' +
          'names it. Returns what was matched, ' +
          'problems (why a plan is refused), questions the plan leaves open (needsManualChoice), ' +
          "notes, and the actor's computed AC, HP, saves, Perception, skills and spell DCs to " +
          'compare with the source. Use dry_run first: it runs the same checks and changes ' +
          `nothing. ${PLAN_HELP}`,
        inputSchema: {
          type: 'object',
          properties: {
            jsonPayload: {
              oneOf: [{ type: 'string' }, { type: 'object' }],
              description: 'The build plan as a JSON object or string. Or use filePath.',
            },
            filePath: {
              type: 'string',
              description:
                'Path to a .json file with the build plan, readable by the MCP server process. Or use jsonPayload.',
            },
            actor: {
              type: 'string',
              description:
                'Existing character actor to fill or rebuild (exact name or ID). It is renamed to ' +
                "the plan's name. Omit to create a new actor.",
            },
            replace: {
              type: 'boolean',
              description:
                "Clear the existing actor's items and rebuild it from the plan alone (skills, boosts, " +
                "XP and current values the plan leaves out go back to a fresh character's). Needed " +
                'when it already has any items. If the build fails, the actor is restored. Default false.',
              default: false,
            },
            dry_run: {
              type: 'boolean',
              description:
                'Run every check a real build runs and report matches, problems and open ' +
                'questions; change nothing. Default false.',
              default: false,
            },
            folder: {
              type: 'string',
              description: 'Folder name for a newly created actor (created if absent).',
            },
          },
        },
      },
    ];
  }

  async handleBuildCharacter(args: any): Promise<any> {
    const input = buildSchema.safeParse(args ?? {});
    if (!input.success) {
      throw new Error(`Invalid arguments: ${describeIssues(input.error, '(arguments)')}`);
    }
    const { jsonPayload, filePath, actor, replace, dry_run, folder } = input.data;
    if (replace && !actor) throw new Error('replace needs actor: the character to rebuild');
    if (filePath && path.extname(filePath).toLowerCase() !== '.json') {
      throw new Error('The build plan file must be a .json file');
    }
    const payload = await extractPayload(jsonPayload, filePath, ['.json']);
    const parsed = sf2eBuildPlanSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(`The build plan is not valid: ${describeIssues(parsed.error, '(plan)')}`);
    }
    const plan = parsed.data;

    this.logger.info('Building sf2e character', { name: plan.name, actor, replace, dry_run });

    let report: any;
    try {
      report = await this.foundryClient.query(
        SF2E_BUILD_QUERY,
        { plan, actorIdentifier: actor, replace, dryRun: dry_run, folder },
        { timeoutMs: SF2E_BUILD_TIMEOUT_MS }
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.endsWith(QUERY_TIMEOUT)) throw error;
      throw new Error(
        `${message}. The build did not answer within ${SF2E_BUILD_TIMEOUT_MS / 1000} s and may ` +
          'still be running in Foundry (for example waiting for a dialog on the GM screen). ' +
          'Check the actor before retrying; a second build of the same actor is refused while ' +
          'the first one runs.'
      );
    }
    // The module answers a non-GM request with an error object instead of throwing.
    if (report?.success === false) {
      throw new Error(`Character build refused: ${report.error ?? 'unknown error'}`);
    }

    return {
      source: filePath ? `file:${filePath}` : 'jsonPayload',
      character: { name: plan.name, level: plan.level, class: plan.class, ancestry: plan.ancestry },
      ...report,
    };
  }
}

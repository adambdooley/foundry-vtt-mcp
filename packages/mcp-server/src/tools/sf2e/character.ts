import { FoundryClient } from '../../foundry-client.js';
import { Logger } from '../../logger.js';
import { PLAN_HELP, Sf2eBuildCharacterTools } from './build-character.js';
import { SF2E_PLAN_FOLDER, Sf2eExportCharacterTools } from './export-character.js';

export interface Sf2eCharacterToolsOptions {
  foundryClient: FoundryClient;
  logger: Logger;
  /** Folder exports are written to (tests only; defaults to SF2E_PLAN_FOLDER). */
  planFolder?: string;
}

/**
 * Starfinder 2e characters as JSON build plans, in one tool: "build" makes or rebuilds a
 * character from a plan, "export" turns an existing character into a plan (read-only).
 */
export class Sf2eCharacterTools {
  private build: Sf2eBuildCharacterTools;
  private export: Sf2eExportCharacterTools;

  constructor({ foundryClient, logger, planFolder }: Sf2eCharacterToolsOptions) {
    this.build = new Sf2eBuildCharacterTools({ foundryClient, logger });
    this.export = new Sf2eExportCharacterTools({
      foundryClient,
      logger,
      ...(planFolder ? { planFolder } : {}),
    });
  }

  getToolDefinitions() {
    return [
      {
        name: 'sf2e-character',
        description:
          '[Starfinder 2e only] Starfinder 2e player characters as JSON build plans.\n' +
          '- "build": build a character from a plan: ancestry, heritage, background, class, the ' +
          'answers to every question those and the feats ask, attribute boosts, skills, feats, ' +
          'spells and equipment, all from the sf2e compendiums, with the answers given to the ' +
          'system instead of choice dialogs. Fills an existing character that has no items ' +
          '(actor), rebuilds one from scratch (replace), or creates a new one. The plan is ' +
          'checked completely before anything is changed; if the build still fails part way, a ' +
          'new actor is deleted again and a rebuilt one is restored as it was (a GM-only backup ' +
          'copy is kept in the actor folder "sf2e builder backups" while it runs). Returns what ' +
          'was matched, problems (why a plan is refused), open questions (needsManualChoice), ' +
          "notes, and the actor's computed AC, HP, saves, Perception, skills and spell DCs. Use " +
          'dry_run first: it runs the same checks and changes nothing.\n' +
          '- "export" (read-only): turn an existing character into a plan, to back up, move or ' +
          'share it. Returns { plan, warnings, check }: warnings list what a rebuild would lose ' +
          '(portrait, effects, edited items, loaded ammunition, resource pools, manual ' +
          "modifiers, ...); check is the build's dry run of the plan. Class features and granted " +
          'feats and spells are left out, because a build grants them again. With fileName the ' +
          `plan is also saved in the plans folder (${SF2E_PLAN_FOLDER}), where "build" can read it ` +
          `back with filePath.\n${PLAN_HELP}`,
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['build', 'export'],
              description: 'build a character from a plan, or export one as a plan',
            },
            actor: {
              type: 'string',
              description:
                'build: existing character to fill or rebuild (exact name or ID; renamed to the ' +
                "plan's name), omit to create a new one. export (required): the character to " +
                'export, by exact name or ID.',
            },
            jsonPayload: {
              oneOf: [{ type: 'string' }, { type: 'object' }],
              description: 'build: the plan as a JSON object or string. Or use filePath.',
            },
            filePath: {
              type: 'string',
              description:
                'build: path to a .json plan file readable by the MCP server. Or use jsonPayload.',
            },
            replace: {
              type: 'boolean',
              description:
                "build: clear the existing actor's items and rebuild it from the plan alone " +
                '(needed when it already has items; restored if the build fails). Default false.',
              default: false,
            },
            dry_run: {
              type: 'boolean',
              description:
                'build: run every check a real build runs and report matches, problems and open ' +
                'questions; change nothing. Default false.',
              default: false,
            },
            folder: {
              type: 'string',
              description: 'build: folder name for a newly created actor (created if absent).',
            },
            fileName: {
              type: 'string',
              description:
                'export: also save the plan as this file in the plans folder, a plain name ending ' +
                'in .json, e.g. "kix.json". An existing file is not replaced unless overwrite is true.',
            },
            overwrite: {
              type: 'boolean',
              description:
                'export: replace fileName if it exists, only if that file already holds an sf2e ' +
                'plan. Default false.',
              default: false,
            },
          },
          required: ['action'],
        },
      },
    ];
  }

  async handleCharacter(args: any): Promise<any> {
    const { action, ...rest } = args ?? {};
    if (action === 'build') return this.build.handleBuildCharacter(rest);
    if (action === 'export') return this.export.handleExportCharacter(rest);
    throw new Error('action must be "build" or "export"');
  }
}

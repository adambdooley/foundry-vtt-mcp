/**
 * Starfinder 2e (sf2e system) character builder.
 *
 * Applies a build plan to a character actor the way a player would through the character
 * sheet, without the choice dialogs. The plan states everything explicitly, by compendium
 * slug: ancestry, heritage, background, class, the answer to every question those and the
 * feats ask, boosts, skills, lores, feats, spellcasting entries with their spells, and
 * equipment. The builder adds what the plan states and what the system's own rules grant;
 * it reads nothing from item descriptions and fills in no values of its own.
 *
 * The sf2e system grants ancestry/background/class features while the ABC item is being
 * created, and a feature that asks a question (a ChoiceSet rule element) opens a dialog
 * unless its rule source already carries a `selection`. The builder therefore creates each
 * ABC item with its grant list emptied, restores the list right after (so later level-ups
 * grant as usual), and creates the granted features itself with the answers filled in. An
 * item the system grants from one of those (a GrantItem rule, e.g. the operative's
 * specialization) gets its answers through the rule's `preselectChoices`.
 *
 * The whole plan is checked before anything is changed (`prepare`): every slug must
 * resolve, every question that applies must have a valid answer, every feat slot the
 * character has at its level must hold one feat it can take there (or be listed in
 * `openSlots`, left for the player to choose), every spell needs a declared entry, boosts
 * must be complete. A plan that would leave the character
 * incomplete is refused with the list of problems. The dry run reports the same checks.
 *
 * The plan format is validated by a zod schema on the MCP server
 * (tools/sf2e/build-character.ts).
 */

export interface Sf2eBuildPlanFeat {
  slug: string;
  group: string | null;
  level: number | null;
}

/**
 * A feat slot the character has but the player has not chosen a feat for yet (a level-up
 * still to finish): the build leaves it empty, as a fresh level-up does.
 */
export interface Sf2eBuildPlanOpenSlot {
  group: string;
  level: number;
}

/**
 * A spellcasting entry, as on the sheet. `slots` are spell slots per rank ("0" for a
 * prepared caster's cantrips). `proficiency` is the entry's rank (1 trained, 2 expert, 3
 * master, 4 legendary; default 1): the system raises no caster's spellcasting rank by a
 * rule, the sheet stores it on the entry. `prepared` lists, for a prepared entry, the
 * spells (by slug, from this entry's spells) in its slots, per rank.
 */
export interface Sf2eBuildPlanSpellcasting {
  name: string;
  tradition: string;
  type: 'prepared' | 'spontaneous' | 'innate' | 'focus';
  attribute: string;
  slots?: Record<string, number>;
  proficiency?: number;
  prepared?: Record<string, string[]>;
}

export interface Sf2eBuildPlanSpell {
  slug: string;
  /** The rank it is known or prepared at (0 for a cantrip); above its own rank, heightened. */
  rank: number;
  /** Key of its entry in plan.spellcasting. */
  entry: string;
  /** A signature spell of a spontaneous caster with the Signature Spells feature. */
  signature?: boolean;
}

/**
 * A compendium item. `equipped` is the system's equipped state: a held item is equipped
 * when held in the hands its usage needs, an implant when implanted, armor and other items
 * worn in a slot (gloves, headwear...) when in the slot; an upgrade only when installed in
 * an item (list it in that item's `upgrades`). Other items (ammunition, items just worn)
 * count as equipped whenever carried and have no unequipped state; `equipped` is ignored
 * for them. `held` is how many hands hold it: "primary" one hand, "both" two (the system
 * stores only the number of hands, no off hand).
 */
export interface Sf2eBuildPlanItem {
  slug: string;
  quantity: number;
  equipped: boolean;
  held: 'primary' | 'both' | null;
  grade: string | null;
  /** Upgrades installed in it (weapon or armor upgrades), by slug. */
  upgrades?: string[];
}

/** An item that is not in any compendium (homebrew, a note on the sheet), created as is. */
export interface Sf2eBuildPlanCustomItem {
  name: string;
  type: 'equipment' | 'consumable' | 'treasure';
  description?: string;
  quantity?: number;
}

/**
 * The answer to one question: the slug of an item (a feat, a class feature, a weapon...),
 * a value from the question's own list ("diplomacy", "claw"), or, for a list of objects,
 * the object itself or one of its values ({"skill": "nature"} is answered by "nature").
 */
export type Sf2eChoiceAnswer = string | Record<string, unknown>;

export interface Sf2eBuildPlan {
  name: string;
  level: number;
  xp?: number | null;
  heroPoints?: number | null;
  hpCurrent?: number | null;
  focusCurrent?: number | null;
  credits?: number | null;
  upb?: number | null;
  ancestry: string | null;
  heritage: string | null;
  background: string | null;
  class: string | null;
  /** The class's key attribute, for classes that offer more than one. */
  keyAttribute?: string | null;
  /**
   * Answers to the questions items ask, keyed by the slug of the item that asks and then
   * by the question's flag, e.g. { "sniper": { "feat": "experienced-smuggler" } }.
   */
  choices?: Record<string, Record<string, Sf2eChoiceAnswer>>;
  boosts: {
    ancestry: string[];
    background: string[];
    levels: Record<string, string[]>;
    /** The ancestry's two free boosts instead of its fixed boosts and flaw. */
    alternateAncestry?: boolean;
    /** The flaw for each of the ancestry's flaws that offers a choice (e.g. Lashunta). */
    flaws?: string[];
  };
  skillSteps: Record<string, number>;
  /** Lore skills by name, e.g. { "Pahtra Lore": 2 }. */
  loreSteps: Record<string, number>;
  feats: Sf2eBuildPlanFeat[];
  /** Feat slots left open for the player to choose; every other slot needs a feat. */
  openSlots?: Sf2eBuildPlanOpenSlot[];
  spellcasting?: Record<string, Sf2eBuildPlanSpellcasting>;
  spells: Sf2eBuildPlanSpell[];
  items: Sf2eBuildPlanItem[];
  customItems?: Sf2eBuildPlanCustomItem[];
}

/** A question the plan leaves open, with what it would take to answer it. */
export interface Sf2eOpenChoice {
  /** Name of the item that asks. */
  item: string;
  /** Where the answer goes in the plan: choices.<slug>.<flag>. */
  slug: string;
  flag: string;
  /** The possible answers, when they are a known list. */
  options?: string[];
  /** The compendium filter the answer must match, when it is an item from a compendium. */
  filter?: string;
  /** Why the plan cannot answer it, when that is the reason. */
  reason?: string;
}

export interface Sf2eBuildReport {
  actor: { id: string; name: string } | null;
  dryRun: boolean;
  /** True when the plan can be applied completely; a real build refuses it otherwise. */
  ok: boolean;
  /** Everything that makes the plan incomplete. A real build refuses to start with any. */
  problems: string[];
  resolved: { kind: string; slug: string; uuid: string; name: string }[];
  unresolved: { kind: string; slug: string }[];
  /** Questions the plan does not answer (each is also listed in problems). */
  needsManualChoice: Sf2eOpenChoice[];
  notes: string[];
  stats?: Record<string, unknown>;
}

/** The plan cannot be applied completely; nothing has been changed. */
export class Sf2eIncompletePlanError extends Error {
  constructor(readonly problems: string[]) {
    super(
      `The build plan cannot be applied completely: ${problems.join('; ')}. ` +
        'Run it with dry_run for the full report.'
    );
    this.name = 'Sf2eIncompletePlanError';
  }
}

/** A compendium index entry, by the slug the item goes by. */
export interface IndexEntry {
  uuid: string;
  name: string;
  type: string;
  slug: string;
  tags: string[];
}

interface PreparedAbc {
  source: any;
  /** The ABC item's own grant list (system.items), put back after it is created. */
  grants: Record<string, any>;
  features: any[];
}

interface Prepared {
  abc: PreparedAbc[];
  feats: any[];
  spells: { plan: Sf2eBuildPlanSpell; source: any }[];
  items: any[];
  levelBoosts: Record<string, string[]>;
  skillRanks: Record<string, number>;
}

type Match = { value: unknown } | { error: string };

export const NON_PHYSICAL_TYPES = new Set([
  'action',
  'affliction',
  'ancestry',
  'background',
  'campaignFeature',
  'class',
  'condition',
  'deity',
  'effect',
  'feat',
  'heritage',
  'kit',
  'lore',
  'melee',
  'spell',
  'spellcastingEntry',
]);

/** Which item types each kind of plan slug may resolve to. */
export const KIND_TYPES: Record<string, (type: string) => boolean> = {
  ancestry: t => t === 'ancestry',
  heritage: t => t === 'heritage',
  background: t => t === 'background',
  class: t => t === 'class',
  feat: t => t === 'feat',
  spell: t => t === 'spell',
  item: t => !NON_PHYSICAL_TYPES.has(t),
};

const ATTRIBUTE_KEYS = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
/** The levels a character gets attribute boosts at (system.build.attributes.boosts). */
export const BOOST_LEVELS = ['1', '5', '10', '15', '20'];
/** Feat slot groups of a character sheet (location "<group>-<level>"). */
export const FEAT_GROUPS = ['ancestry', 'class', 'skill', 'general', 'archetype'];
/** The feat categories each slot group takes (the sheet's FeatGroup `supported`). */
const SLOT_CATEGORIES: Record<string, string[]> = {
  ancestry: ['ancestry'],
  class: ['class'],
  archetype: ['class'],
  skill: ['skill'],
  general: ['general', 'skill'],
};
/**
 * The feat slots a character of this class has at this level ("<group>-<level>"): the
 * class's ancestry, class, skill and general feat levels, and with the free archetype
 * variant an archetype slot at every even level, as the character sheet builds them.
 */
export function featSlots(
  classSource: any,
  characterLevel: number
): Map<string, { group: string; level: number }> {
  const slots = new Map<string, { group: string; level: number }>();
  const levels = (key: string): number[] => classSource?.system?.[key]?.value ?? [];
  const groups: [string, number[]][] = [
    ['ancestry', levels('ancestryFeatLevels')],
    ['class', levels('classFeatLevels')],
    ['skill', levels('skillFeatLevels')],
    ['general', levels('generalFeatLevels')],
  ];
  if ((game as any).pf2e?.settings?.variants?.fa) {
    groups.push(['archetype', Array.from({ length: 10 }, (_, i) => 2 * (i + 1))]);
  }
  for (const [group, list] of groups) {
    for (const level of [...list].sort((a, b) => a - b)) {
      if (level <= characterLevel) slots.set(`${group}-${level}`, { group, level });
    }
  }
  return slots;
}

/** Why a character has no archetype slot: the free archetype variant is off. */
function variantHint(group: string | null): string {
  return group === 'archetype' && !(game as any).pf2e?.settings?.variants?.fa
    ? ' (archetype slots come with the free archetype variant, which is off; ' +
        'archetype feats go in class slots)'
    : '';
}

/** How deep the system passes answers down: our item, and the items it grants. */
export const ANSWER_DEPTH = 1;
const GRANT_DEPTH = 3;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^Compendium\.[^.]+\.[^.]+\.Item\.[A-Za-z0-9]+$/.test(value);
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => deepEqual((a as any)[k], (b as any)[k]));
}

/**
 * How the system equips an item, from its usage (the system's usage table, reduced to
 * what equipping depends on): held in n hands, implanted, worn in a slot, installed in
 * another item, or carried (always equipped when carried).
 */
export function usageOf(source: any): {
  kind: 'held' | 'implanted' | 'slot' | 'install' | 'carried';
  hands: number;
} {
  if (source?.type === 'armor') return { kind: 'slot', hands: 0 };
  const value: string = source?.system?.usage?.value ?? '';
  if (/^held-in-/.test(value)) return { kind: 'held', hands: value.includes('two-hands') ? 2 : 1 };
  if (value === 'implanted') return { kind: 'implanted', hands: 0 };
  if (/^(installed|attached)-/.test(value)) return { kind: 'install', hands: 0 };
  if (/^worn[a-z]+$/.test(value) && !['wornoronehand', 'wornwhilesleeping'].includes(value)) {
    return { kind: 'slot', hands: 0 };
  }
  return { kind: 'carried', hands: 0 };
}

function randomId(): string {
  const fromFoundry = (globalThis as any).foundry?.utils?.randomID;
  if (typeof fromFoundry === 'function') return fromFoundry(16);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 16; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
}

/** PF2e-style slug: lower case, apostrophes dropped, everything else to single dashes. */
export function sluggify(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** The system's sluggify(text, { camel: "dromedary" }): "terrain-stalker" -> "terrainStalker". */
export function dromedary(text: string): string {
  return text
    .replace(/[^-\s\p{Alphabetic}\p{Mark}\p{Decimal_Number}\p{Join_Control}]/gu, '')
    .replace(/[-_]+/g, ' ')
    .replace(
      /\p{Uppercase_Letter}|[^\p{Alphabetic}\p{Mark}\p{Decimal_Number}\p{Join_Control}]\p{Lowercase_Letter}/gu,
      (m: string, offset: number) => (offset === 0 ? m.toLowerCase() : m.toUpperCase())
    )
    .replace(/\s+/g, '');
}

/** The slug an item goes by: its own, or its name's. */
export function itemSlug(source: any): string {
  return (source?.system?.slug as string) || sluggify(source?.name ?? '');
}

/**
 * The flag a ChoiceSet stores its answer under, as the system computes it: the rule's
 * own flag, or the rule's or item's slug in camel case.
 */
export function choiceFlag(rule: any, source: any): string {
  if (typeof rule.flag === 'string' && rule.flag.length > 0) {
    return rule.flag.replace(/[^-a-z0-9]/gi, '');
  }
  return dromedary(rule.slug ?? source?.system?.slug ?? source?.name ?? '');
}

/**
 * Assign chosen attributes to boost slots. Slots with fewer options are filled first so
 * a restricted slot ("con or wis") is not used up by a free one. Fixed slots (one option)
 * are left to the system, which fills them itself. `leftover` are the picks no slot took,
 * `unfilled` the open slots no pick fitted.
 */
export function assignBoosts(
  slots: Record<string, { value: string[]; selected?: string | null }>,
  chosen: string[]
): { selected: Record<string, string>; leftover: string[]; unfilled: string[] } {
  const remaining = [...chosen];
  const selected: Record<string, string> = {};
  const unfilled: string[] = [];
  const open = Object.entries(slots)
    .filter(([, slot]) => slot.value.length > 1)
    .sort(([, a], [, b]) => a.value.length - b.value.length);
  for (const [key, slot] of open) {
    const pick = remaining.find(attr => slot.value.includes(attr));
    if (!pick) {
      unfilled.push(key);
      continue;
    }
    remaining.splice(remaining.indexOf(pick), 1);
    selected[key] = pick;
  }
  return { selected, leftover: remaining, unfilled };
}

/** Combine three-valued results: and / or over true, false and undefined (unknown). */
function all(results: (boolean | undefined)[]): boolean | undefined {
  if (results.includes(false)) return false;
  return results.every(r => r === true) ? true : undefined;
}
function any(results: (boolean | undefined)[]): boolean | undefined {
  if (results.includes(true)) return true;
  return results.every(r => r === false) ? false : undefined;
}

/**
 * Evaluate a predicate statement as far as `atom` can tell: true, false, or undefined
 * when it cannot be told. Handles and/or/not/nand/nor around the atoms.
 */
function evaluate(
  statement: unknown,
  atom: (s: unknown) => boolean | undefined
): boolean | undefined {
  if (Array.isArray(statement)) return all(statement.map(s => evaluate(s, atom)));
  if (statement && typeof statement === 'object') {
    const s = statement as Record<string, unknown>;
    if (Array.isArray(s.and)) return all(s.and.map(x => evaluate(x, atom)));
    if (Array.isArray(s.or)) return any(s.or.map(x => evaluate(x, atom)));
    const negate = (r: boolean | undefined) => (r === undefined ? undefined : !r);
    if ('not' in s) return negate(evaluate(s.not, atom));
    if (Array.isArray(s.nand)) return negate(all(s.nand.map(x => evaluate(x, atom))));
    if (Array.isArray(s.nor)) return negate(any(s.nor.map(x => evaluate(x, atom))));
  }
  return atom(statement);
}

/**
 * Check a compendium filter against an item, for the statements that can be checked
 * offline (item tags, category, level, traits, type, slug). Statements about the actor
 * or anything else are unknown (undefined); the system checks them when it builds.
 */
export function testFilter(statement: unknown, source: any): boolean | undefined {
  const system = source?.system ?? {};
  const level = Number(system.level?.value);
  return evaluate(statement, s => {
    if (typeof s === 'string') {
      const m = /^item:(tag|category|level|trait|type|slug):([^{]+)$/.exec(s);
      if (!m) return undefined;
      const [, kind, value] = m;
      switch (kind) {
        case 'tag':
          return (system.traits?.otherTags ?? []).includes(value);
        case 'category':
          return system.category === value;
        case 'level':
          return level === Number(value);
        case 'trait':
          return (system.traits?.value ?? []).includes(value);
        case 'type':
          return source?.type === value;
        default:
          return itemSlug(source) === value;
      }
    }
    const c = s as Record<string, unknown>;
    for (const op of ['gte', 'gt', 'lte', 'lt', 'eq'] as const) {
      const args = c?.[op];
      if (!Array.isArray(args)) continue;
      if (args[0] !== 'item:level' || typeof args[1] !== 'number') return undefined;
      const n = args[1];
      return { gte: level >= n, gt: level > n, lte: level <= n, lt: level < n, eq: level === n }[
        op
      ];
    }
    return undefined;
  });
}

/**
 * Whether a rule's predicate holds for the planned character, as far as the plan tells
 * before the actor exists: only `class:<slug>` is known. undefined = cannot be told.
 */
export function testPredicate(statement: unknown, classSlug: string | null): boolean | undefined {
  return evaluate(statement, s => {
    const m = typeof s === 'string' ? /^class:([-a-z0-9]+)$/.exec(s) : null;
    return m ? m[1] === classSlug : undefined;
  });
}

/**
 * Index every Item compendium of the active system, system packs first: entries by slug
 * (every pack's entry, in that order) and by uuid.
 */
export async function indexItemPacks(): Promise<{
  bySlug: Map<string, IndexEntry[]>;
  byUuid: Map<string, IndexEntry>;
}> {
  const systemId = (game as any).system.id;
  const packs = Array.from((game as any).packs as any[])
    .filter(
      p =>
        p.documentName === 'Item' &&
        (p.metadata.system === undefined || p.metadata.system === systemId)
    )
    .sort(
      (a, b) =>
        Number(b.metadata.packageName === systemId) - Number(a.metadata.packageName === systemId)
    );
  const bySlug = new Map<string, IndexEntry[]>();
  const byUuid = new Map<string, IndexEntry>();
  for (const pack of packs) {
    const entries = await pack.getIndex({ fields: ['system.slug', 'system.traits.otherTags'] });
    for (const e of entries) {
      const slug = (e.system?.slug as string) || sluggify(e.name);
      const entry: IndexEntry = {
        uuid: e.uuid ?? `Compendium.${pack.collection}.Item.${e._id}`,
        name: e.name,
        type: e.type,
        slug,
        tags: e.system?.traits?.otherTags ?? [],
      };
      const list = bySlug.get(slug) ?? [];
      list.push(entry);
      bySlug.set(slug, list);
      if (!byUuid.has(entry.uuid)) byUuid.set(entry.uuid, entry);
    }
  }
  return { bySlug, byUuid };
}

export class Sf2eCharacterBuilder {
  private index: Map<string, IndexEntry[]> | null = null;
  private byUuid = new Map<string, IndexEntry>();
  private report: Sf2eBuildReport;
  private docCache = new Map<string, any>();
  private prepared: Prepared | null = null;
  private usedAnswers = new Set<string>();
  /** Items a rule of the build may grant: plan feats among them are created last. */
  private grantTargets = new Set<string>();
  /** The ones it certainly grants (no predicate, or one the plan tells holds). */
  private sureGrants = new Set<string>();
  /** The plan's ancestry, heritage, background and class sources, as resolved. */
  private abcSources: any[] = [];

  constructor(
    private plan: Sf2eBuildPlan,
    private options: { dryRun: boolean; newActor?: boolean }
  ) {
    this.report = {
      actor: null,
      dryRun: options.dryRun,
      ok: true,
      problems: [],
      resolved: [],
      unresolved: [],
      needsManualChoice: [],
      notes: [],
    };
  }

  private problem(message: string): void {
    this.report.problems.push(message);
    this.report.ok = false;
  }

  private async buildIndex(): Promise<Map<string, IndexEntry[]>> {
    if (this.index) return this.index;
    const { bySlug, byUuid } = await indexItemPacks();
    this.byUuid = byUuid;
    this.index = bySlug;
    return bySlug;
  }

  /** Every compendium entry with this exact slug and a fitting type, system packs first. */
  private async lookupAll(slug: string, typeOk: (type: string) => boolean): Promise<IndexEntry[]> {
    const index = await this.buildIndex();
    return (index.get(slug) ?? []).filter(e => typeOk(e.type));
  }

  /** Resolve a plan slug and load its document; a miss is a problem. */
  private async resolveSource(kind: string, slug: string): Promise<any> {
    const [hit] = await this.lookupAll(slug, KIND_TYPES[kind]);
    const source = hit ? await this.getSource(hit.uuid) : null;
    if (!hit || !source) {
      this.report.unresolved.push({ kind, slug });
      this.problem(`${kind} "${slug}" matches nothing in the compendiums`);
      return null;
    }
    this.report.resolved.push({ kind, slug, uuid: hit.uuid, name: hit.name });
    return source;
  }

  private async getSource(uuid: string): Promise<any> {
    let doc = this.docCache.get(uuid);
    if (!doc) {
      doc = await (globalThis as any).fromUuid(uuid);
      if (doc) this.docCache.set(uuid, doc);
    }
    if (!doc) return null;
    const source = doc.toObject();
    delete source._id;
    source._stats = { ...(source._stats ?? {}), compendiumSource: uuid };
    return source;
  }

  private async slugOfUuid(uuid: string): Promise<string | null> {
    await this.buildIndex();
    const entry = this.byUuid.get(uuid);
    if (entry) return entry.slug;
    const source = await this.getSource(uuid);
    return source ? itemSlug(source) : null;
  }

  /** A readable form of one option of an inline list. */
  private async describeValue(value: unknown): Promise<string> {
    if (isUuid(value)) return (await this.slugOfUuid(value)) ?? value;
    if (value && typeof value === 'object') {
      const parts: string[] = [];
      for (const v of Object.values(value)) {
        parts.push(isUuid(v) ? ((await this.slugOfUuid(v)) ?? v) : String(v));
      }
      return parts.join('/');
    }
    return String(value);
  }

  /**
   * Options a question reads from the actor (choices: "flags.system.x.choices"): an ABC
   * item of the plan sets them with an ActiveEffectLike rule (an ancestry's
   * standardizedAncestryFeats, e.g. its unarmed attacks).
   */
  private flagChoices(path: string): unknown[] | null {
    for (const source of this.abcSources) {
      for (const rule of source.system?.rules ?? []) {
        if (rule.key !== 'ActiveEffectLike' || typeof rule.path !== 'string') continue;
        if (!path.startsWith(`${rule.path}.`)) continue;
        const value = path
          .slice(rule.path.length + 1)
          .split('.')
          .reduce((v: any, k) => (v == null ? v : v[k]), rule.value);
        if (Array.isArray(value)) return value;
      }
    }
    return null;
  }

  private configOptions(choices: any): string[] | null {
    if (typeof choices?.config !== 'string') return null;
    const list = (CONFIG as any).PF2E?.[choices.config];
    return list && typeof list === 'object' ? Object.keys(list) : null;
  }

  /**
   * Match a plan answer to one of a ChoiceSet's options. With a selection given, the
   * system matches it against the whole inline or config list (per-choice predicates only
   * narrow the list when it has to ask), but a compendium filter always applies: that is
   * checked here as far as it can be offline, and the rest is reported in the notes.
   */
  private async matchAnswer(rule: any, answer: Sf2eChoiceAnswer): Promise<Match> {
    if (typeof rule.choices === 'string') {
      const list = this.flagChoices(rule.choices);
      if (!list) {
        return { error: `takes its options from ${rule.choices}, which nothing in the plan sets` };
      }
      return this.matchAnswer({ ...rule, choices: list }, answer);
    }
    const choices = rule.choices;
    if (Array.isArray(choices)) {
      const matches: unknown[] = [];
      for (const choice of choices) {
        const value = choice?.value;
        if (value === undefined) continue;
        let hit = deepEqual(value, answer);
        if (!hit && typeof answer === 'string') {
          const values = value && typeof value === 'object' ? Object.values(value) : [value];
          for (const v of values) {
            if (v === answer || (isUuid(v) && (await this.slugOfUuid(v)) === answer)) hit = true;
          }
        }
        if (hit) matches.push(value);
      }
      if (matches.length === 1) return { value: matches[0] };
      const options = await Promise.all(choices.map((c: any) => this.describeValue(c?.value)));
      return matches.length === 0
        ? { error: `is not one of: ${options.join(', ')}` }
        : { error: `fits more than one of: ${options.join(', ')}` };
    }
    if (choices && typeof choices === 'object' && Array.isArray(choices.filter)) {
      if (typeof answer !== 'string') return { error: 'must be the slug of an item' };
      const itemType: string = choices.itemType ?? 'feat';
      const hits = await this.lookupAll(answer, t => t === itemType);
      if (hits.length === 0) return { error: `matches no ${itemType} in the compendiums` };
      // Several items can share a slug (a feat and a class feature): take the first that
      // fits the question's filter.
      let misfit = '';
      for (const hit of hits) {
        const source = await this.getSource(hit.uuid);
        const failed = choices.filter.find((f: unknown) => testFilter(f, source) === false);
        if (failed !== undefined) {
          misfit ||= `(${hit.name}) does not fit the question: ${JSON.stringify(failed)}`;
          continue;
        }
        const fits = testFilter(choices.filter, source);
        if (fits === undefined) {
          this.report.notes.push(
            `${hit.name}: the question's filter ${JSON.stringify(choices.filter)} cannot be ` +
              'fully checked before the build; if it does not fit, Foundry asks'
          );
        }
        this.report.resolved.push({ kind: 'choice', slug: answer, uuid: hit.uuid, name: hit.name });
        return { value: choices.slugsAsValues ? hit.slug : hit.uuid };
      }
      return { error: misfit };
    }
    if (choices && typeof choices === 'object' && (choices.ownedItems || choices.attacks)) {
      return {
        error: "is one of the character's own items, which can only be chosen on the sheet",
      };
    }
    if (typeof answer !== 'string') return { error: 'must be a text value' };
    const options = this.configOptions(choices);
    if (options && options.length > 0 && !options.includes(answer)) {
      return { error: `is not one of: ${options.join(', ')}` };
    }
    return { value: answer };
  }

  private async describeChoice(rule: any, source: any, flag: string): Promise<Sf2eOpenChoice> {
    const open: Sf2eOpenChoice = { item: source.name, slug: itemSlug(source), flag };
    const choices =
      typeof rule.choices === 'string' ? this.flagChoices(rule.choices) : rule.choices;
    if (Array.isArray(choices)) {
      open.options = await Promise.all(choices.map((c: any) => this.describeValue(c?.value)));
    } else if (Array.isArray(choices?.filter)) {
      open.filter = JSON.stringify(choices.filter);
      // A question filtered on tags only (a class's specializations, connections...) has a
      // short list of answers: name them.
      const tags = choices.filter.map((f: unknown) =>
        typeof f === 'string' && f.startsWith('item:tag:') ? f.slice('item:tag:'.length) : null
      );
      if (tags.every((t: string | null) => t !== null)) {
        const itemType = choices.itemType ?? 'feat';
        const slugs = new Set<string>();
        for (const entries of (await this.buildIndex()).values()) {
          for (const e of entries) {
            if (e.type === itemType && tags.every((t: string) => e.tags.includes(t))) {
              slugs.add(e.slug);
            }
          }
        }
        if (slugs.size > 0) open.options = [...slugs].sort();
      }
    } else {
      const options = this.configOptions(choices);
      if (options) open.options = options;
    }
    return open;
  }

  private openChoice(open: Sf2eOpenChoice, via?: string): void {
    this.report.needsManualChoice.push(open);
    const who = via ? `${open.item} (granted by ${via})` : open.item;
    this.problem(
      open.reason
        ? `${who} asks "${open.flag}", ${open.reason}`
        : `${who} asks "${open.flag}" and the plan does not answer it ` +
            `(choices.${open.slug}.${open.flag}` +
            `${open.options ? `; one of: ${open.options.join(', ')}` : ''})`
    );
  }

  /**
   * Answer the questions an item asks (its ChoiceSet rules), and those of the items it
   * grants, from plan.choices. Our own item gets the answers in its rules; an item it
   * grants is created by the system, so its answers go into the GrantItem rule's
   * preselectChoices. Deeper than that the system takes no answers.
   *
   * A question with a predicate is only asked when the predicate holds. When the plan
   * tells that it holds (class:<slug>), or there is no predicate, an answer is required;
   * when it tells that it does not, the question is skipped; otherwise an answer is used
   * if the plan has one, and the open question is reported in the notes.
   */
  private async answerChoices(
    source: any,
    depth = 0,
    via?: string,
    sure = true
  ): Promise<Record<string, unknown>> {
    const slug = itemSlug(source);
    const keyed = this.plan.choices?.[slug];
    const rules: any[] = source.system?.rules ?? [];
    const selections: Record<string, unknown> = {};
    const answered: Record<string, unknown> = {};
    for (const rule of rules) {
      if (rule.key !== 'ChoiceSet') continue;
      const flag = choiceFlag(rule, source);
      if (rule.selection !== undefined && rule.selection !== null) {
        selections[flag] = rule.selection;
        continue;
      }
      const applies = rule.predicate?.length
        ? testPredicate(rule.predicate, this.plan.class)
        : true;
      if (applies === false) continue;
      const given = keyed?.[flag];
      if (given !== undefined) this.usedAnswers.add(`${slug}\u0000${flag}`);
      if (given === undefined || depth > ANSWER_DEPTH) {
        const open = await this.describeChoice(rule, source, flag);
        if (applies === undefined) {
          const who = via ? `${source.name} (granted by ${via})` : source.name;
          const where = depth > ANSWER_DEPTH ? '' : ` (answer it in choices.${open.slug}.${flag})`;
          this.report.notes.push(
            `${who} asks "${flag}" only when ${JSON.stringify(rule.predicate)}, which cannot ` +
              `be told before the build${where}; if it applies, Foundry asks`
          );
          continue;
        }
        if (depth > ANSWER_DEPTH) {
          open.reason =
            'but it is granted too deep inside other items for the system to take an answer ' +
            'from the plan; this character cannot be built without that dialog';
        }
        this.openChoice(open, via);
        continue;
      }
      const match = await this.matchAnswer(rule, given);
      if ('error' in match) {
        const shown = typeof given === 'string' ? given : JSON.stringify(given);
        this.problem(`${source.name}: the answer "${shown}" to "${flag}" ${match.error}`);
        continue;
      }
      rule.selection = match.value;
      selections[flag] = match.value;
      answered[flag] = match.value;
    }
    if (depth >= GRANT_DEPTH) return answered;

    for (const rule of rules) {
      if (rule.key !== 'GrantItem' || typeof rule.uuid !== 'string') continue;
      const applies = rule.predicate?.length
        ? testPredicate(rule.predicate, this.plan.class)
        : true;
      if (applies === false) continue;
      const flagRef = /^\{item\|flags\.(?:system|sf2e|pf2e)\.rulesSelections\.([^}]+)\}$/.exec(
        rule.uuid
      );
      // The flag can point into an object answer: rulesSelections.advocate.feat.
      const uuid = flagRef
        ? flagRef[1]
            .split('.')
            .reduce((value: any, k) => (value == null ? value : value[k]), selections)
        : rule.uuid;
      // An unanswered question was reported above.
      if (!isUuid(uuid)) continue;
      this.grantTargets.add(uuid);
      const certain = sure && applies === true;
      if (certain) this.sureGrants.add(uuid);
      const granted = await this.getSource(uuid);
      if (!granted) {
        this.problem(`${source.name} grants ${uuid}, which cannot be loaded`);
        continue;
      }
      const nested = await this.answerChoices(granted, depth + 1, source.name, certain);
      if (depth + 1 <= ANSWER_DEPTH && Object.keys(nested).length > 0) {
        rule.preselectChoices = { ...(rule.preselectChoices ?? {}), ...nested };
      }
    }
    return answered;
  }

  /**
   * Resolve and check the whole plan without touching any actor: the same checks for a dry
   * run and a real build. Problems are collected in the report; build() refuses to start
   * when there are any.
   */
  async prepare(): Promise<Sf2eBuildReport> {
    if (this.prepared) return this.report;
    const plan = this.plan;

    const levelBoosts = this.checkLevelBoosts();

    // Skills: every key must be one of the system's skills (lores go in loreSteps).
    const skillKeys = Object.keys((CONFIG as any).PF2E?.skills ?? {});
    const skillRanks: Record<string, number> = {};
    for (const key of skillKeys) skillRanks[key] = 0;
    // Master from level 7, legendary from 15 (the skill increase rules).
    for (const [name, steps] of [
      ...Object.entries(plan.skillSteps),
      ...Object.entries(plan.loreSteps),
    ]) {
      const minLevel = steps >= 4 ? 15 : steps === 3 ? 7 : 1;
      if (plan.level < minLevel) {
        this.problem(
          `${name} at rank ${steps}: a character reaches ${steps >= 4 ? 'legendary' : 'master'} ` +
            `at level ${minLevel}`
        );
      }
    }
    for (const [skill, steps] of Object.entries(plan.skillSteps)) {
      if (skillKeys.includes(skill)) skillRanks[skill] = Math.min(4, steps);
      else {
        this.report.unresolved.push({ kind: 'skill', slug: skill });
        this.problem(`skill "${skill}" is not a skill of this system (lores go in loreSteps)`);
      }
    }

    // Ancestry, heritage, background, class, and the features they grant.
    const abc: PreparedAbc[] = [];
    for (const kind of ['ancestry', 'heritage', 'background', 'class'] as const) {
      const slug = plan[kind];
      if (!slug) continue;
      const source = await this.resolveSource(kind, slug);
      if (!source) continue;
      this.abcSources.push(source);
      if (kind === 'ancestry') this.applyAncestryBoosts(source);
      if (kind === 'background') this.applyBoosts(source, plan.boosts.background, 'Background');
      if (kind === 'class') this.applyKeyAttribute(source);
      await this.answerChoices(source);
      const grants: Record<string, any> = source.system?.items ?? {};
      if (source.system) source.system.items = {};
      const features = await this.grantedFeatures(grants, source.name);
      for (const feature of features) await this.answerChoices(feature);
      abc.push({ source, grants, features });
    }

    const feats: any[] = [];
    const slotted: { plan: Sf2eBuildPlanFeat; source: any }[] = [];
    for (const feat of plan.feats) {
      if (feat.group && !FEAT_GROUPS.includes(feat.group)) {
        this.problem(
          `feat "${feat.slug}": group "${feat.group}" is not one of ${FEAT_GROUPS.join(', ')}`
        );
      }
      if (feat.group && !feat.level) {
        this.problem(`feat "${feat.slug}": a feat in the ${feat.group} group needs its level`);
      }
      const source = await this.resolveSource('feat', feat.slug);
      if (!source) continue;
      const featLevel = Number(source.system?.level?.value ?? 0);
      if (featLevel > plan.level) {
        this.problem(`feat "${feat.slug}" is level ${featLevel}, above the character's level`);
      }
      // The level it was taken at, as the sheet stores it; a bonus feat keeps it too.
      if (feat.level) source.system.level = { ...source.system.level, taken: feat.level };
      if (feat.group && feat.level && FEAT_GROUPS.includes(feat.group)) {
        source.system.location = `${feat.group}-${feat.level}`;
        slotted.push({ plan: feat, source });
      }
      await this.answerChoices(source);
      feats.push(source);
    }
    this.checkFeatCounts(feats);
    const classSource = abc.find(a => a.source.type === 'class')?.source;
    if (classSource) this.checkFeatSlots(classSource, slotted);
    else if ((plan.openSlots ?? []).length > 0) {
      this.problem('openSlots: a character without a class has no feat slots');
    }
    // A feat the build may also grant (a feature's grant, another feat's answer) comes
    // after the items that may grant it; build() adds it only if it is still missing.
    const isTarget = (s: any) => this.grantTargets.has(s._stats.compendiumSource);
    feats.sort((a, b) => Number(isTarget(a)) - Number(isTarget(b)));

    const items: any[] = [];
    for (const item of plan.items) {
      const source = await this.resolveSource('item', item.slug);
      if (!source) continue;
      this.applyEquipment(source, item);
      await this.installUpgrades(source, item);
      await this.answerChoices(source);
      items.push(source);
    }

    // Spells go in an entry the plan declares.
    const entries = plan.spellcasting ?? {};
    const spells: Prepared['spells'] = [];
    for (const spell of plan.spells) {
      if (!entries[spell.entry]) {
        this.problem(`spell "${spell.slug}": entry "${spell.entry}" is not in spellcasting`);
      }
      const source = await this.resolveSource('spell', spell.slug);
      if (source) spells.push({ plan: spell, source });
    }
    this.checkSpellcasting(abc, spells);

    for (const [key, answers] of Object.entries(plan.choices ?? {})) {
      for (const flag of Object.keys(answers)) {
        if (!this.usedAnswers.has(`${key}\u0000${flag}`)) {
          this.report.notes.push(
            `choices.${key}.${flag} was not used: no item in the build asks that question`
          );
        }
      }
    }

    this.prepared = { abc, feats, spells, items, levelBoosts, skillRanks };
    return this.report;
  }

  /**
   * Every feat slot the character has holds exactly one feat of a kind the slot takes,
   * of at most the slot's level; class slots take the class's feats and archetype feats.
   * Feats without a group are bonus feats (granted, or given by the GM) and take no slot.
   */
  private checkFeatSlots(classSource: any, slotted: { plan: Sf2eBuildPlanFeat; source: any }[]) {
    const slots = featSlots(classSource, this.plan.level);
    const open = this.checkOpenSlots(slots);
    const taken = new Map<string, string>();
    const classSlug = itemSlug(classSource);
    for (const { plan: feat, source } of slotted) {
      const key = `${feat.group}-${feat.level}`;
      const where = `the ${feat.group} feat slot at level ${feat.level}`;
      if (!slots.has(key)) {
        this.problem(
          `feat "${feat.slug}": the character has no ${where.slice(4)}${variantHint(feat.group)}`
        );
        continue;
      }
      if (open.has(key)) {
        this.problem(
          `feat "${feat.slug}" is in ${where}, which openSlots leaves open; remove one of the two`
        );
        continue;
      }
      const other = taken.get(key);
      if (other) {
        this.problem(
          `feats "${other}" and "${feat.slug}" are both in ${where}; a feat without a group ` +
            'is a bonus feat'
        );
        continue;
      }
      taken.set(key, feat.slug);
      const system = source.system ?? {};
      const category: string = system.category ?? '';
      const traits: string[] = system.traits?.value ?? [];
      const accepts = SLOT_CATEGORIES[feat.group!] ?? [];
      const archetype = traits.includes('archetype') || traits.includes('dedication');
      if (!accepts.includes(category)) {
        this.problem(
          `feat "${feat.slug}" is a ${category || 'feature'} feat; ${where} takes ` +
            `${accepts.join(' or ')} feats`
        );
      } else if (feat.group === 'class' && !archetype && !traits.includes(classSlug)) {
        this.problem(
          `feat "${feat.slug}" is not a ${classSource.name} or archetype feat (${where})`
        );
      } else if (feat.group === 'archetype' && !archetype) {
        this.problem(`feat "${feat.slug}" is not an archetype feat (${where})`);
      }
      const featLevel = Number(system.level?.value ?? 0);
      if (featLevel > feat.level!) {
        this.problem(`feat "${feat.slug}" is level ${featLevel}; it cannot fill ${where}`);
      }
    }
    for (const [key, slot] of slots) {
      if (!taken.has(key) && !open.has(key)) {
        this.problem(
          `the ${slot.group} feat slot at level ${slot.level} is empty ` +
            `(feats: { "slug": ..., "group": "${slot.group}", "level": ${slot.level} }, or ` +
            `openSlots: { "group": "${slot.group}", "level": ${slot.level} } to leave it to ` +
            'the player)'
        );
      }
    }
  }

  /**
   * The slots the plan leaves open for the player to choose: each must be a slot the
   * character has, listed once. Each is reported as a note.
   */
  private checkOpenSlots(slots: Map<string, { group: string; level: number }>): Set<string> {
    const open = new Set<string>();
    for (const { group, level } of this.plan.openSlots ?? []) {
      const key = `${group}-${level}`;
      const where = `the ${group} feat slot at level ${level}`;
      if (!slots.has(key)) {
        this.problem(`openSlots: the character has no ${where.slice(4)}${variantHint(group)}`);
      } else if (open.has(key)) {
        this.problem(`openSlots lists ${where} twice`);
      } else {
        open.add(key);
        this.report.notes.push(`${where} is left open for the player to choose`);
      }
    }
    return open;
  }

  /**
   * A feat listed more often than it can be taken would silently be added fewer times;
   * a feat in a slot that a rule of the build also grants would leave the slot empty
   * (the granted copy takes no slot, and the planned one is not added again).
   */
  private checkFeatCounts(feats: any[]): void {
    const counts = new Map<string, { source: any; n: number }>();
    for (const source of feats) {
      const uuid = source._stats.compendiumSource;
      const entry = counts.get(uuid) ?? { source, n: 0 };
      entry.n += 1;
      counts.set(uuid, entry);
    }
    for (const [uuid, { source, n }] of counts) {
      const max = source.system.maxTakable === null ? Infinity : (source.system.maxTakable ?? 1);
      if (n > max) {
        this.problem(`feat "${itemSlug(source)}" is listed ${n} times; it can be taken ${max}`);
      }
      const inSlot = feats.find(f => f._stats.compendiumSource === uuid && f.system.location);
      if (inSlot && max === 1 && this.sureGrants.has(uuid)) {
        this.problem(
          `feat "${itemSlug(source)}" is in the slot ${inSlot.system.location}, but an item ` +
            'of the build grants it: list it without a group and fill the slot with another feat'
        );
      }
    }
  }

  /**
   * Spellcasting entries and their spells, as far as the rules can be checked before the
   * build: a spell is known at its own rank or higher (a cantrip at 0), at a rank the entry
   * has slots for (another tradition's spell is noted); a prepared entry fills every slot;
   * the entry's rank fits the character's level, and a spellcasting class's entry has the
   * rank its class features give at that level.
   */
  private checkSpellcasting(abc: PreparedAbc[], spells: Prepared['spells']): void {
    const entries = this.plan.spellcasting ?? {};
    const level = this.plan.level;
    const isCantrip = (source: any) => (source.system?.traits?.value ?? []).includes('cantrip');
    const features = abc.flatMap(a => a.features.map(f => itemSlug(f)));
    for (const { plan: spell, source } of spells) {
      const def = entries[spell.entry];
      const base = Number(source.system?.level?.value ?? 1);
      const at = `spell "${spell.slug}"`;
      if (isCantrip(source) && spell.rank !== 0) {
        this.problem(`${at} is a cantrip: its rank is 0 (cantrips heighten by themselves)`);
      } else if (!isCantrip(source) && spell.rank < base) {
        this.problem(`${at} is a rank ${base} spell; it cannot be known at rank ${spell.rank}`);
      }
      if (!def) continue;
      const casts = def.type === 'prepared' || def.type === 'spontaneous';
      if (casts && def.slots && !isCantrip(source) && !(Number(def.slots[spell.rank]) > 0)) {
        this.problem(
          `${at} at rank ${spell.rank}: entry "${spell.entry}" has no slots of that rank`
        );
      }
      const traditions: string[] = source.system?.traits?.traditions ?? [];
      // A feature can add a spell of another tradition (a mystic's connection spells);
      // which ones it adds is only in its text, so this is reported, not refused.
      if (casts && traditions.length > 0 && !traditions.includes(def.tradition)) {
        this.report.notes.push(
          `${at} is not ${/^[aeiou]/.test(def.tradition) ? 'an' : 'a'} ${def.tradition} spell ` +
            `(${traditions.join(', ')}): right only if a ` +
            'feature or feat adds it to the entry'
        );
      }
      if (spell.signature) {
        if (def.type !== 'spontaneous' || !features.includes('signature-spells')) {
          this.problem(
            `${at}: only a spontaneous caster with Signature Spells has signature spells`
          );
        } else if (isCantrip(source)) {
          this.problem(`${at}: a cantrip cannot be a signature spell`);
        }
      }
    }
    const signatures = spells
      .filter(s => s.plan.signature)
      .map(s => `${s.plan.entry}:${s.plan.rank}`);
    for (const key of new Set(signatures.filter((k, i) => signatures.indexOf(k) !== i))) {
      const [entry, rank] = key.split(':');
      this.problem(`entry "${entry}" has more than one signature spell of rank ${rank}`);
    }

    for (const [key, def] of Object.entries(entries)) {
      const rank = def.proficiency ?? 1;
      const minLevel = { 1: 1, 2: 7, 3: 15, 4: 19 }[rank];
      if (minLevel === undefined) {
        this.problem(`spellcasting.${key}.proficiency: 1 (trained) to 4 (legendary), not ${rank}`);
      } else if (level < minLevel) {
        this.problem(
          `spellcasting.${key}.proficiency ${rank}: a spellcaster reaches it at level ${minLevel}`
        );
      }
      this.checkPrepared(key, def, spells);
    }

    // A spellcasting class: its entry, at the rank its spellcaster features give.
    const classSource = abc.find(a => a.source.type === 'class');
    if (Number(classSource?.source.system?.spellcasting ?? 0) > 0) {
      const steps = ['expert-spellcaster', 'master-spellcaster', 'legendary-spellcaster'];
      const expected = 1 + steps.filter(s => features.includes(s)).length;
      const casting = Object.values(entries).filter(
        d => d.type === 'prepared' || d.type === 'spontaneous'
      );
      const name = classSource!.source.name;
      if (casting.length === 0) {
        this.problem(`${name} casts spells: the plan needs its spellcasting entry`);
      } else if (!casting.some(d => (d.proficiency ?? 1) === expected)) {
        this.problem(
          `${name} is ${['', 'trained', 'expert', 'master', 'legendary'][expected]} in ` +
            `spellcasting at level ${level}: its entry needs proficiency ${expected}`
        );
      }
    }
  }

  /** A prepared entry: every slot holds one of the entry's spells that fits the slot. */
  private checkPrepared(
    key: string,
    def: Sf2eBuildPlanSpellcasting,
    spells: Prepared['spells']
  ): void {
    const where = `spellcasting.${key}.prepared`;
    if (def.type !== 'prepared') {
      if (def.prepared) this.problem(`${where}: only a prepared entry prepares spells`);
      return;
    }
    const slots = def.slots ?? {};
    for (const [rank, n] of Object.entries(slots)) {
      const list = def.prepared?.[rank] ?? [];
      if (list.length !== n) {
        this.problem(
          `${where}.${rank}: ${n} slot(s) of rank ${rank}, ${list.length} spell(s) prepared`
        );
      }
    }
    for (const [rank, list] of Object.entries(def.prepared ?? {})) {
      if (!(rank in slots)) {
        this.problem(`${where}.${rank}: the entry has no slots of rank ${rank}`);
        continue;
      }
      for (const slug of list) {
        const known = spells.find(s => s.plan.entry === key && s.plan.slug === slug);
        if (!known) {
          this.problem(`${where}.${rank}: "${slug}" is not one of the entry's spells`);
          continue;
        }
        const cantrip = (known.source.system?.traits?.value ?? []).includes('cantrip');
        const base = Number(known.source.system?.level?.value ?? 1);
        if (cantrip !== (rank === '0') || (!cantrip && base > Number(rank))) {
          this.problem(`${where}.${rank}: "${slug}" does not fit a rank ${rank} slot`);
        }
      }
    }
  }

  /** Boosts by level: four different attributes at every boost level the character has. */
  private checkLevelBoosts(): Record<string, string[]> {
    const plan = this.plan;
    const levelBoosts: Record<string, string[]> = {};
    for (const lvl of BOOST_LEVELS) levelBoosts[lvl] = [];
    for (const [lvl, attrs] of Object.entries(plan.boosts.levels)) {
      if (!BOOST_LEVELS.includes(lvl)) {
        this.problem(`boosts.levels.${lvl}: characters get boosts at ${BOOST_LEVELS.join(', ')}`);
      } else if (Number(lvl) > plan.level) {
        this.problem(`boosts.levels.${lvl}: the character is only level ${plan.level}`);
      } else {
        levelBoosts[lvl] = attrs;
      }
    }
    for (const lvl of BOOST_LEVELS.filter(l => Number(l) <= plan.level)) {
      const attrs = levelBoosts[lvl];
      const valid = attrs.every(a => ATTRIBUTE_KEYS.includes(a));
      if (attrs.length !== 4 || new Set(attrs).size !== 4 || !valid) {
        this.problem(
          `boosts.levels.${lvl}: needs four different attributes (has ${attrs.join(', ') || 'none'})`
        );
      }
    }
    return levelBoosts;
  }

  private applyBoosts(source: any, picks: string[], label: string): void {
    if (!source.system?.boosts) return;
    if (new Set(picks).size !== picks.length) {
      this.problem(`${label} boosts: the same attribute twice (${picks.join(', ')})`);
    }
    const { selected, leftover, unfilled } = assignBoosts(source.system.boosts, picks);
    for (const [key, attr] of Object.entries(selected)) source.system.boosts[key].selected = attr;
    for (const key of unfilled) {
      const options = source.system.boosts[key].value.join(', ');
      this.problem(`${label} boosts: ${source.name}'s free boost (${options}) has no pick`);
    }
    // One boost per attribute from a source: a pick no open slot takes, or a free pick of
    // the attribute a fixed boost already raises, is refused like a duplicate level boost.
    if (leftover.length > 0) {
      this.problem(
        `${label} boosts: ${leftover.join(', ')} not applied, ${source.name} has no open slot for them`
      );
    }
    const fixed = Object.values<any>(source.system.boosts)
      .filter(slot => slot.value.length === 1)
      .map(slot => slot.value[0]);
    for (const attr of Object.values(selected).filter(a => fixed.includes(a))) {
      this.problem(
        `${label} boosts: ${attr} twice from ${source.name} (its fixed boost and a free one); ` +
          'a source boosts an attribute only once'
      );
    }
  }

  private applyAncestryBoosts(source: any): void {
    const picks = this.plan.boosts.ancestry;
    if (!this.plan.boosts.alternateAncestry) {
      this.applyBoosts(source, picks, 'Ancestry');
      this.applyFlaws(source);
      return;
    }
    if (this.plan.boosts.flaws?.length) {
      this.problem('boosts.flaws: alternate ancestry boosts take no flaw');
    }
    if (picks.length !== 2 || picks[0] === picks[1]) {
      this.problem(
        'boosts.alternateAncestry needs exactly two different attributes in boosts.ancestry'
      );
      return;
    }
    source.system.alternateAncestryBoosts = [...picks];
  }

  /** A flaw the ancestry lets the player choose is chosen in the plan, one per such flaw. */
  private applyFlaws(source: any): void {
    const picks = [...(this.plan.boosts.flaws ?? [])];
    const open = Object.entries<any>(source.system?.flaws ?? {}).filter(
      ([, slot]) => (slot.value ?? []).length > 1
    );
    for (const [key, slot] of open) {
      const pick = picks.find(a => slot.value.includes(a));
      if (!pick) {
        this.problem(
          `Ancestry flaw: ${source.name}'s flaw (${slot.value.join(', ')}) has no pick (boosts.flaws)`
        );
        continue;
      }
      picks.splice(picks.indexOf(pick), 1);
      source.system.flaws[key].selected = pick;
    }
    if (picks.length > 0) {
      this.problem(
        `boosts.flaws: ${picks.join(', ')} not applied, ${source.name} has no flaw to choose`
      );
    }
  }

  private applyKeyAttribute(source: any): void {
    const keyAbility = source.system?.keyAbility;
    const options: string[] = keyAbility?.value ?? [];
    if (options.length === 0) return;
    const wanted = this.plan.keyAttribute;
    if (wanted) {
      if (!options.includes(wanted)) {
        this.problem(`keyAttribute "${wanted}": ${source.name} offers ${options.join(', ')}`);
        return;
      }
      keyAbility.selected = wanted;
    } else if (options.length === 1) {
      keyAbility.selected = options[0];
    } else {
      this.problem(`${source.name} needs keyAttribute: one of ${options.join(', ')}`);
    }
  }

  private applyEquipment(source: any, item: Sf2eBuildPlanItem): void {
    source.system.quantity = item.quantity;
    if (item.grade) {
      if ('grade' in source.system) source.system.grade = item.grade;
      else this.problem(`item "${item.slug}" has no grade, but the plan gives ${item.grade}`);
    }
    const usage = usageOf(source);
    const hands = item.held === 'both' ? 2 : item.held ? 1 : 0;
    const equipped: any = { ...(source.system.equipped ?? {}), carryType: 'worn', handsHeld: 0 };
    delete equipped.inSlot;
    const at = `item "${item.slug}"`;
    if (hands > 0) {
      equipped.carryType = 'held';
      equipped.handsHeld = hands;
    }
    switch (usage.kind) {
      case 'held':
        if (item.equipped !== hands >= usage.hands) {
          this.problem(
            item.equipped
              ? `${at} is used held in ${usage.hands === 2 ? 'two hands' : 'one hand'}: ` +
                  `equipped needs held "${usage.hands === 2 ? 'both' : 'primary'}"`
              : `${at} held in ${hands === 2 ? 'two hands' : 'one hand'} is equipped: say equipped`
          );
        }
        break;
      case 'implanted':
        if (item.equipped) equipped.carryType = 'implanted';
        break;
      case 'slot':
        if (hands === 0) equipped.inSlot = item.equipped;
        else if (item.equipped) this.problem(`${at} is equipped worn, not held`);
        break;
      case 'install':
        if (item.equipped) {
          this.problem(
            `${at} is an upgrade: it is equipped only installed in an item (list it in that ` +
              "item's upgrades)"
          );
        }
        break;
      default:
        if (item.equipped && hands === 0) {
          this.report.notes.push(
            `${at}: the system counts it as equipped whenever it is carried (no equipped state)`
          );
        }
    }
    source.system.equipped = equipped;
  }

  /** Upgrades go in the item's subitems, installed, as the system's Install Upgrade does. */
  private async installUpgrades(parent: any, item: Sf2eBuildPlanItem): Promise<void> {
    if (!item.upgrades?.length) return;
    if (!['weapon', 'armor', 'shield', 'equipment'].includes(parent.type)) {
      this.problem(`item "${item.slug}" takes no upgrades`);
      return;
    }
    const subitems: any[] = [];
    for (const slug of item.upgrades) {
      const source = await this.resolveSource('item', slug);
      if (!source) continue;
      const usage: string = source.system?.usage?.value ?? '';
      const target = /armor/.test(usage)
        ? 'armor'
        : /weapon|firearm|crossbow|launcher/.test(usage)
          ? 'weapon'
          : null;
      if (usageOf(source).kind !== 'install') {
        this.problem(`item "${slug}" is not an upgrade (usage ${usage || 'none'})`);
        continue;
      }
      if (target && target !== parent.type) {
        this.problem(
          `upgrade "${slug}" is installed in ${target === 'armor' ? 'armor' : 'a weapon'} (${usage}), not in "${item.slug}"`
        );
        continue;
      }
      source._id = randomId();
      source.system.quantity = 1;
      source.system.equipped = {
        carryType: usage.startsWith('attached') ? 'attached' : 'installed',
        handsHeld: 0,
      };
      subitems.push(source);
    }
    parent.system.subitems = [...(parent.system.subitems ?? []), ...subitems];
  }

  /**
   * Create embedded documents and fail unless every one of them was created. Foundry
   * drops a document that fails validation with only a console warning, and the system
   * adds the items GrantItem rules grant to the same result, so each document gets its id
   * here and is looked for by that id.
   */
  private async createChecked(actor: any, docs: any[]): Promise<any[]> {
    for (const doc of docs) doc._id ??= randomId();
    const created =
      ((await actor.createEmbeddedDocuments('Item', docs, {
        render: false,
        keepId: true,
      })) as any[]) || [];
    const byId = new Map(created.map((d: any) => [d.id ?? d._id, d]));
    const out: any[] = [];
    const missing: string[] = [];
    for (const doc of docs) {
      const made = byId.get(doc._id) ?? actor.items?.get?.(doc._id);
      if (made) out.push(made);
      else missing.push(doc.name);
    }
    if (missing.length > 0) {
      throw new Error(
        `Foundry rejected ${missing.length} of ${docs.length} items (${missing.join(', ')}); ` +
          'see the browser console for the validation error'
      );
    }
    return out;
  }

  /** Sources for the features an ABC item grants up to the plan's level. */
  private async grantedFeatures(grants: Record<string, any>, granter: string): Promise<any[]> {
    const features: any[] = [];
    for (const grant of Object.values(grants)) {
      if (typeof grant?.uuid !== 'string') continue;
      const level = typeof grant.level === 'number' ? grant.level : 1;
      if (level > this.plan.level) continue;
      const feature = await this.getSource(grant.uuid);
      if (!feature) {
        this.problem(`${granter} grants ${grant.name ?? grant.uuid}, which cannot be loaded`);
        continue;
      }
      this.grantTargets.add(grant.uuid);
      this.sureGrants.add(grant.uuid);
      if (feature.type === 'feat' && feature.system?.category === 'classfeature') {
        feature.system.level = { ...feature.system.level, value: level };
      }
      features.push(feature);
    }
    return features;
  }

  /**
   * Check the plan and, unless this is a dry run or there is no actor, apply it and report.
   * The same as prepare(), apply() and finish() in turn.
   */
  async build(actor: any): Promise<Sf2eBuildReport> {
    if (actor) this.report.actor = { id: actor.id, name: actor.name };
    await this.prepare();
    if (this.options.dryRun || !actor) return this.report;
    await this.apply(actor);
    return this.finish(actor);
  }

  /**
   * Apply the checked plan to the actor: everything a failed build has to undo. Throws on
   * an incomplete plan (before changing anything) and on any step Foundry rejects.
   */
  async apply(actor: any): Promise<void> {
    const plan = this.plan;
    await this.prepare();
    if (this.report.problems.length > 0) throw new Sf2eIncompletePlanError(this.report.problems);
    const prepared = this.prepared!;

    // 1. Level first: features above the actor's level are not granted. Everything the
    // plan leaves unset goes back to a fresh character's value, so a rebuild keeps nothing
    // of the previous build. Only a new actor gets a player character's token (linked,
    // with vision, friendly, the portrait as its image); an existing one keeps its own.
    const isDefault = (src: string) => !src || /default-icons|mystery-man/.test(src);
    const portrait: string = actor.img ?? '';
    const token = this.options.newActor
      ? {
          'prototypeToken.name': plan.name,
          'prototypeToken.actorLink': true,
          'prototypeToken.sight.enabled': true,
          'prototypeToken.disposition': 1,
          ...(isDefault(actor.prototypeToken?.texture?.src ?? '') && !isDefault(portrait)
            ? { 'prototypeToken.texture.src': portrait }
            : {}),
        }
      : {};
    await actor.update(
      {
        name: plan.name,
        ...token,
        'system.details.level.value': plan.level,
        'system.details.xp.value': plan.xp ?? 0,
        'system.build.attributes.manual': false,
        'system.build.attributes.boosts': prepared.levelBoosts,
      },
      { render: false }
    );

    // 2. Ancestry, heritage, background, class.
    for (const abc of prepared.abc) await this.createAbc(actor, abc);

    // 3. Skill training, before feats: some feats only accept a trained skill (Assurance).
    const skillUpdate: Record<string, number> = {};
    for (const [skill, rank] of Object.entries(prepared.skillRanks)) {
      skillUpdate[`system.skills.${skill}.rank`] = rank;
    }
    if (Object.keys(skillUpdate).length > 0) await actor.update(skillUpdate, { render: false });

    // 4. Feats one at a time, each checked against what the actor really has: a feat it
    // already has as often as the feat can be taken (granted by a feature or by a feat
    // before it) is not added again.
    for (const source of prepared.feats) {
      const uuid = source._stats.compendiumSource;
      const max = source.system.maxTakable === null ? Infinity : (source.system.maxTakable ?? 1);
      const taken = Array.from(actor.items as any[]).filter(
        i => i.sourceId === uuid || i._stats?.compendiumSource === uuid
      ).length;
      if (taken >= max) {
        // A conditional grant applied after all: the planned copy would have filled a slot.
        if (source.system.location) {
          throw new Error(
            `${source.name} was granted by another item, so the feat slot ` +
              `${source.system.location} would stay empty; list it without a group and fill ` +
              'the slot with another feat'
          );
        }
        this.report.notes.push(`${source.name}: the character already has it, not added again`);
        continue;
      }
      await this.createChecked(actor, [source]);
    }

    // 5. Lores.
    const lores = Object.entries(plan.loreSteps).map(([name, steps]) => ({
      type: 'lore',
      name,
      system: { proficient: { value: Math.min(4, steps) } },
    }));
    if (lores.length > 0) await this.createChecked(actor, lores);

    // 6. Spellcasting entries, then their spells.
    const entryIds = new Map<string, any>();
    for (const [key, def] of Object.entries(plan.spellcasting ?? {})) {
      const system: Record<string, unknown> = {
        ability: { value: def.attribute },
        tradition: { value: def.tradition },
        prepared: { value: def.type },
        proficiency: { value: def.proficiency ?? 1 },
      };
      if (def.slots) {
        system.slots = Object.fromEntries(
          Object.entries(def.slots).map(([rank, n]) => [`slot${rank}`, { max: n, value: n }])
        );
      }
      const [entry] = await this.createChecked(actor, [
        { type: 'spellcastingEntry', name: def.name, system },
      ]);
      entryIds.set(key, entry);
    }
    const spellSources = prepared.spells.map(({ plan: spell, source }) => {
      source.system.location = { value: entryIds.get(spell.entry).id };
      if (spell.rank > (source.system.level?.value ?? 1)) {
        source.system.location.heightenedLevel = spell.rank;
      }
      if (spell.signature) source.system.location.signature = true;
      return source;
    });
    const createdSpells =
      spellSources.length > 0 ? await this.createChecked(actor, spellSources) : [];
    // A prepared entry's slots, filled with the spells the plan prepares in them.
    for (const [key, def] of Object.entries(plan.spellcasting ?? {})) {
      if (def.type !== 'prepared' || !def.prepared) continue;
      const idOf = (slug: string) =>
        createdSpells[prepared.spells.findIndex(s => s.plan.entry === key && s.plan.slug === slug)]
          .id;
      const update: Record<string, unknown> = {};
      for (const [rank, slugs] of Object.entries(def.prepared)) {
        update[`system.slots.slot${rank}.prepared`] = slugs.map(slug => ({
          id: idOf(slug),
          expended: false,
        }));
      }
      await entryIds.get(key).update(update, { render: false });
    }

    // 7. Equipment.
    if (prepared.items.length > 0) await this.createChecked(actor, prepared.items);
    if (plan.customItems?.length) {
      const custom = plan.customItems.map(c => ({
        name: c.name,
        type: c.type,
        system: {
          quantity: c.quantity ?? 1,
          ...(c.description
            ? { description: { value: `<p>${escapeHtml(c.description)}</p>` } }
            : {}),
        },
      }));
      await this.createChecked(actor, custom);
      this.report.notes.push(
        `Added ${custom.length} item(s) not from a compendium: ${custom.map(c => c.name).join(', ')}`
      );
    }
    if (plan.credits || plan.upb) {
      await actor.inventory.addCurrency({ credits: plan.credits ?? 0, upb: plan.upb ?? 0 });
    }
  }

  /**
   * After a successful apply(): set the current values and report the actor's statistics.
   * The character is complete by then, so nothing here throws: a failure is a note, and
   * the build stands.
   */
  async finish(actor: any): Promise<Sf2eBuildReport> {
    const plan = this.plan;
    this.report.actor = { id: actor.id, name: actor.name };
    // 8. Current values last, once maxima are known; unset ones as on a fresh character.
    try {
      const hpMax = actor.system?.attributes?.hp?.max;
      const current: Record<string, unknown> = {
        'system.resources.heroPoints.value': plan.heroPoints ?? 1,
        'system.resources.focus.value': plan.focusCurrent ?? 0,
      };
      if (typeof hpMax === 'number') {
        current['system.attributes.hp.value'] = Math.min(plan.hpCurrent ?? hpMax, hpMax);
      }
      await actor.update(current);
    } catch (error) {
      this.report.notes.push(
        `The character is built, but setting its current HP, Hero Points and Focus Points ` +
          `failed (${errorText(error)}); set them on the sheet.`
      );
    }
    try {
      this.report.stats = this.collectStats(actor);
    } catch (error) {
      this.report.notes.push(
        `The character is built, but its statistics could not be read for this report ` +
          `(${errorText(error)}); check them on the sheet.`
      );
    }
    return this.report;
  }

  /** Create an ancestry/heritage/background/class item and its granted features. */
  private async createAbc(actor: any, abc: PreparedAbc): Promise<void> {
    const [created] = await this.createChecked(actor, [abc.source]);
    if (Object.keys(abc.grants).length > 0) {
      await created.update({ 'system.items': abc.grants }, { render: false });
    }
    for (const feature of abc.features) {
      if (feature.type === 'feat') feature.system.location = created.id;
    }
    if (abc.features.length > 0) await this.createChecked(actor, abc.features);
  }

  private collectStats(actor: any): Record<string, unknown> {
    const num = (v: any) => (typeof v === 'number' ? v : null);
    const skills: Record<string, number | null> = {};
    for (const [key, stat] of Object.entries<any>(actor.skills ?? {})) {
      if (stat?.rank > 0 || stat?.lore) skills[stat.label ?? key] = num(stat.mod);
    }
    const spellcasting = Array.from(actor.itemTypes?.spellcastingEntry ?? []).map((e: any) => ({
      name: e.name,
      dc: num(e.statistic?.dc?.value),
      attack: num(e.statistic?.mod),
    }));
    const attributes: Record<string, number | null> = {};
    for (const key of ATTRIBUTE_KEYS) attributes[key] = num(actor.system?.abilities?.[key]?.mod);
    return {
      level: actor.level,
      attributes,
      ac: num(actor.armorClass?.value ?? actor.system?.attributes?.ac?.value),
      hp: {
        value: num(actor.system?.attributes?.hp?.value),
        max: num(actor.system?.attributes?.hp?.max),
      },
      saves: {
        fortitude: num(actor.saves?.fortitude?.mod),
        reflex: num(actor.saves?.reflex?.mod),
        will: num(actor.saves?.will?.mod),
      },
      perception: num(actor.perception?.mod),
      speed: num(
        actor.system?.movement?.speeds?.land?.value ?? actor.system?.attributes?.speed?.value
      ),
      classDC: num(actor.classDC?.dc?.value),
      skills,
      spellcasting,
    };
  }
}

/**
 * Starfinder 2e (sf2e system) character exporter: the reverse of the character builder.
 *
 * Reads an existing character actor and writes the build plan that rebuilds it with
 * sf2e-build-character (see sf2e-character-builder.ts for the format). It only reads: no
 * document is created, changed or opened.
 *
 * Every plan field comes from the actor's source data and its items, in the builder's own
 * terms:
 *
 * - ABC: the slugs of the ancestry, heritage, background and class items' compendium
 *   sources; keyAttribute from the class item when the class offers more than one.
 * - boosts: the picks in the ancestry's and background's free slots (or the alternate
 *   ancestry boosts), ordered so the builder assigns them to the same slots again, the
 *   chosen ancestry flaws, and system.build.attributes.boosts for every boost level up
 *   to the character's.
 * - skillSteps and loreSteps: the source ranks (not the values the rules derive), and
 *   the lore items.
 * - feats: every feat that is neither a feature of an ABC item nor granted by another
 *   item (the builder recreates those), with group and level from its slot (or
 *   level.taken for a bonus feat). A feat slot of the class up to the level that holds no
 *   feat (a level-up the player has not finished) goes in openSlots, with a warning.
 * - spellcasting and spells: the entries (proficiency, slots, the spells prepared in a
 *   prepared entry's slots) and the spells in them (rank, signature); granted entries
 *   and spells are left out. The plan's entry keys are not kept on the actor: the
 *   export keys an entry by its type, or by its name when two share a type.
 * - items: physical items with a compendium source, with quantity, equipped (the system's
 *   equipped state for the item's usage), held (hands), grade and the upgrades installed
 *   in them; customItems for plain items without a source.
 * - choices: the answers of every item the builder answers questions for (the ChoiceSet
 *   rules' `selection` in the source), keyed by the item's slug and the question's flag,
 *   with item UUIDs turned into slugs.
 * - credits (the credstick is currency, not an item), upb, xp, hero points (null for 1),
 *   current HP (null when full) and focus points (null for 0): null is what the builder
 *   sets for an unset value.
 *
 * Whatever the plan cannot express (an item edited after it was created, an effect, a
 * manual attribute override, homebrew that is not a plain item, ...) is listed in
 * `warnings`, so nothing is lost silently.
 */

import {
  ANSWER_DEPTH,
  BOOST_LEVELS,
  FEAT_GROUPS,
  KIND_TYPES,
  featSlots,
  NON_PHYSICAL_TYPES,
  Sf2eCharacterBuilder,
  choiceFlag,
  deepEqual,
  dromedary,
  indexItemPacks,
  isUuid,
  itemSlug,
  sluggify,
  usageOf,
  type IndexEntry,
  type Sf2eBuildPlan,
  type Sf2eBuildPlanFeat,
  type Sf2eBuildPlanOpenSlot,
  type Sf2eBuildPlanItem,
  type Sf2eBuildPlanSpell,
  type Sf2eBuildPlanSpellcasting,
  type Sf2eBuildPlanCustomItem,
  type Sf2eChoiceAnswer,
} from './sf2e-character-builder.js';

export interface Sf2eExportResult {
  actor: { id: string; name: string };
  plan: Sf2eBuildPlan;
  /** What the plan cannot express: it would be missing or different after a rebuild. */
  warnings: string[];
  /** The builder's own plan check (its dry run) on the exported plan. */
  check?: { ok: boolean; problems: string[]; notes: string[] };
}

const ABC_TYPES = ['ancestry', 'heritage', 'background', 'class'] as const;
const ATTRIBUTES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const TRADITIONS = ['arcane', 'divine', 'occult', 'primal'];
const CASTING_TYPES = ['prepared', 'spontaneous', 'innate', 'focus'];
const GRADES = ['commercial', 'tactical', 'advanced', 'superior', 'elite', 'ultimate', 'paragon'];
const CUSTOM_TYPES = ['equipment', 'consumable', 'treasure'];

function clone<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

/** The slots a free boost can go in, in the order the builder's assignBoosts fills them. */
function openSlots(slots: any): [string, any][] {
  return Object.entries<any>(slots ?? {})
    .filter(([, slot]) => (slot?.value?.length ?? 0) > 1)
    .sort(([, a], [, b]) => a.value.length - b.value.length);
}

/**
 * Text of a description: the builder writes a custom item's description as one escaped
 * paragraph, which comes back unchanged; other markup is reduced to text.
 */
export function descriptionText(html: string): { text: string; lossy: boolean } {
  const unescape = (s: string) =>
    s
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  const single = /^\s*<p>([^<]*)<\/p>\s*$/.exec(html);
  if (single) return { text: unescape(single[1]).trim(), lossy: false };
  if (!/[<]/.test(html)) return { text: unescape(html).trim(), lossy: false };
  const text = unescape(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
      .replace(/<[^>]*>/g, '')
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, lossy: true };
}

/**
 * Rules as they come from the compendium, without what the system and the build write
 * on them: a ChoiceSet's selection (exported as an answer), a GrantItem's
 * preselectChoices, the `flag` the system adds to any rule whose compendium rule has
 * none (ChoiceSet, GrantItem), and a SpecialResource's current `value` (its pool,
 * reported on its own).
 */
export function comparableRules(rules: any[] | undefined, docRules: any[] = []): string {
  return JSON.stringify(
    (rules ?? []).map((rule, i) => {
      if (!rule || typeof rule !== 'object') return rule;
      const rest = { ...rule };
      const doc = docRules[i] ?? {};
      delete rest.selection;
      delete rest.preselectChoices;
      if (doc.flag === undefined) delete rest.flag;
      if (rest.key === 'SpecialResource' && doc.value === undefined) delete rest.value;
      return rest;
    })
  );
}

/**
 * HTML as Foundry may write it back: void elements with or without a closing slash
 * (`<hr>` / `<hr />`), and whitespace between and inside tags, do not count as changes.
 */
export function comparableHtml(html: unknown): string {
  return String(html ?? '')
    .replace(/\s*\/>/g, '>')
    .replace(/>\s+</g, '><')
    .replace(/\s+/g, ' ')
    .trim();
}

export class Sf2eCharacterExporter {
  private index: Map<string, IndexEntry[]> | null = null;
  private byUuid = new Map<string, IndexEntry>();
  private docs = new Map<string, any>();
  private warnings: string[] = [];
  private systemId = 'sf2e';
  private items: any[] = [];
  private byId = new Map<string, any>();
  private abcIds = new Set<string>();
  private abcGrantUuids = new Set<string>();

  constructor(private actor: any) {}

  private warn(message: string): void {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  /** The same index the builder resolves slugs with: every Item pack of the system. */
  private async buildIndex(): Promise<Map<string, IndexEntry[]>> {
    if (this.index) return this.index;
    const { bySlug, byUuid } = await indexItemPacks();
    this.index = bySlug;
    this.byUuid = byUuid;
    return bySlug;
  }

  private async doc(uuid: string): Promise<any> {
    if (this.docs.has(uuid)) return this.docs.get(uuid);
    let source: any = null;
    try {
      const doc = await (globalThis as any).fromUuid(uuid);
      source = doc ? doc.toObject() : null;
    } catch {
      source = null;
    }
    this.docs.set(uuid, source);
    return source;
  }

  /** The compendium document an item was created from, if it says so. */
  private sourceUuid(item: any): string | null {
    const uuid = item?._stats?.compendiumSource ?? item?.flags?.core?.sourceId ?? null;
    return typeof uuid === 'string' && uuid.startsWith('Compendium.') ? uuid : null;
  }

  private flagsOf(item: any): Record<string, any> {
    const flags = item?.flags ?? {};
    return { ...(flags.pf2e ?? {}), ...(flags.sf2e ?? {}), ...(flags[this.systemId] ?? {}) };
  }

  /** The item that granted this one, if it is still on the actor. */
  private granter(item: any): any {
    const id = this.flagsOf(item).grantedBy?.id;
    return typeof id === 'string' ? (this.byId.get(id) ?? null) : null;
  }

  private isGranted(item: any): boolean {
    const id = this.flagsOf(item).grantedBy?.id;
    if (typeof id !== 'string') return false;
    if (this.byId.has(id)) return true;
    this.warn(
      `${item.name}: granted by an item that is no longer on the character; exported as if ` +
        'it had been added by hand'
    );
    return false;
  }

  /** A feature the ancestry, heritage, background or class grants through its own list. */
  private isAbcFeature(item: any): boolean {
    if (item.type !== 'feat') return false;
    if (this.abcIds.has(item.system?.location)) return true;
    const uuid = this.sourceUuid(item);
    return uuid !== null && this.abcGrantUuids.has(uuid);
  }

  /**
   * How deep the builder would meet this item: 0 for what the plan names (and ABC
   * features), one more for each GrantItem rule in between.
   */
  private depth(item: any, seen = new Set<string>()): number {
    if (this.isAbcFeature(item)) return 0;
    const granter = this.granter(item);
    if (!granter || seen.has(item._id)) return 0;
    seen.add(item._id);
    return this.depth(granter, seen) + 1;
  }

  /** The plan slug of a compendium document, checked to resolve back to that document. */
  private async slugOf(uuid: string, kind: string, name: string): Promise<string | null> {
    const index = await this.buildIndex();
    let slug = this.byUuid.get(uuid)?.slug ?? null;
    if (!slug) {
      const doc = await this.doc(uuid);
      if (!doc) {
        this.warn(`${name}: its compendium source ${uuid} cannot be found; it is not exported`);
        return null;
      }
      slug = itemSlug(doc);
    }
    const first = (index.get(slug) ?? []).find(e => KIND_TYPES[kind](e.type));
    if (!first) {
      this.warn(
        `${name}: its compendium source ${uuid} is not in an indexed compendium, so the ` +
          `slug "${slug}" will not resolve in a rebuild`
      );
    } else if (first.uuid !== uuid) {
      this.warn(
        `${name}: the slug "${slug}" resolves to ${first.name} (${first.uuid}) first, not to ` +
          `its own source ${uuid}; a rebuild uses the first`
      );
    }
    return slug;
  }

  /** Warn when an item differs from its compendium source in what a rebuild would reset. */
  private async checkEdited(item: any): Promise<void> {
    const uuid = this.sourceUuid(item);
    if (!uuid) return;
    const doc = await this.doc(uuid);
    if (!doc) return;
    const renamedByChoice =
      typeof item.name === 'string' &&
      item.name.startsWith(`${doc.name} (`) &&
      (item.system?.rules ?? []).some((r: any) => r?.key === 'ChoiceSet' && r.adjustName !== false);
    const changes: string[] = [];
    if (item.name !== doc.name && !renamedByChoice) changes.push(`renamed from "${doc.name}"`);
    if ((item.system?.slug ?? null) !== (doc.system?.slug ?? null)) changes.push('slug changed');
    if (
      comparableHtml(item.system?.description?.value) !==
      comparableHtml(doc.system?.description?.value)
    ) {
      changes.push('description changed');
    }
    if (
      comparableRules(item.system?.rules, doc.system?.rules) !==
      comparableRules(doc.system?.rules, doc.system?.rules)
    ) {
      changes.push('rules changed');
    }
    this.checkSpecialResources(item, doc);
    if (changes.length > 0) {
      this.warn(
        `${item.name} (${item.type}): edited after it was created (${changes.join(', ')}); a ` +
          'rebuild creates it as the compendium has it'
      );
    }
  }

  /**
   * A SpecialResource rule keeps the pool's current value on the rule; the plan has no
   * field for it and a rebuild starts the pool full, so a pool below its maximum is
   * reported.
   */
  private checkSpecialResources(item: any, doc: any): void {
    (item.system?.rules ?? []).forEach((rule: any, i: number) => {
      if (rule?.key !== 'SpecialResource' || typeof rule.value !== 'number') return;
      if (doc?.system?.rules?.[i]?.value !== undefined) return;
      // The prepared pool is under the rule's slug, or the item's, in camel case
      // (system.resources.vitalityNetwork); the rule's max may be a formula.
      const resources = this.actor.system?.resources ?? {};
      const keys = [rule.slug, itemSlug(item)]
        .filter((k): k is string => typeof k === 'string' && k !== '')
        .flatMap(k => [dromedary(k), k]);
      const prepared = keys.map(k => resources[k]).find(r => r && typeof r === 'object') ?? {};
      const ruleMax = typeof rule.max === 'number' ? rule.max : Number(rule.max);
      const max = Number.isFinite(ruleMax) ? ruleMax : Number(prepared.max);
      const label = rule.label && !String(rule.label).includes('.') ? rule.label : item.name;
      if (Number.isFinite(max) && rule.value >= max) return;
      this.warn(
        `The current ${label} pool ${rule.value}` +
          `${Number.isFinite(max) ? ` of ${max}` : ''} is not in the plan; a rebuild starts ` +
          'it at its maximum'
      );
    });
  }

  async export(): Promise<Sf2eExportResult> {
    const actor = this.actor;
    this.systemId = (game as any).system?.id ?? 'sf2e';
    const source = actor.toObject();
    this.items = Array.isArray(source.items) ? source.items : [];
    for (const item of this.items) this.byId.set(item._id, item);
    await this.buildIndex();
    const system = source.system ?? {};
    const level = this.level(system.details?.level?.value);

    // Ancestry, heritage, background, class.
    const abc: Record<string, any> = {};
    const abcSlugs: Record<string, string | null> = {};
    for (const kind of ABC_TYPES) {
      const found = this.items.filter(i => i.type === kind);
      if (found.length > 1) {
        this.warn(
          `${found.length} ${kind} items (${found.map(i => i.name).join(', ')}); only ` +
            `${found[0].name} is exported`
        );
      }
      const item = found[0] ?? null;
      abc[kind] = item;
      abcSlugs[kind] = null;
      if (!item) continue;
      this.abcIds.add(item._id);
      for (const grant of Object.values<any>(item.system?.items ?? {})) {
        if (typeof grant?.uuid === 'string') this.abcGrantUuids.add(grant.uuid);
      }
      const uuid = this.sourceUuid(item);
      if (!uuid) {
        this.warn(`${kind} ${item.name} has no compendium source: the plan cannot name it`);
        continue;
      }
      abcSlugs[kind] = await this.slugOf(uuid, kind, item.name);
    }

    const openSlots = this.openFeatSlots(abc.class, level);
    const plan: Sf2eBuildPlan = {
      name: this.name(actor.name ?? source.name),
      level,
      xp: typeof system.details?.xp?.value === 'number' ? system.details.xp.value : null,
      heroPoints: this.resource('hero points', system.resources?.heroPoints?.value, 1),
      hpCurrent: this.hpCurrent(),
      focusCurrent: this.resource('focus points', system.resources?.focus?.value, 0),
      ...this.currency(),
      ancestry: abcSlugs.ancestry,
      heritage: abcSlugs.heritage,
      background: abcSlugs.background,
      class: abcSlugs.class,
      choices: {},
      boosts: this.boosts(abc.ancestry, abc.background, system, level),
      skillSteps: this.skillSteps(system),
      loreSteps: this.loreSteps(),
      feats: await this.feats(),
      ...(openSlots.length > 0 ? { openSlots } : {}),
      spellcasting: {},
      spells: [],
      items: [],
      customItems: [],
    };
    const keyAttribute = this.keyAttribute(abc.class);
    if (keyAttribute !== undefined) plan.keyAttribute = keyAttribute;
    const { spellcasting, spells } = await this.spellcasting();
    plan.spellcasting = spellcasting;
    plan.spells = spells;
    const { items, customItems } = await this.equipment();
    plan.items = items;
    plan.customItems = customItems;

    const exported = new Set<any>(this.exportedItems);
    plan.choices = await this.choices(exported);
    for (const item of this.items) await this.checkEdited(item);
    this.otherItems(exported);
    this.actorWarnings(source);

    const result: Sf2eExportResult = {
      actor: { id: actor.id, name: actor.name },
      plan,
      warnings: this.warnings,
    };
    return result;
  }

  /** Items the plan names directly (ABC items and features, feats, spells, items...). */
  private exportedItems: any[] = [];

  /**
   * A current value, or null where it is what the builder sets for null (hero points 1,
   * focus points 0), so a plan that left it unset exports unset again. The plan holds at
   * most 3 (the rules' maximum for both); more is exported as 3, with a warning.
   */
  private resource(label: string, value: unknown, builderDefault: number): number | null {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
    if (value > 3) {
      this.warn(`The character has ${value} ${label}; the plan holds at most 3, so it says 3`);
      return 3;
    }
    return value === builderDefault ? null : value;
  }

  /** The level, 1 to 20 as the plan needs it; anything else is clamped, with a warning. */
  private level(value: unknown): number {
    const level = Math.trunc(Number(value ?? 1));
    if (Number.isFinite(level) && level >= 1 && level <= 20) return level;
    const clamped = Number.isFinite(level) && level > 20 ? 20 : 1;
    this.warn(
      `The character is level ${String(value)}; a plan is level 1 to 20, so it says ${clamped}`
    );
    return clamped;
  }

  /** The plan needs a name: an unnamed character is exported under its id. */
  private name(value: unknown): string {
    if (typeof value === 'string' && value.trim()) return value;
    const name = `Character ${this.actor.id}`;
    this.warn(`The character has no name; the plan calls it "${name}"`);
    return name;
  }

  /** Current HP, or null for full HP (the builder's default). */
  private hpCurrent(): number | null {
    const hp = this.actor.system?.attributes?.hp ?? {};
    const value = hp.value;
    if (typeof value !== 'number') return null;
    if (typeof hp.max === 'number' && value >= hp.max) return null;
    return Math.max(0, Math.trunc(value));
  }

  /** Credits and UPBs: the system's currency, or currency items when that is not there. */
  private currency(): { credits: number | null; upb: number | null } {
    const read = (c: any) =>
      c && (typeof c.credits === 'number' || typeof c.upb === 'number')
        ? { credits: Math.trunc(c.credits ?? 0), upb: Math.trunc(c.upb ?? 0) }
        : null;
    const found = read(this.actor.inventory?.currency) ?? read(this.actor.currency);
    if (found) return found;
    const currencyItems = this.items.filter(
      i => this.isCurrency(i) && ['credits', 'upb'].includes(itemSlug(i))
    );
    if (currencyItems.length > 0) {
      const sum = (slug: string) =>
        currencyItems
          .filter(i => itemSlug(i) === slug)
          .reduce((n, i) => n + Number(i.system?.quantity ?? 0), 0);
      return { credits: sum('credits'), upb: sum('upb') };
    }
    this.warn("The character's credits could not be read; the plan has none");
    return { credits: null, upb: null };
  }

  private isCurrency(item: any): boolean {
    if (item.type !== 'treasure') return false;
    const category = item.system?.category;
    // sf2e keeps credits on a credstick (category "credstick"); the builder's addCurrency
    // makes the character's own, so it is currency, not an item of the plan.
    return (
      ['currency', 'coin', 'credstick'].includes(category) ||
      ['credits', 'upb', 'credstick'].includes(itemSlug(item))
    );
  }

  private keyAttribute(cls: any): string | null | undefined {
    const keyAbility = cls?.system?.keyAbility;
    const options: string[] = keyAbility?.value ?? [];
    if (options.length <= 1) return undefined;
    const selected = keyAbility?.selected;
    if (typeof selected === 'string' && options.includes(selected)) return selected;
    this.warn(`${cls.name} has no key attribute selected (one of ${options.join(', ')})`);
    return null;
  }

  /** The picks in an item's free boost slots, in the order assignBoosts fills them. */
  private slotPicks(item: any, label: string): string[] {
    const picks: string[] = [];
    for (const [, slot] of openSlots(item?.system?.boosts)) {
      if (typeof slot.selected === 'string' && slot.value.includes(slot.selected)) {
        picks.push(slot.selected);
      } else {
        this.warn(
          `${label} ${item.name}: a free boost (${slot.value.join(', ')}) has no pick; the ` +
            'plan check will ask for it'
        );
      }
    }
    return picks;
  }

  private boosts(ancestry: any, background: any, system: any, level: number) {
    const boosts: Sf2eBuildPlan['boosts'] = { ancestry: [], background: [], levels: {} };
    const alternate = ancestry?.system?.alternateAncestryBoosts;
    if (Array.isArray(alternate) && alternate.length > 0) {
      boosts.ancestry = [...alternate];
      boosts.alternateAncestry = true;
    } else if (ancestry) {
      boosts.ancestry = this.slotPicks(ancestry, 'Ancestry');
      // A flaw the player chooses, one per such flaw, in the order the builder fills them.
      const flaws: string[] = [];
      for (const slot of Object.values<any>(ancestry.system?.flaws ?? {})) {
        if ((slot?.value ?? []).length <= 1) continue;
        if (typeof slot.selected === 'string' && slot.value.includes(slot.selected)) {
          flaws.push(slot.selected);
        } else {
          this.warn(
            `Ancestry ${ancestry.name}: a flaw to choose (${slot.value.join(', ')}) has no pick; ` +
              'the plan check will ask for it'
          );
        }
      }
      if (flaws.length > 0) boosts.flaws = flaws;
    }
    if (background) boosts.background = this.slotPicks(background, 'Background');

    const build = system.build?.attributes ?? {};
    if (build.manual) {
      this.warn(
        'The attributes are entered manually (manual attribute mode); the plan has the boosts ' +
          'and a rebuild computes the attributes from them'
      );
    }
    for (const lvl of BOOST_LEVELS) {
      const picks: string[] = Array.isArray(build.boosts?.[lvl]) ? build.boosts[lvl] : [];
      if (Number(lvl) <= level) boosts.levels[lvl] = [...picks];
      else if (picks.length > 0) {
        this.warn(
          `Boosts at level ${lvl} (${picks.join(', ')}) are above the character's level ${level} ` +
            'and are not exported'
        );
      }
    }
    return boosts;
  }

  private skillSteps(system: any): Record<string, number> {
    const steps: Record<string, number> = {};
    for (const [key, stat] of Object.entries<any>(system.skills ?? {})) {
      const rank = Number(stat?.rank ?? 0);
      if (!rank) continue;
      if (!/^[a-z][a-z-]*$/.test(key) || !Number.isInteger(rank) || rank < 0 || rank > 4) {
        this.warn(`Skill "${key}" with rank ${stat?.rank} cannot be expressed in the plan`);
        continue;
      }
      steps[key] = rank;
    }
    return steps;
  }

  private loreSteps(): Record<string, number> {
    const steps: Record<string, number> = {};
    for (const item of this.items.filter(i => i.type === 'lore')) {
      if (this.isGranted(item)) continue;
      const rank = Number(item.system?.proficient?.value ?? 0);
      if (item.name in steps) {
        this.warn(`Two lores named "${item.name}"; only one is exported`);
        continue;
      }
      steps[item.name] = Math.max(0, Math.min(4, Math.trunc(rank)));
      this.exportedItems.push(item);
    }
    return steps;
  }

  private async feats(): Promise<Sf2eBuildPlanFeat[]> {
    const feats: Sf2eBuildPlanFeat[] = [];
    for (const item of this.items.filter(i => i.type === 'feat')) {
      if (this.isAbcFeature(item)) {
        this.exportedItems.push(item);
        continue;
      }
      if (this.isGranted(item)) continue;
      const uuid = this.sourceUuid(item);
      if (!uuid) {
        this.warn(`Feat ${item.name} has no compendium source (homebrew); it is not exported`);
        continue;
      }
      const slug = await this.slugOf(uuid, 'feat', item.name);
      if (!slug) continue;
      const location: unknown = item.system?.location;
      const slot = typeof location === 'string' ? /^([a-z]+)-(\d+)$/.exec(location) : null;
      let feat: Sf2eBuildPlanFeat;
      if (slot && FEAT_GROUPS.includes(slot[1]) && Number(slot[2]) >= 1 && Number(slot[2]) <= 20) {
        feat = { slug, group: slot[1], level: Number(slot[2]) };
      } else {
        const taken = item.system?.level?.taken;
        feat = {
          slug,
          group: null,
          level: Number.isInteger(taken) && taken >= 1 && taken <= 20 ? taken : null,
        };
        if (typeof location === 'string' && location !== '' && !this.byId.has(location)) {
          this.warn(
            `Feat ${item.name} is in the slot "${location}", which the plan cannot express; ` +
              'it is exported without a slot'
          );
        }
      }
      feats.push(feat);
      this.exportedItems.push(item);
    }
    return feats;
  }

  /**
   * The class's feat slots up to the level that hold no feat: on the actor, as in Foundry,
   * an empty slot is just no feat item with that location. Any feat there counts, granted
   * or not, since the slot is then not empty on the sheet.
   */
  private openFeatSlots(classItem: any, level: number): Sf2eBuildPlanOpenSlot[] {
    if (!classItem) return [];
    const filled = new Set(this.items.filter(i => i.type === 'feat').map(i => i.system?.location));
    const open: Sf2eBuildPlanOpenSlot[] = [];
    for (const [key, slot] of featSlots(classItem, level)) {
      if (filled.has(key)) continue;
      open.push({ group: slot.group, level: slot.level });
      this.warn(
        `The ${slot.group} feat slot at level ${slot.level} is empty; the plan leaves it open ` +
          '(openSlots) for the player to choose'
      );
    }
    return open;
  }

  private async spellcasting(): Promise<{
    spellcasting: Record<string, Sf2eBuildPlanSpellcasting>;
    spells: Sf2eBuildPlanSpell[];
  }> {
    const spellcasting: Record<string, Sf2eBuildPlanSpellcasting> = {};
    const keys = new Map<string, string>();
    const entryItems = new Map<string, any>();
    const grantedEntries = new Set<string>();
    const entries: any[] = [];
    for (const entry of this.items.filter(i => i.type === 'spellcastingEntry')) {
      if (this.isGranted(entry)) {
        grantedEntries.add(entry._id);
        continue;
      }
      const s = entry.system ?? {};
      const def = {
        name: entry.name,
        tradition: s.tradition?.value,
        type: s.prepared?.value,
        attribute: s.ability?.value,
      };
      if (
        !TRADITIONS.includes(def.tradition) ||
        !CASTING_TYPES.includes(def.type) ||
        !ATTRIBUTES.includes(def.attribute)
      ) {
        this.warn(
          `Spellcasting entry ${entry.name} (${def.tradition ?? 'no tradition'}, ` +
            `${def.type ?? 'no type'}, ${def.attribute ?? 'no attribute'}) cannot be expressed ` +
            'in the plan; it and its spells are not exported'
        );
        continue;
      }
      entries.push({ entry, def });
    }
    const typeCount = new Map<string, number>();
    for (const { def } of entries) typeCount.set(def.type, (typeCount.get(def.type) ?? 0) + 1);
    for (const { entry, def } of entries) {
      let key = typeCount.get(def.type) === 1 ? def.type : sluggify(entry.name) || 'entry';
      for (let n = 2; key in spellcasting; n++) key = `${key.replace(/-\d+$/, '')}-${n}`;
      const out: Sf2eBuildPlanSpellcasting = { ...def };
      const proficiency = entry.system?.proficiency?.value;
      if (Number.isInteger(proficiency) && proficiency >= 1 && proficiency <= 4) {
        out.proficiency = proficiency;
      } else {
        out.proficiency = 1;
        if (proficiency !== undefined && proficiency !== null && proficiency !== 0) {
          this.warn(`${entry.name}: proficiency ${proficiency} is exported as 1 (trained)`);
        }
      }
      const slots: Record<string, number> = {};
      let used = false;
      for (const [name, slot] of Object.entries<any>(entry.system?.slots ?? {})) {
        const m = /^slot(\d+)$/.exec(name);
        if (!m) continue;
        const rank = Number(m[1]);
        const max = Number(slot?.max ?? 0);
        if (rank > 10 || !(max > 0)) continue;
        slots[String(rank)] = Math.trunc(max);
        if (typeof slot.value === 'number' && slot.value !== max && def.type !== 'prepared') {
          used = true;
        }
      }
      if (Object.keys(slots).length > 0) out.slots = slots;
      if (used) {
        this.warn(`${entry.name}: spent spell slots are not in the plan; a rebuild has them full`);
      }
      spellcasting[key] = out;
      keys.set(entry._id, key);
      entryItems.set(key, entry);
      this.exportedItems.push(entry);
    }

    const spells: Sf2eBuildPlanSpell[] = [];
    const spellSlugs = new Map<string, { slug: string; entry: string }>();
    for (const item of this.items.filter(i => i.type === 'spell')) {
      if (this.isGranted(item)) continue;
      const entryId = item.system?.location?.value;
      const key = keys.get(entryId);
      if (!key) {
        if (!grantedEntries.has(entryId) && !this.byId.has(entryId)) {
          this.warn(`Spell ${item.name} is in no spellcasting entry; it is not exported`);
        } else if (grantedEntries.has(entryId)) {
          this.warn(
            `Spell ${item.name} was added to a spellcasting entry another item grants; the plan ` +
              'cannot put it there, so it is not exported'
          );
        }
        continue;
      }
      const uuid = this.sourceUuid(item);
      if (!uuid) {
        this.warn(`Spell ${item.name} has no compendium source (homebrew); it is not exported`);
        continue;
      }
      const slug = await this.slugOf(uuid, 'spell', item.name);
      if (!slug) continue;
      const heightened = item.system?.location?.heightenedLevel;
      const cantrip = (item.system?.traits?.value ?? []).includes('cantrip');
      const rank =
        typeof heightened === 'number'
          ? heightened
          : cantrip
            ? 0
            : Number(item.system?.level?.value ?? 1);
      const spell: Sf2eBuildPlanSpell = { slug, rank, entry: key };
      if (item.system?.location?.signature === true) spell.signature = true;
      spells.push(spell);
      spellSlugs.set(item._id, { slug, entry: key });
      this.exportedItems.push(item);
    }

    // A prepared entry's slots: the spells prepared in them, by slug.
    for (const [key, entry] of entryItems) {
      const def = spellcasting[key];
      const prepared: Record<string, string[]> = {};
      let any = false;
      let spent = false;
      for (const [name, slot] of Object.entries<any>(entry.system?.slots ?? {})) {
        const m = /^slot(\d+)$/.exec(name);
        if (!m) continue;
        const list: any[] = Array.isArray(slot?.prepared)
          ? slot.prepared
          : Object.values(slot?.prepared ?? {});
        const slugs: string[] = [];
        for (const p of list) {
          if (!p?.id) continue;
          any = true;
          if (p.expended) spent = true;
          const known = spellSlugs.get(p.id);
          if (known?.entry === key) slugs.push(known.slug);
          else {
            this.warn(
              `${entry.name}: a spell prepared at rank ${m[1]} (${this.byId.get(p.id)?.name ?? p.id}) ` +
                "is not one of the entry's exported spells; it is not prepared in the plan"
            );
          }
        }
        if (slugs.length > 0) prepared[m[1]] = slugs;
      }
      if (def.type === 'prepared') {
        if (Object.keys(prepared).length > 0) def.prepared = prepared;
        if (spent) {
          this.warn(
            `${entry.name}: expended prepared spells are not in the plan; a rebuild has them ready`
          );
        }
      } else if (any) {
        this.warn(`${entry.name}: spells prepared in a ${def.type} entry are not in the plan`);
      }
    }
    return { spellcasting, spells };
  }

  private async equipment(): Promise<{
    items: Sf2eBuildPlanItem[];
    customItems: Sf2eBuildPlanCustomItem[];
  }> {
    const items: Sf2eBuildPlanItem[] = [];
    const customItems: Sf2eBuildPlanCustomItem[] = [];
    for (const item of this.items) {
      if (NON_PHYSICAL_TYPES.has(item.type) || this.isCurrency(item)) continue;
      if (this.isGranted(item)) continue;
      const s = item.system ?? {};
      let quantity = Math.trunc(Number(s.quantity ?? 1));
      if (!(quantity >= 1)) {
        this.warn(`${item.name}: quantity ${s.quantity} is exported as 1 (the plan's minimum)`);
        quantity = 1;
      }
      if (s.containerId) {
        this.warn(`${item.name} is inside a container; the plan has no containers`);
      }
      if (s.equipped?.invested) {
        this.warn(`${item.name} is invested; the plan cannot express that`);
      }
      const uuid = this.sourceUuid(item);
      if (!uuid) {
        if (!CUSTOM_TYPES.includes(item.type)) {
          this.warn(
            `${item.name} (${item.type}) has no compendium source and is not a plain ` +
              'equipment, consumable or treasure item; it is not exported'
          );
          continue;
        }
        const custom: Sf2eBuildPlanCustomItem = { name: item.name, type: item.type, quantity };
        const html = s.description?.value;
        if (typeof html === 'string' && html.trim() !== '') {
          const { text, lossy } = descriptionText(html);
          if (text) custom.description = text;
          if (lossy) this.warn(`${item.name}: the description's formatting is not kept`);
        }
        if ((s.rules ?? []).length > 0) {
          this.warn(`${item.name}: its rules are not kept (a custom item has none)`);
        }
        customItems.push(custom);
        this.exportedItems.push(item);
        continue;
      }
      const slug = await this.slugOf(uuid, 'item', item.name);
      if (!slug) continue;
      const doc = await this.doc(uuid);
      const equipped = s.equipped ?? {};
      const carryType = equipped.carryType;
      const usage = usageOf(doc ?? item);
      const hands = carryType === 'held' ? Number(equipped.handsHeld ?? 0) : 0;
      const held: Sf2eBuildPlanItem['held'] = hands >= 2 ? 'both' : hands === 1 ? 'primary' : null;
      // The system's equipped state, as the builder reads it.
      let isEquipped = false;
      if (usage.kind === 'held') isEquipped = hands > 0 && hands >= usage.hands;
      else if (usage.kind === 'implanted') isEquipped = carryType === 'implanted';
      else if (usage.kind === 'slot') isEquipped = hands === 0 && equipped.inSlot === true;
      if (carryType && !['held', 'implanted', 'worn'].includes(carryType)) {
        this.warn(`${item.name} is ${carryType}; a rebuild has it worn`);
      }
      const loose: Sf2eBuildPlanItem[] = [];
      const upgrades = await this.upgrades(item, loose);
      let grade: string | null = null;
      if (typeof s.grade === 'string' && s.grade !== (doc?.system?.grade ?? null)) {
        if (GRADES.includes(s.grade)) grade = s.grade;
        else this.warn(`${item.name}: grade "${s.grade}" cannot be expressed in the plan`);
      }
      const planItem: Sf2eBuildPlanItem = { slug, quantity, equipped: isEquipped, held, grade };
      if (upgrades.length > 0) planItem.upgrades = upgrades;
      items.push(planItem, ...loose);
      this.exportedItems.push(item);
    }
    return { items, customItems };
  }

  /** Slugs of the upgrades installed in an item (its subitems). */
  private async upgrades(item: any, loose: Sf2eBuildPlanItem[]): Promise<string[]> {
    const slugs: string[] = [];
    for (const sub of item.system?.subitems ?? []) {
      const carry = sub?.system?.equipped?.carryType;
      const uuid = this.sourceUuid(sub);
      const subDoc = uuid ? await this.doc(uuid) : null;
      // Only an upgrade is installed; anything else in a subitem slot (ammunition loaded
      // in a weapon) has no place in the plan but the inventory.
      if (sub?.type === 'ammo' || usageOf(subDoc ?? sub).kind !== 'install') {
        const slug = uuid ? await this.slugOf(uuid, 'item', sub?.name) : null;
        if (!slug) {
          this.warn(`${sub?.name} in ${item.name} has no compendium source; it is not exported`);
          continue;
        }
        const quantity = Math.max(1, Math.trunc(Number(sub.system?.quantity ?? 1)) || 1);
        const grade =
          typeof sub.system?.grade === 'string' &&
          sub.system.grade !== (subDoc?.system?.grade ?? null) &&
          GRADES.includes(sub.system.grade)
            ? sub.system.grade
            : null;
        loose.push({ slug, quantity, equipped: false, held: null, grade });
        this.warn(
          `${sub.name} (${quantity}) is loaded in ${item.name}; the plan cannot load it, so it ` +
            'is exported as carried and must be loaded again after a rebuild'
        );
        continue;
      }
      if (carry !== 'installed' && carry !== 'attached') {
        this.warn(
          `${sub?.name} in ${item.name} is not installed; the plan has only installed upgrades`
        );
        continue;
      }
      if (!uuid) {
        this.warn(
          `${sub?.name} installed in ${item.name} has no compendium source; it is not exported`
        );
        continue;
      }
      const slug = await this.slugOf(uuid, 'item', sub.name);
      if (!slug) continue;
      if (Number(sub.system?.quantity ?? 1) !== 1) {
        this.warn(
          `${sub.name} installed in ${item.name}: quantity ${sub.system.quantity} is exported as 1`
        );
      }
      const doc = await this.doc(uuid);
      if (
        typeof sub.system?.grade === 'string' &&
        sub.system.grade !== (doc?.system?.grade ?? null)
      ) {
        this.warn(
          `${sub.name} installed in ${item.name}: its grade ${sub.system.grade} is not kept`
        );
      }
      slugs.push(slug);
    }
    return slugs;
  }

  /** The answer the plan gives for a stored selection, or why there is none. */
  private async answerFor(
    value: unknown,
    rule: any,
    name: string
  ): Promise<{ answer: Sf2eChoiceAnswer } | { error: string }> {
    const slugOfUuid = async (uuid: string) =>
      this.byUuid.get(uuid)?.slug ??
      ((await this.doc(uuid)) ? itemSlug(await this.doc(uuid)) : null);
    if (typeof value === 'string') {
      if (!isUuid(value)) return { answer: value };
      const slug = await slugOfUuid(value);
      return slug ? { answer: slug } : { error: `${value} cannot be found in the compendiums` };
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      // An answer from a list of objects: one of its values names it, as the builder
      // matches it, when only that object has it.
      const choices: any[] = Array.isArray(rule?.choices) ? rule.choices : [];
      const tells = async (choice: unknown, wanted: string) => {
        if (deepEqual(choice, wanted)) return true;
        const values = choice && typeof choice === 'object' ? Object.values(choice) : [choice];
        for (const v of values) {
          if (v === wanted || (isUuid(v) && (await slugOfUuid(v)) === wanted)) return true;
        }
        return false;
      };
      // Plain values ("diplomacy") read better than the slug of an item UUID: try them first.
      const values = Object.values(value).sort((a, b) => Number(isUuid(a)) - Number(isUuid(b)));
      for (const v of values) {
        const wanted = isUuid(v) ? await slugOfUuid(v) : typeof v === 'string' ? v : null;
        if (!wanted) continue;
        const hits: unknown[] = [];
        for (const c of choices) if (await tells(c?.value, wanted)) hits.push(c.value);
        if (hits.length === 1 && deepEqual(hits[0], value)) return { answer: wanted };
      }
      return { answer: clone(value) as Record<string, unknown> };
    }
    return { error: `the answer ${JSON.stringify(value)} is not a text or object (${name})` };
  }

  /**
   * The answers an item stores, by flag. sf2e keeps an answer in the ChoiceSet rule's own
   * `selection` in the item's source; `flags.<system>.rulesSelections` is prepared data
   * (it is in the source only on older data), used where a rule has no selection.
   */
  private selectionsOf(item: any): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const flagged = this.flagsOf(item).rulesSelections;
    if (flagged && typeof flagged === 'object') {
      for (const [flag, value] of Object.entries<any>(flagged)) {
        if (value !== null && value !== undefined) out[flag] = value;
      }
    }
    for (const rule of item.system?.rules ?? []) {
      if (rule?.key !== 'ChoiceSet') continue;
      if (rule.selection === null || rule.selection === undefined) continue;
      out[choiceFlag(rule, item)] = rule.selection;
    }
    return out;
  }

  /** Answers to the questions of the items the builder answers questions for. */
  private async choices(
    exported: Set<any>
  ): Promise<Record<string, Record<string, Sf2eChoiceAnswer>>> {
    const choices: Record<string, Record<string, Sf2eChoiceAnswer>> = {};
    for (const kind of ABC_TYPES) {
      for (const item of this.items.filter(i => i.type === kind)) exported.add(item);
    }
    for (const item of this.items) {
      const entries = Object.entries(this.selectionsOf(item));
      if (entries.length === 0) continue;
      const granted = this.granter(item) !== null && !this.isAbcFeature(item);
      if (!exported.has(item) && !granted) continue;
      if (['spell', 'spellcastingEntry', 'lore'].includes(item.type)) {
        this.warn(
          `${item.name} (${item.type}): its answers (${entries.map(([f]) => f).join(', ')}) ` +
            'cannot be given in the plan; a rebuild asks again'
        );
        continue;
      }
      const rules: any[] = (item.system?.rules ?? []).filter((r: any) => r?.key === 'ChoiceSet');
      const uuid = this.sourceUuid(item);
      const doc = uuid ? await this.doc(uuid) : null;
      const preset = new Set<string>(
        (doc?.system?.rules ?? [])
          .filter((r: any) => r?.key === 'ChoiceSet' && r.selection != null)
          .map((r: any) => choiceFlag(r, doc))
      );
      const slug = uuid ? (this.byUuid.get(uuid)?.slug ?? itemSlug(doc ?? item)) : itemSlug(item);
      const depth = this.depth(item);
      for (const [flag, value] of entries) {
        const rule = rules.find(r => choiceFlag(r, item) === flag);
        if (!rule || preset.has(flag)) continue;
        const result = await this.answerFor(value, rule, item.name);
        if ('error' in result) {
          this.warn(`${item.name}: "${flag}" ${result.error}; not exported`);
          continue;
        }
        const keyed = (choices[slug] ??= {});
        if (flag in keyed && !deepEqual(keyed[flag], result.answer)) {
          this.warn(
            `Two items with the slug "${slug}" answer "${flag}" differently ` +
              `(${JSON.stringify(keyed[flag])}, ${JSON.stringify(result.answer)}); the plan ` +
              'keeps the first for both'
          );
          continue;
        }
        keyed[flag] = result.answer;
        if (depth > ANSWER_DEPTH) {
          this.warn(
            `${item.name} is granted ${depth} items deep; the builder cannot pass its answer to ` +
              `"${flag}" that far, so the plan check refuses it`
          );
        }
      }
    }
    return choices;
  }

  /** Items no plan field covers. */
  private otherItems(exported: Set<any>): void {
    const automatic: string[] = [];
    const bare: string[] = [];
    for (const item of this.items) {
      if (exported.has(item) || this.isCurrency(item)) continue;
      if (this.granter(item)) continue;
      if (['feat', 'spell', 'spellcastingEntry', 'lore'].includes(item.type)) continue;
      if (!NON_PHYSICAL_TYPES.has(item.type)) continue;
      if (item.type === 'effect' && this.isAutomatic(item)) {
        automatic.push(item.name);
      } else if (item.type === 'effect' && this.isBare(item)) {
        bare.push(item.name);
      } else if (item.type === 'effect' || item.type === 'condition') {
        this.warn(
          `${item.type === 'effect' ? 'Effect' : 'Condition'} ${item.name} is not in the plan`
        );
      } else if (!(ABC_TYPES as readonly string[]).includes(item.type)) {
        this.warn(`${item.name} (${item.type}) cannot be expressed in the plan`);
      }
    }
    this.automaticEffects(automatic);
    if (bare.length > 0) {
      this.warn(
        `${bare.length} effect(s) not from a compendium (${bare.join(', ')}) are not in the ` +
          'plan; a module may recreate them on rebuild, otherwise add them by hand'
      );
    }
  }

  /**
   * An effect with no compendium source, no origin and no rules: nothing tells whether a
   * module made it (one that adds an effect when armor is created) or someone by hand.
   */
  private isBare(effect: any): boolean {
    return (
      this.sourceUuid(effect) === null &&
      !effect.origin &&
      !effect.system?.context &&
      (effect.system?.rules ?? []).length === 0
    );
  }

  /**
   * An effect something created on its own: one whose origin is an item of this
   * character, or one that carries the flags of a module (a namespace other than core
   * and the system's). It is not part of the build; what created it creates it again
   * when a rebuild creates that item, so it is reported once, not as lost.
   */
  private isAutomatic(effect: any): boolean {
    const origins = [
      effect.origin,
      effect.system?.context?.origin?.item,
      effect.system?.context?.origin?.uuid,
    ].filter((o): o is string => typeof o === 'string');
    if (origins.some(o => [...this.byId.keys()].some(id => o.endsWith(`Item.${id}`)))) {
      return true;
    }
    const own = new Set(['core', 'pf2e', 'sf2e', this.systemId, 'exportSource']);
    return Object.keys(effect.flags ?? {}).some(namespace => !own.has(namespace));
  }

  private automaticEffects(names: string[]): void {
    if (names.length === 0) return;
    this.warn(
      `${names.length} effect(s) created automatically from the character's items or by a ` +
        `module (${names.join(', ')}) are not in the plan; they are recreated when a rebuild ` +
        'creates their items (check them after the rebuild)'
    );
  }

  private actorWarnings(source: any): void {
    const automatic: string[] = [];
    for (const effect of source.effects ?? []) {
      const name = effect.name ?? effect.label ?? effect._id;
      if (this.isAutomatic(effect)) automatic.push(name);
      else this.warn(`Active effect ${name} is not in the plan`);
    }
    this.automaticEffects(automatic);
    const system = source.system ?? {};
    const temp = system.attributes?.hp?.temp;
    if (typeof temp === 'number' && temp > 0)
      this.warn(`Temporary HP (${temp}) are not in the plan`);
    const modifiers = system.customModifiers ?? {};
    const custom = Object.entries<any>(modifiers).filter(
      ([, list]) => Array.isArray(list) && list.length > 0
    );
    if (custom.length > 0) {
      this.warn(
        `Custom modifiers on ${custom.map(([k]) => k).join(', ')} are manual stat changes the ` +
          'plan cannot express'
      );
    }
    const img: string = source.img ?? this.actor.img ?? '';
    if (img && !/default-icons|mystery-man/.test(img)) {
      this.warn('The portrait and token art are not part of the plan');
    }
    const bio = system.details?.biography;
    if (
      bio &&
      typeof bio === 'object' &&
      Object.values(bio).some(v => typeof v === 'string' && v.trim())
    ) {
      this.warn('The biography is not part of the plan');
    }
  }
}

/**
 * Export a character as a build plan, and check that plan with the builder's dry run
 * (which reads the compendiums and touches no actor).
 */
export async function exportSf2eCharacter(actor: any): Promise<Sf2eExportResult> {
  const result = await new Sf2eCharacterExporter(actor).export();
  const report = await new Sf2eCharacterBuilder(clone(result.plan), { dryRun: true }).build(null);
  result.check = { ok: report.ok, problems: report.problems, notes: report.notes };
  // A question the plan does not answer because the item that asks it is not on the
  // character at all (a feature the class grants at this level, missing): say so.
  const slugs = new Set<string>(
    (actor.toObject().items ?? []).map((i: any) => itemSlug(i)).filter(Boolean)
  );
  const missing = new Set<string>();
  for (const open of report.needsManualChoice) {
    if (slugs.has(open.slug) || missing.has(open.slug)) continue;
    missing.add(open.slug);
    result.warnings.push(
      `The character has no ${open.item} (${open.slug}), so it has no answer to export for ` +
        `"${open.flag}". A rebuild adds ${open.item} (the build grants it) and needs that ` +
        `answer: add choices.${open.slug}.${open.flag} to the plan` +
        `${open.options?.length ? ` (one of: ${open.options.join(', ')})` : ''}`
    );
  }
  if (!report.ok) {
    result.warnings.push(
      `sf2e-build-character would refuse this plan as it is: ${report.problems.length} ` +
        'problem(s), also in check.problems. The plan is still the whole character; these ' +
        'are usually things on the character that break the rules the builder checks. Fix ' +
        `them on the character or in the plan before rebuilding: ${report.problems.join('; ')}`
    );
  }

  return result;
}

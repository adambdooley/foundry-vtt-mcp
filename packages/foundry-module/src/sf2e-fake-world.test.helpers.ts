/**
 * A small stand-in for a Foundry world running the sf2e system, for builder tests.
 *
 * It serves real compendium documents (src/fixtures/sf2e-compendium.json, extracted from
 * the sf2e 1.7.2 packs) through game.packs and fromUuid, and its character actor creates
 * items the way the system does where the builder depends on it:
 *
 * - an ancestry/background/heritage/class item grants the features in its system.items
 *   up to the actor's level;
 * - a ChoiceSet rule without a usable selection would open a dialog: the fake records it
 *   in `dialogs` (and the rule stays unanswered) instead;
 * - a GrantItem rule creates its item in the same operation, passing preselectChoices to
 *   the granted item's ChoiceSets by flag, and the granted items are part of the returned
 *   array, after the requested ones.
 *
 * Choice validation follows the system: an inline list is matched by deep equality, a
 * config list by key, and a compendium filter by testing the predicate against the
 * candidate's and the actor's roll options, minus feats taken as often as they can be.
 * Rule predicates see the actor's level, class, feats, features and skill ranks, with
 * and/or/not/nand/nor and numeric comparisons; anything else is false, as in the system.
 */

import { vi } from 'vitest';

export interface FixtureIndexEntry {
  _id: string;
  uuid: string;
  name: string;
  type: string;
  system: { slug: string | null; traits?: { otherTags?: string[] } };
}

export interface CompendiumFixture {
  packs: Record<string, FixtureIndexEntry[]>;
  docs: Record<string, any>;
}

export const SF2E_SKILLS = [
  'acrobatics',
  'arcana',
  'athletics',
  'computers',
  'crafting',
  'deception',
  'diplomacy',
  'intimidation',
  'medicine',
  'nature',
  'occultism',
  'performance',
  'piloting',
  'religion',
  'society',
  'stealth',
  'survival',
  'thievery',
];

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

let counter = 0;
function newId(): string {
  counter += 1;
  return `fake${String(counter).padStart(12, '0')}`;
}

function slugOf(source: any): string {
  return (
    source.system?.slug ||
    String(source.name ?? '')
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
  );
}

/** The system's default ChoiceSet flag: the rule's flag, else the slug in camel case. */
function flagOf(rule: any, source: any): string {
  if (typeof rule.flag === 'string' && rule.flag) return rule.flag.replace(/[^-a-z0-9]/gi, '');
  const words = String(rule.slug ?? slugOf(source)).split(/[-_\s]+/);
  return words.map((w, i) => (i === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1))).join('');
}

function setPath(target: any, path: string, value: unknown): void {
  const keys = path.split('.');
  let obj = target;
  for (const key of keys.slice(0, -1)) {
    if (typeof obj[key] !== 'object' || obj[key] === null) obj[key] = {};
    obj = obj[key];
  }
  obj[keys[keys.length - 1]] = value;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** An embedded collection: iterable like an array, with Foundry's get(), has() and size. */
export class FakeCollection extends Array<any> {
  get(id: string) {
    return this.find(doc => doc.id === id);
  }
  has(id: string) {
    return this.some(doc => doc.id === id);
  }
  get size() {
    return this.length;
  }
}

export function makeItem(source: any, actor?: any) {
  const item: any = { ...clone(source), id: source._id };
  Object.defineProperty(item, 'slug', { get: () => item.system?.slug ?? null });
  Object.defineProperty(item, 'sourceId', {
    get: () => item._stats?.compendiumSource ?? null,
  });
  item.toObject = () => {
    const out = clone(item);
    delete out.id;
    return { ...out, _id: item.id };
  };
  item.update = vi.fn(async (changes: any) => {
    for (const [key, value] of Object.entries(clone(changes))) setPath(item, key, value);
    return item;
  });
  // Not enumerable, as on a Foundry document: toObject() and JSON leave the parent out.
  Object.defineProperty(item, 'actor', { value: actor, enumerable: false, writable: true });
  return item;
}

export interface Dialog {
  item: string;
  flag: string;
  selection: unknown;
}

export interface FakeWorldOptions {
  /** Documents Foundry should drop silently (failed validation). */
  reject?: (doc: any) => boolean;
  /** Return granted items before the requested ones (the order is not guaranteed). */
  grantsFirst?: boolean;
}

export class FakeSf2eWorld {
  readonly dialogs: Dialog[] = [];
  /** GrantItem rules whose item could not be found. */
  readonly missingGrants: string[] = [];
  /** Every uuid fromUuid was asked for. */
  readonly fetched = new Set<string>();

  constructor(
    readonly fixture: CompendiumFixture,
    readonly options: FakeWorldOptions = {}
  ) {}

  install(): void {
    const packs = Object.entries(this.fixture.packs).map(([collection, entries]) => ({
      collection,
      documentName: 'Item',
      metadata: { system: 'sf2e', packageName: 'sf2e', id: collection },
      getIndex: vi.fn(async () => clone(entries)),
    }));
    vi.stubGlobal('game', {
      ready: true,
      system: { id: 'sf2e' },
      packs,
      actors: [],
      folders: [],
    });
    vi.stubGlobal('CONFIG', {
      PF2E: { skills: Object.fromEntries(SF2E_SKILLS.map(s => [s, { label: s }])) },
    });
    vi.stubGlobal('fromUuid', async (uuid: string) => {
      this.fetched.add(uuid);
      const source = this.fixture.docs[uuid];
      if (!source) return null;
      return { uuid, name: source.name, toObject: () => clone(source) };
    });
  }

  doc(uuid: string): any {
    return this.fixture.docs[uuid] ?? null;
  }

  uuidOf(pack: string, slug: string): string {
    const entry = (this.fixture.packs[pack] ?? []).find(e => (e.system.slug ?? slugOf(e)) === slug);
    if (!entry) throw new Error(`fixture has no ${slug} in ${pack}`);
    return entry.uuid;
  }

  /** Roll options of a compendium item, as the system's predicates see them. */
  private itemOptions(source: any): Set<string> {
    const system = source.system ?? {};
    const options = new Set<string>([`item:type:${source.type}`, `item:slug:${slugOf(source)}`]);
    if (system.category) options.add(`item:category:${system.category}`);
    if (system.level?.value !== undefined) options.add(`item:level:${system.level.value}`);
    for (const t of system.traits?.value ?? []) options.add(`item:trait:${t}`);
    for (const t of system.traits?.otherTags ?? []) options.add(`item:tag:${t}`);
    return options;
  }

  private testPredicate(statement: unknown, options: Set<string>, actor: any): boolean {
    if (typeof statement === 'string') {
      const resolved = statement.replace(/\{actor\|system\.details\.ancestry\.trait\}/g, () => {
        const ancestry = actor.items.find((i: any) => i.type === 'ancestry');
        return ancestry ? slugOf(ancestry) : '';
      });
      return options.has(resolved);
    }
    if (Array.isArray(statement))
      return statement.every(s => this.testPredicate(s, options, actor));
    if (statement && typeof statement === 'object') {
      const s = statement as Record<string, unknown>;
      const test = (x: unknown) => this.testPredicate(x, options, actor);
      if (Array.isArray(s.or)) return s.or.some(test);
      if (Array.isArray(s.and)) return s.and.every(test);
      if (Array.isArray(s.nor)) return !s.nor.some(test);
      if (Array.isArray(s.nand)) return !s.nand.every(test);
      if ('not' in s) return !test(s.not);
      // Comparisons as the system does them: against the number at the end of a roll
      // option ("skill:diplomacy:rank:1"); false when the option is not there.
      for (const op of ['gte', 'gt', 'lte', 'lt', 'eq'] as const) {
        const args = s[op];
        if (!Array.isArray(args)) continue;
        const [name, n] = args as [string, number];
        const values = [...options]
          .filter(o => o.startsWith(`${name}:`))
          .map(o => Number(o.slice(name.length + 1)))
          .filter(v => !Number.isNaN(v));
        const cmp = {
          gte: (v: number) => v >= n,
          gt: (v: number) => v > n,
          lte: (v: number) => v <= n,
          lt: (v: number) => v < n,
          eq: (v: number) => v === n,
        }[op];
        return values.some(cmp);
      }
    }
    return false;
  }

  /** Roll options of the actor: level, class, feats and features, skill ranks. */
  private actorOptions(actor: any, pending: any[]): Set<string> {
    const options = new Set<string>([`self:level:${actor.system.details.level.value}`]);
    for (const item of [...actor.items, ...pending]) {
      if (item.type === 'class') options.add(`class:${slugOf(item)}`);
      if (item.type === 'feat') {
        const kind = item.system?.category === 'classfeature' ? 'feature' : 'feat';
        options.add(`${kind}:${slugOf(item)}`);
      }
    }
    for (const [skill, stat] of Object.entries<any>(actor.system.skills ?? {})) {
      options.add(`skill:${skill}:rank:${stat.rank ?? 0}`);
    }
    return options;
  }

  /**
   * Is this selection one of the choices the system would offer? With a selection the
   * system does not narrow an inline or config list by its per-choice predicates; a
   * compendium filter always applies, and a feat the actor (or this operation) already
   * has as often as its maxTakable allows is not offered.
   */
  private validSelection(rule: any, selection: unknown, actor: any, pending: any[]): boolean {
    const choices = rule.choices;
    if (Array.isArray(choices)) return choices.some((c: any) => deepEqual(c.value, selection));
    if (typeof choices?.config === 'string') {
      return Object.keys((globalThis as any).CONFIG.PF2E[choices.config] ?? {}).includes(
        selection as string
      );
    }
    if (Array.isArray(choices?.filter)) {
      const itemType = choices.itemType ?? 'feat';
      const candidate = choices.slugsAsValues
        ? Object.values(this.fixture.docs).find(d => slugOf(d) === selection)
        : this.fixture.docs[selection as string];
      if (!candidate || candidate.type !== itemType) return false;
      if (candidate.type === 'feat') {
        const max =
          candidate.system.maxTakable === null ? Infinity : (candidate.system.maxTakable ?? 1);
        const taken = [...actor.items, ...pending].filter(
          (i: any) => i.type === 'feat' && slugOf(i) === slugOf(candidate)
        ).length;
        if (taken >= max) return false;
      }
      const options = new Set([
        ...this.itemOptions(candidate),
        ...this.actorOptions(actor, pending),
      ]);
      return choices.filter.every((f: unknown) => this.testPredicate(f, options, actor));
    }
    return selection !== undefined && selection !== null;
  }

  /** The system's item-creation workflow for one item source (rule preCreate). */
  private async preCreate(source: any, actor: any, pending: any[]): Promise<void> {
    const actorOptions = this.actorOptions(actor, pending);
    const selections: Record<string, unknown> = {};
    for (const rule of source.system?.rules ?? []) {
      if (rule.key !== 'ChoiceSet') continue;
      if (rule.predicate && !this.testPredicate(rule.predicate, actorOptions, actor)) continue;
      const flag = flagOf(rule, source);
      const selection = rule.selection;
      if (selection === undefined || !this.validSelection(rule, selection, actor, pending)) {
        this.dialogs.push({ item: source.name, flag, selection });
        continue;
      }
      selections[flag] = selection;
      source.flags = { ...(source.flags ?? {}) };
      source.flags.sf2e = { ...(source.flags.sf2e ?? {}) };
      source.flags.sf2e.rulesSelections = {
        ...(source.flags.sf2e.rulesSelections ?? {}),
        [flag]: selection,
      };
    }
    for (const rule of source.system?.rules ?? []) {
      if (rule.key !== 'GrantItem') continue;
      if (rule.predicate && !this.testPredicate(rule.predicate, actorOptions, actor)) continue;
      const ref = /^\{item\|flags\.system\.rulesSelections\.([^}]+)\}$/.exec(rule.uuid);
      const uuid = ref
        ? ref[1]
            .split('.')
            .reduce((value: any, k) => (value == null ? value : value[k]), selections)
        : rule.uuid;
      if (typeof uuid !== 'string' || !uuid.startsWith('Compendium.')) continue;
      if (rule.allowDuplicate === false && actor.items.some((i: any) => i.sourceId === uuid)) {
        continue;
      }
      const granted = this.doc(uuid);
      if (!granted) {
        this.missingGrants.push(uuid);
        continue;
      }
      const grantedSource = clone(granted);
      grantedSource._id = newId();
      grantedSource._stats = { ...(grantedSource._stats ?? {}), compendiumSource: uuid };
      grantedSource.flags = { sf2e: { grantedBy: { id: source._id } } };
      for (const [flag, value] of Object.entries(rule.preselectChoices ?? {})) {
        const target = (grantedSource.system?.rules ?? []).find(
          (r: any) => r.key === 'ChoiceSet' && flagOf(r, grantedSource) === flag
        );
        if (target) target.selection = value;
      }
      await this.preCreate(grantedSource, actor, pending);
      pending.push(grantedSource);
    }
    // An ABC item grants the features in its list itself.
    if (['ancestry', 'background', 'heritage', 'class'].includes(source.type)) {
      const level = actor.system.details.level.value;
      for (const grant of Object.values<any>(source.system?.items ?? {})) {
        if ((grant.level ?? 1) > level) continue;
        const feature = this.doc(grant.uuid);
        if (!feature) continue;
        const featureSource = clone(feature);
        featureSource._id = newId();
        featureSource._stats = { compendiumSource: grant.uuid };
        featureSource.flags = { sf2e: { grantedBy: { id: source._id } } };
        await this.preCreate(featureSource, actor, pending);
        pending.push(featureSource);
      }
    }
  }

  createActor(data: { name?: string; level?: number; items?: any[] } = {}) {
    const storedFlags: any = {};
    const actor: any = {
      id: newId(),
      name: data.name ?? 'Blank',
      type: 'character',
      img: 'icons/svg/mystery-man.svg',
      prototypeToken: { name: data.name ?? 'Blank', texture: { src: '' } },
      system: {
        details: { level: { value: data.level ?? 1 }, xp: { value: 0 } },
        attributes: { hp: { value: 0, max: 0 } },
        skills: Object.fromEntries(SF2E_SKILLS.map(s => [s, { rank: 0 }])),
        build: { attributes: { boosts: {} } },
        resources: { heroPoints: { value: 1 }, focus: { value: 0 } },
      },
      items: new FakeCollection(),
      effects: new FakeCollection(),
      currency: { credits: 0, upb: 0 },
      createCalls: [] as any[][],
    };
    for (const item of data.items ?? []) actor.items.push(makeItem(item, actor));
    // Rule-derived flags (ActiveEffectLike on flags.*), as prepared data has them.
    Object.defineProperty(actor, 'flags', {
      get() {
        const flags = clone(storedFlags);
        for (const item of actor.items) {
          for (const rule of item.system?.rules ?? []) {
            if (rule.key === 'ActiveEffectLike' && String(rule.path).startsWith('flags.')) {
              if (typeof rule.value !== 'object') setPath(flags, rule.path.slice(6), rule.value);
            }
          }
        }
        return flags;
      },
    });
    Object.defineProperty(actor, 'class', {
      get: () => actor.items.find((i: any) => i.type === 'class') ?? null,
    });
    Object.defineProperty(actor, 'itemTypes', {
      get: () => ({
        spellcastingEntry: actor.items.filter((i: any) => i.type === 'spellcastingEntry'),
      }),
    });
    actor.inventory = {
      addCurrency: vi.fn(async (coins: { credits: number; upb: number }) => {
        actor.currency.credits += coins.credits;
        actor.currency.upb += coins.upb;
      }),
    };
    actor.update = vi.fn(async (changes: any) => {
      for (const [key, value] of Object.entries(clone(changes))) setPath(actor, key, value);
      return actor;
    });
    actor.createEmbeddedDocuments = vi.fn(async (_type: string, docs: any[], options: any = {}) => {
      actor.createCalls.push(docs);
      const requested: any[] = [];
      const pending: any[] = [];
      for (const doc of docs) {
        if (this.options.reject?.(doc)) continue;
        const source = clone(doc);
        source._id = options.keepId && source._id ? source._id : newId();
        await this.preCreate(source, actor, pending);
        requested.push(source);
      }
      const ordered = this.options.grantsFirst
        ? [...pending, ...requested]
        : [...requested, ...pending];
      const created = ordered.map(s => makeItem(s, actor));
      actor.items.push(...created);
      return created;
    });
    actor.deleteEmbeddedDocuments = vi.fn(async (type: string, ids: string[]) => {
      const collection = type === 'Item' ? actor.items : actor.effects;
      const kept = collection.filter((i: any) => !ids.includes(i.id));
      collection.length = 0;
      collection.push(...kept);
    });
    actor.toObject = () => ({
      _id: actor.id,
      name: actor.name,
      type: actor.type,
      system: clone(actor.system),
      items: actor.items.map((i: any) => i.toObject()),
      effects: [],
    });
    actor.delete = vi.fn(async () => actor);
    return actor;
  }
}

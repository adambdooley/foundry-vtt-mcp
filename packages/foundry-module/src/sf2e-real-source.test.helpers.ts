/**
 * What sf2e 1.7.2 really stores, on top of a fake world actor (FakeSf2eWorld), for the
 * exporter tests. The fake world's items show the prepared view the builder tests look
 * at; the exporter reads the source (actor.toObject()), which in sf2e differs:
 *
 * - an item's ChoiceSet answer is in the rule's own `selection` only;
 *   `flags.sf2e.rulesSelections` is prepared data and is not in the source;
 * - a GrantItem rule that granted its item, and a ChoiceSet rule that was answered, get
 *   a `flag` the system writes on them (Predatory: selection "claw", flag "predatory");
 * - Foundry writes descriptions back with void elements closed (`<hr />`, `<br />`);
 * - with `armorEffect`, a module in the world (like sf2e-anachronism-automation) adds a
 *   bare effect item whenever armor is created: { type: "effect", flags: {},
 *   system: { context: null, slug: "environmental-protection-off", rules: [] },
 *   _stats: { compendiumSource: null } };
 * - credits are kept on a credstick, a treasure item of category "credstick" that the
 *   system's addCurrency creates, and read through actor.inventory.currency.
 */

import { dromedary, itemSlug } from './sf2e-character-builder.js';
import { clone, makeItem } from './sf2e-fake-world.test.helpers.js';

let effectCount = 0;

export function realSf2eSource(actor: any, options: { armorEffect?: boolean } = {}): any {
  const toObject = actor.toObject;
  actor.toObject = () => {
    const source = toObject();
    const items: any[] = source.items ?? [];
    for (const item of items) {
      if (item.flags?.sf2e) delete item.flags.sf2e.rulesSelections;
      const granted = items.filter(i => i.flags?.sf2e?.grantedBy?.id === item._id);
      for (const rule of item.system?.rules ?? []) {
        if (rule?.key === 'ChoiceSet' && rule.flag === undefined && rule.selection != null) {
          rule.flag = dromedary(rule.slug ?? itemSlug(item));
        }
        if (rule?.key !== 'GrantItem' || rule.flag !== undefined) continue;
        const target = granted.find(i => i._stats?.compendiumSource === rule.uuid) ?? granted[0];
        if (target) rule.flag = dromedary(itemSlug(target));
      }
      const description = item.system?.description;
      if (typeof description?.value === 'string') {
        description.value = description.value.replace(/<(hr|br)>/g, '<$1 />');
      }
    }
    return source;
  };

  const addCurrency = actor.inventory.addCurrency;
  actor.inventory.addCurrency = async (coins: { credits: number; upb: number }) => {
    await addCurrency(coins);
    if (!actor.items.some((i: any) => i.system?.category === 'credstick')) {
      actor.items.push(
        makeItem(
          {
            _id: 'credstick0000001',
            name: 'Credstick',
            type: 'treasure',
            system: { category: 'credstick', quantity: 1, slug: null },
          },
          actor
        )
      );
    }
  };
  Object.defineProperty(actor.inventory, 'currency', {
    get: () => (actor.currency ? clone(actor.currency) : undefined),
    configurable: true,
  });
  if (options.armorEffect) {
    const create = actor.createEmbeddedDocuments;
    actor.createEmbeddedDocuments = async (type: string, docs: any[], opts: any) => {
      const created = await create(type, docs, opts);
      const armor = created.filter((i: any) => i.type === 'armor').length;
      for (let n = 0; n < armor; n++) {
        effectCount += 1;
        actor.items.push(
          makeItem(
            {
              _id: `armoreffect${String(effectCount).padStart(5, '0')}`,
              name: 'Environmental Protection OFF',
              type: 'effect',
              flags: {},
              system: {
                context: null,
                slug: 'environmental-protection-off',
                rules: [],
              },
              _stats: { compendiumSource: null },
            },
            actor
          )
        );
      }
      return created;
    };
  }
  return actor;
}

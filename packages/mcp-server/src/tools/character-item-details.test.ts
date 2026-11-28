import { describe, expect, it, vi } from 'vitest';
import { CharacterTools } from './character.js';

function makeTools() {
  const logger: any = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  logger.child = () => logger;
  return new CharacterTools({ foundryClient: { query: vi.fn() } as any, logger });
}

const items = [
  { id: 'a', name: 'Pistols', type: 'skill', system: { rating: 5 } },
  { id: 'b', name: 'Rope', type: 'gear', system: { quantity: 2 } },
];

describe('CharacterTools.formatItems with adapter.formatItemDetails', () => {
  it('merges adapter-provided fields into each item', () => {
    const adapter: any = {
      formatItemDetails: (item: any) =>
        item.type === 'skill' ? { rating: item.system.rating } : {},
    };
    const out = (makeTools() as any).formatItems(items, adapter);
    expect(out[0]).toEqual({ id: 'a', name: 'Pistols', type: 'skill', rating: 5 });
    expect(out[1]).toEqual({ id: 'b', name: 'Rope', type: 'gear', quantity: 2 });
  });

  it('never lets the hook overwrite the item id, name or type', () => {
    const adapter: any = {
      formatItemDetails: () => ({ id: 'x', name: 'Renamed', type: 'Mana', force: 3 }),
    };
    const out = (makeTools() as any).formatItems(items, adapter);
    expect(out[0]).toEqual({ id: 'a', name: 'Pistols', type: 'skill', force: 3 });
  });

  it('keeps generic fields for an item whose hook throws, without failing the rest', () => {
    const tools = makeTools();
    const adapter: any = {
      formatItemDetails: (item: any) => {
        if (item.type === 'skill') throw new Error('bad item');
        return { extra: true };
      },
    };
    const out = (tools as any).formatItems(items, adapter);
    expect(out[0]).toEqual({ id: 'a', name: 'Pistols', type: 'skill' });
    expect(out[1]).toEqual({ id: 'b', name: 'Rope', type: 'gear', quantity: 2, extra: true });
  });

  it('ignores a hook result that is not an object', () => {
    const adapter: any = { formatItemDetails: () => 'oops' };
    const out = (makeTools() as any).formatItems(items, adapter);
    expect(out[0]).toEqual({ id: 'a', name: 'Pistols', type: 'skill' });
  });

  it('keeps the generic shape when the adapter has no hook', () => {
    const out = (makeTools() as any).formatItems(items, {});
    expect(out[0]).toEqual({ id: 'a', name: 'Pistols', type: 'skill' });
  });
});

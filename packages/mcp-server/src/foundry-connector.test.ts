/**
 * FoundryConnector.query: the time a query waits for Foundry's answer.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { FoundryConnector } from './foundry-connector.js';

function connected(): { connector: FoundryConnector; sent: any[] } {
  const logger: any = { debug: vi.fn(), info: vi.fn(), error: vi.fn(), child: () => logger };
  const connector = new FoundryConnector({ config: {} as any, logger });
  const sent: any[] = [];
  Object.assign(connector as any, {
    activeConnectionType: 'websocket',
    foundrySocket: { readyState: WebSocket.OPEN, send: (m: string) => sent.push(JSON.parse(m)) },
  });
  return { connector, sent };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('FoundryConnector.query timeout', () => {
  it('gives up after 10 s by default', async () => {
    vi.useFakeTimers();
    const { connector } = connected();
    const result = connector.query('foundry-mcp-bridge.ping').catch(e => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await result).message).toBe('Query timeout: foundry-mcp-bridge.ping');
  });

  it('waits as long as the query asks for (F1)', async () => {
    vi.useFakeTimers();
    const { connector, sent } = connected();
    let settled = false;
    const result = connector
      .query('foundry-mcp-bridge.sf2e-build-character', {}, { timeoutMs: 120_000 })
      .finally(() => (settled = true))
      .catch(e => e);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
    expect(sent[0]).toMatchObject({ type: 'mcp-query', data: { method: expect.any(String) } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await result).message).toBe('Query timeout: foundry-mcp-bridge.sf2e-build-character');
  });
});

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractPayload } from './json-payload.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true }))
  );
});

async function createPayloadFile(extension: string, content: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'foundry-mcp-payload-'));
  temporaryDirectories.push(directory);
  const filePath = path.join(directory, `payload${extension}`);
  await writeFile(filePath, content);
  return filePath;
}

describe('extractPayload', () => {
  it('names the extensions a tool takes', async () => {
    const filePath = await createPayloadFile('.tdc', '{"name":"Ignored"}');
    await expect(extractPayload(undefined, filePath, ['.json'])).rejects.toThrow(
      'Payload file must use a .json extension.'
    );
    await expect(extractPayload(undefined, filePath, ['.json', '.yaml', '.toml'])).rejects.toThrow(
      'Payload file must use a .json, .yaml or .toml extension.'
    );
  });

  it('takes an object, a JSON string or a file, and only a JSON object', async () => {
    const filePath = await createPayloadFile('.json', '{"name":"Vex"}');
    await expect(extractPayload({ name: 'Vex' }, undefined, ['.json'])).resolves.toEqual({
      name: 'Vex',
    });
    await expect(extractPayload('{"name":"Vex"}', undefined, ['.json'])).resolves.toEqual({
      name: 'Vex',
    });
    await expect(extractPayload(undefined, filePath, ['.json'])).resolves.toEqual({
      name: 'Vex',
    });
    await expect(extractPayload('[1, 2]', undefined, ['.json'])).rejects.toThrow(
      'Payload must resolve to a JSON object.'
    );
  });

  it('says plainly when the file cannot be read', async () => {
    await expect(
      extractPayload(undefined, path.join(os.tmpdir(), 'no-such-dir', 'plan.json'), ['.json'])
    ).rejects.toThrow('Payload file could not be read.');
  });
});

import { promises as fs } from 'node:fs';
import path from 'node:path';

type JsonRecord = Record<string, unknown>;

export const MAX_PAYLOAD_FILE_SIZE = 10 * 1024 * 1024;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** ".json", ".json or .tdc", ".a, .b or .c" */
const listExtensions = (extensions: readonly string[]): string =>
  extensions.length > 1
    ? `${extensions.slice(0, -1).join(', ')} or ${extensions[extensions.length - 1]}`
    : extensions.join('');

/**
 * The JSON object a tool was given: inline (an object or a JSON string), or from a file
 * the MCP server can read, with one of the given extensions and at most 10 MB. Errors are
 * plain messages that do not echo the file's content.
 */
export const extractPayload = async (
  jsonPayload: unknown,
  filePath: string | undefined,
  extensions: readonly string[]
): Promise<JsonRecord> => {
  let parsed: unknown = jsonPayload;

  if (!parsed && filePath) {
    const extension = path.extname(filePath).toLowerCase();
    if (!extensions.includes(extension)) {
      throw new Error(`Payload file must use a ${listExtensions(extensions)} extension.`);
    }

    let size: number;
    try {
      ({ size } = await fs.stat(filePath));
    } catch {
      throw new Error('Payload file could not be read.');
    }
    if (size > MAX_PAYLOAD_FILE_SIZE) {
      throw new Error(
        `Payload file exceeds the ${MAX_PAYLOAD_FILE_SIZE / 1024 / 1024} MB size limit.`
      );
    }

    let content: string;
    try {
      content = await fs.readFile(filePath, 'utf8');
    } catch {
      throw new Error('Payload file could not be read.');
    }

    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error('Payload is not valid JSON.');
    }
  }

  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      throw new Error('Payload is not valid JSON.');
    }
  }

  if (!isRecord(parsed)) {
    throw new Error('Payload must resolve to a JSON object.');
  }

  return parsed;
};

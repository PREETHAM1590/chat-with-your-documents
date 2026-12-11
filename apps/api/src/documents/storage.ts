import { createReadStream } from 'node:fs';
import type { ReadStream } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { config } from '../config';

const abs = (rel: string) => path.join(config.filesDir, rel);

/** Writes the bytes under `<userId>/<uuid>` (never the user's filename) and returns the relative path. */
export async function saveFile(userId: string, buf: Buffer): Promise<string> {
  const rel = `${userId}/${randomUUID()}`;
  await mkdir(abs(userId), { recursive: true });
  await writeFile(abs(rel), buf);
  return rel;
}

export function readFileStream(rel: string): ReadStream {
  return createReadStream(abs(rel));
}

export async function readStoredFile(rel: string): Promise<Buffer> {
  return readFile(abs(rel));
}

export async function removeFiles(paths: string[]): Promise<void> {
  await Promise.all(paths.map((p) => rm(abs(p), { force: true })));
}

/** Removes everything stored for a user (used on account deletion, so orphans cannot linger). */
export async function removeUserDir(userId: string): Promise<void> {
  await rm(abs(userId), { recursive: true, force: true });
}

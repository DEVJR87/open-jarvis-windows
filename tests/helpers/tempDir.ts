import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export interface IsolatedTempDir {
  dir: string;
  filePath: (relativeName: string) => string;
  cleanup: () => void;
}

export interface FileDigestSnapshot {
  filePath: string;
  existed: boolean;
  bytes: number | null;
  sha256: string | null;
}

export function createIsolatedTempDir(prefix = 'stark-jarvis-test-'): IsolatedTempDir {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const resolvedBase = path.resolve(baseDir);

  return {
    dir: resolvedBase,
    filePath(relativeName: string): string {
      const candidate = path.resolve(resolvedBase, relativeName);
      if (!candidate.startsWith(resolvedBase + path.sep) && candidate !== resolvedBase) {
        throw new Error(`Refusing path outside isolated temp directory: ${relativeName}`);
      }
      return candidate;
    },
    cleanup(): void {
      try {
        fs.rmSync(resolvedBase, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup inside os.tmpdir()
      }
    },
  };
}

export async function withIsolatedEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T> | T
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const key of Object.keys(overrides)) {
    saved.set(key, process.env[key]);
    const nextValue = overrides[key];
    if (nextValue === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = nextValue;
    }
  }
  try {
    return await fn();
  } finally {
    for (const [key, prev] of saved.entries()) {
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  }
}

export function captureFileDigestSnapshot(filePath: string): FileDigestSnapshot {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    return {
      filePath: resolved,
      existed: false,
      bytes: null,
      sha256: null,
    };
  }
  const buf = fs.readFileSync(resolved);
  return {
    filePath: resolved,
    existed: true,
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

export function assertFileUntouched(snapshot: FileDigestSnapshot): void {
  const current = captureFileDigestSnapshot(snapshot.filePath);
  if (current.existed !== snapshot.existed) {
    throw new Error(
      `[STARK_ISOLATION_VIOLATION] File existence changed during test for "${snapshot.filePath}" ` +
        `(before=${snapshot.existed}, after=${current.existed}).`
    );
  }
  if (current.sha256 !== snapshot.sha256 || current.bytes !== snapshot.bytes) {
    throw new Error(
      `[STARK_ISOLATION_VIOLATION] Real file "${snapshot.filePath}" was mutated during test ` +
        `(before=${snapshot.sha256}, after=${current.sha256}).`
    );
  }
}

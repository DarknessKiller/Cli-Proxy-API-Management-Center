import { describe, expect, test } from 'bun:test';

import {
  configValuesEqual,
  isConfigConflict,
  normalizeConfigEtag,
  writeConfigWithRebase,
} from '@/services/api/configEtag';

const preconditionFailed = Object.assign(new Error('precondition_failed'), {
  status: 412,
  apiCode: 'precondition_failed',
});

describe('isConfigConflict', () => {
  test('recognizes the backend precondition failure', () => {
    expect(isConfigConflict(preconditionFailed)).toBe(true);
  });

  test('ignores other failures', () => {
    expect(isConfigConflict(undefined)).toBe(false);
    expect(isConfigConflict(new Error('boom'))).toBe(false);
    expect(isConfigConflict(Object.assign(new Error('conflict'), { status: 409 }))).toBe(false);
  });
});

describe('normalizeConfigEtag', () => {
  test('keeps a strong tag as the backend sent it', () => {
    expect(normalizeConfigEtag('"abc123"')).toBe('"abc123"');
    expect(normalizeConfigEtag('  "abc123"  ')).toBe('"abc123"');
  });

  test('strips the weak marker an ingress adds', () => {
    expect(normalizeConfigEtag('W/"abc123"')).toBe('"abc123"');
  });

  test('reports an absent or empty tag', () => {
    expect(normalizeConfigEtag(undefined)).toBeNull();
    expect(normalizeConfigEtag(123)).toBeNull();
    expect(normalizeConfigEtag('')).toBeNull();
    expect(normalizeConfigEtag('W/')).toBeNull();
  });
});

describe('configValuesEqual', () => {
  test('ignores undefined object members and key order', () => {
    expect(configValuesEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(configValuesEqual([{ a: 1 }], [{ a: 1, b: undefined }])).toBe(true);
  });

  test('reports different values', () => {
    expect(configValuesEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(configValuesEqual([1], [1, 2])).toBe(false);
    expect(configValuesEqual(null, {})).toBe(false);
  });
});

describe('writeConfigWithRebase', () => {
  const snapshot = (etag: string, target: unknown, other?: unknown) => ({ etag, target, other });

  test('writes once when the ETag still matches', async () => {
    const reads: string[] = [];
    const writes: string[] = [];
    await writeConfigWithRebase(
      async () => {
        reads.push('read');
        return snapshot('v1', { value: 1 });
      },
      async (current) => {
        writes.push(current.etag);
      },
      (current) => current.target
    );

    expect(reads).toHaveLength(1);
    expect(writes).toEqual(['v1']);
  });

  test('rebases once when the config moved but the target is untouched', async () => {
    let readCount = 0;
    const writes: string[] = [];
    await writeConfigWithRebase(
      async () => {
        readCount += 1;
        return readCount === 1
          ? snapshot('v1', { value: 1 }, 'before')
          : snapshot('v2', { value: 1 }, 'after');
      },
      async (current) => {
        writes.push(current.etag);
        if (current.etag === 'v1') throw preconditionFailed;
      },
      (current) => current.target
    );

    expect(writes).toEqual(['v1', 'v2']);
  });

  test('keeps the conflict when the target itself changed', async () => {
    let readCount = 0;
    const writes: string[] = [];
    const run = writeConfigWithRebase(
      async () => {
        readCount += 1;
        return snapshot(readCount === 1 ? 'v1' : 'v2', { value: readCount });
      },
      async (current) => {
        writes.push(current.etag);
        throw preconditionFailed;
      },
      (current) => current.target
    );

    await expect(run).rejects.toBe(preconditionFailed);
    expect(writes).toEqual(['v1']);
  });

  test('does not retry unrelated failures', async () => {
    let reads = 0;
    const failure = Object.assign(new Error('server error'), { status: 500 });
    const run = writeConfigWithRebase(
      async () => {
        reads += 1;
        return snapshot('v1', { value: 1 });
      },
      async () => {
        throw failure;
      },
      (current) => current.target
    );

    await expect(run).rejects.toBe(failure);
    expect(reads).toBe(1);
  });
});

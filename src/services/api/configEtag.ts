/**
 * Config writes are conditional on the ETag of the document they were built
 * from. A concurrent save (another tab, the TUI, or the backend rewriting the
 * file) moves that ETag, and the backend then rejects the write with 412.
 */

/**
 * Reads the config ETag a proxy returned. Ingresses (Cloudflare, nginx and other
 * re-encoding proxies) downgrade the backend's strong tag to a weak one, and the
 * backend rejects `W/"..."` as an If-Match precondition, so compare on its opaque
 * part. A tag that a proxy derived from the same origin response still identifies
 * that response version.
 */
export const normalizeConfigEtag = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const strong = trimmed.startsWith('W/') ? trimmed.slice(2).trim() : trimmed;
  return strong || null;
};

export const isConfigConflict = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'status' in error &&
  (error as { status?: unknown }).status === 412;

/** Deep equality for JSON config values; undefined object members are ignored. */
export const configValuesEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => configValuesEqual(value, b[index]));
  }
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null ||
    Array.isArray(a) ||
    Array.isArray(b)
  ) {
    return false;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter((key) => left[key] !== undefined);
  return (
    keys.length === Object.keys(right).filter((key) => right[key] !== undefined).length &&
    keys.every((key) => key in right && configValuesEqual(left[key], right[key]))
  );
};

/**
 * Runs a conditional read-modify-write, rebasing once when a concurrent save
 * moved the ETag but left the region this edit targets untouched. A real edit to
 * that region keeps the conflict so the caller re-reads instead of overwriting it.
 */
export async function writeConfigWithRebase<T>(
  read: () => Promise<T>,
  write: (snapshot: T) => Promise<void>,
  target: (snapshot: T) => unknown
): Promise<void> {
  const first = await read();
  try {
    await write(first);
    return;
  } catch (error) {
    if (!isConfigConflict(error)) throw error;
    const retry = await read();
    if (!configValuesEqual(target(first), target(retry))) throw error;
    await write(retry);
  }
}

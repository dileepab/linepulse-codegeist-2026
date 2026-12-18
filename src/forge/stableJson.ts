/**
 * JSON text with the keys of every object in sorted order. Forge KVS can hand back a saved object with
 * its keys in another order (on the live site they come back sorted), so a hash or identity key built
 * with plain JSON.stringify changes between a save and the next load; one built with this does not.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        )
      : v
  );
}

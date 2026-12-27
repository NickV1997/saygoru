/**
 * Browser settings used to be saved under the product's old name ("office." and "office:"
 * keys). Move them to the "saygoru" names once, before anything reads them, so drafts, layout
 * and the chosen workspace survive the rename. Imported first by main.tsx.
 */
const LEGACY_PREFIX = "office";
const PREFIX = "saygoru";

export function moveLegacyStorage(storage: Storage): number {
  const legacy: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(`${LEGACY_PREFIX}.`) || key?.startsWith(`${LEGACY_PREFIX}:`)) {
      legacy.push(key);
    }
  }
  for (const key of legacy) {
    const renamed = PREFIX + key.slice(LEGACY_PREFIX.length);
    const value = storage.getItem(key);
    if (value !== null && storage.getItem(renamed) === null) storage.setItem(renamed, value);
    storage.removeItem(key);
  }
  return legacy.length;
}

try {
  moveLegacyStorage(window.localStorage);
  moveLegacyStorage(window.sessionStorage);
} catch {
  // Storage blocked (private mode, sandboxed frame): nothing saved to move.
}

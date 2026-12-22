// A collection update replaces the entire map. Keep values owned by other
// extensions and omit the update altogether when none of our fields changed.
export function collectionFieldChanges(
  fields: readonly { key: string }[],
  draft: Record<string, string>,
  original: Record<string, string> = {},
): Record<string, string> | undefined {
  const next = { ...original };
  let changed = false;
  for (const { key } of fields) {
    if (!Object.hasOwn(draft, key)) continue;
    const value = draft[key].trim();
    if (value === (Object.hasOwn(original, key) ? original[key] : "")) continue;
    if (value) next[key] = value;
    else delete next[key];
    changed = true;
  }
  return changed ? next : undefined;
}

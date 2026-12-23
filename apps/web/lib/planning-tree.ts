export const planningNodeWidth = 225;
const columnGap = 30;
const rowGap = 10;
const singleLineHeight = 66;

type Branch = { parent: string | null; level: number };

/** Entries arrive parent first, with points from different branches potentially interleaved. */
export function layoutPlanningTree(entries: [string, Branch][], heights: ReadonlyMap<string, number>) {
  const children = new Map<string, string[]>();
  const positions = new Map<string, { x: number; y: number }>();
  const heightOf = (id: string) => heights.get(id) ?? singleLineHeight;
  let width = 0;
  for (const [id, branch] of entries) {
    children.set(id, []);
    if (branch.parent) children.get(branch.parent)!.push(id);
    width = Math.max(width, branch.level * (planningNodeWidth + columnGap) + planningNodeWidth);
  }

  // Reserve a contiguous band for each subtree, even when its parent wraps onto more lines.
  const spans = new Map<string, number>();
  const childSpans = new Map<string, number>();
  for (let index = entries.length - 1; index >= 0; index--) {
    const [id] = entries[index];
    const group = children.get(id)!;
    const occupied = group.reduce((sum, child) => sum + spans.get(child)!, 0)
      + Math.max(0, group.length - 1) * rowGap;
    childSpans.set(id, occupied);
    spans.set(id, Math.max(occupied, heightOf(id)));
  }
  const tops = new Map<string, number>();
  let firstLeafX: number | undefined;
  for (const [id, branch] of entries) {
    const start = tops.get(id) ?? 0;
    const center = start + spans.get(id)! / 2;
    const x = branch.level * (planningNodeWidth + columnGap);
    if (!children.get(id)!.length) firstLeafX ??= x;
    // For tall branches keep the label within the first three rows of its children.
    const y = Math.min(center - heightOf(id) / 2, start + 2 * (singleLineHeight + rowGap));
    positions.set(id, { x, y });
    let top = center - childSpans.get(id)! / 2;
    for (const child of children.get(id)!) {
      tops.set(child, top);
      top += spans.get(child)! + rowGap;
    }
  }
  return { positions, width, height: spans.get("root") ?? 0, firstLeafX: firstLeafX ?? 0 };
}

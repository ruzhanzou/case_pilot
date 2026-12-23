export function modulePath(value: string): string {
  return value.split("/").map((part) => part.trim()).filter(Boolean).join("/");
}

export function moduleAncestors(value: string): string[] {
  const parts = modulePath(value).split("/").filter(Boolean);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

export function isModuleWithin(value: string, parent: string): boolean {
  const path = modulePath(value);
  const root = modulePath(parent);
  return path === root || path.startsWith(`${root}/`);
}

type PlanningOwner = { feature_point_ids: string[]; primary_feature_id?: string };

/** Match planned_module: legacy plans use feature declaration order, not reference order. */
export function planningFeature<T extends { id: string }>(features: readonly T[], point: PlanningOwner) {
  return point.primary_feature_id != null
    ? features.find(feature => feature.id === point.primary_feature_id)
    : features.find(feature => point.feature_point_ids.includes(feature.id));
}

function appendSegment(parts: string[], value: string) {
  const part = value.trim().replaceAll("/", "／");
  if (part && parts.at(-1) !== part) parts.push(part);
}

export function planningFeaturePath(feature: { module: string; name: string }) {
  const parts = modulePath(feature.module).split("/").filter(Boolean);
  appendSegment(parts, feature.name);
  return parts;
}

/** Collapse only paths produced by the legacy planner; leave custom modules intact. */
export function planningModuleAliases(plan?: {
  feature_points: { id: string; module: string; name: string }[];
  test_points: (PlanningOwner & { scenario?: string; title: string })[];
}): Record<string, string> {
  const aliases: Record<string, string> = {};
  if (!plan) return aliases;
  for (const point of plan.test_points) {
    const feature = planningFeature(plan.feature_points, point);
    if (!feature) continue;
    const parts = planningFeaturePath(feature);
    const canonical = parts.join("/");
    appendSegment(parts, point.scenario ?? "");
    appendSegment(parts, point.title);
    aliases[parts.join("/")] = canonical;
  }
  return aliases;
}

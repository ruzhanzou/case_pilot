import type { TestCaseInput } from "./casepilot-api";
import type { PlanPoint } from "./candidate-planning";

export type PlanCase = {
  key: string;
  label: string;
  state: "draft" | "formal" | "historical" | "stale" | "source" | "adopted";
  target?: string;
  preview?: Pick<TestCaseInput, "preconditions" | "steps" | "priority">;
};

export type TreePoint = PlanPoint & {
  detail?: string;
  badge?: { label: string; tone: "covered" | "review" | "invalid" | "missing" | "pending" };
  cases?: PlanCase[];
  scene?: string;
  platform?: string;
  status?: "covered" | "missing" | "partial" | "unknown";
};

export type PlanNode = {
  id: string;
  kind: "root" | "feature" | "point" | "case";
  label: string;
  detail?: string;
  status?: TreePoint["status"];
  link?: PlanCase;
  badge?: TreePoint["badge"];
  priority?: TestCaseInput["priority"];
  count: number;
  pointKeys: string[];
  children: PlanNode[];
};

const normalized = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase();

/** Keep branch order and the original point→case edges even for repeated display labels. */
export function buildPlanTree(title: string, points: TreePoint[], search = "", branchId?: string) {
  const root: PlanNode = { id: "root", kind: "root", label: title, count: 0, pointKeys: [], children: [] };
  const branches = new Map<string, PlanNode>();
  const query = normalized(search);
  for (const point of points) {
    const { feature, cases = [] } = point;
    const requirements = feature?.requirements?.join(" · ");
    if (query && !normalized([title, feature?.name, requirements, point.scene, point.platform, point.label, point.detail,
      ...cases.map(item => item.label)].join(" ")).includes(query)) continue;
    let parent = root;
    root.count++;
    root.pointKeys.push(point.key);
    if (feature) {
      const path = feature.path?.length ? feature.path : [feature.name];
      for (let i = 0; i < path.length; i++) {
        const leaf = i === path.length - 1;
        const id = leaf ? "feature:" + feature.key : "module:" + JSON.stringify(path.slice(0, i + 1));
        let branch = branches.get(id);
        if (!branch) {
          branch = { id, kind: "feature", label: path[i], count: 0, pointKeys: [], children: [],
            detail: leaf ? requirements : undefined, status: point.status };
          parent.children.push(branch);
          branches.set(id, branch);
        }
        branch.count++;
        branch.pointKeys.push(point.key);
        parent = branch;
      }
    }
    parent.children.push({
      id: "point:" + point.key, kind: "point", label: point.label, detail: point.detail, badge: point.badge, count: cases.length, pointKeys: [point.key],
      ...(cases.length === 1 && cases[0].preview ? { priority: cases[0].preview.priority } : {}),
      children: cases.map(link => ({
        id: "case:" + JSON.stringify([point.key, link.key]), kind: "case", label: link.label, link,
        count: 0, pointKeys: [], children: [],
      })),
    });
  }
  if (!branchId) return root;
  const branch = branches.get(branchId);
  return { ...root, count: branch?.count ?? 0, pointKeys: branch?.pointKeys ?? [], children: branch ? [branch] : [] };
}

// Older previews stored the original headings only in the assistant message.
// Recover a display grouping only on a complete, unambiguous title match.
// Neither headings nor list positions identify a test point or a case.
export function previewSections(content: string, labels: string[]): Map<string, string> | undefined {
  const wanted = new Set(labels);
  if (!content || wanted.size !== labels.length) return;
  let heading = "";
  let fence = "";
  const sections = new Map<string, string>();
  for (const line of content.split(/\r?\n/)) {
    const marker = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = "";
      continue;
    }
    if (fence) continue;
    const header = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (header) {
      heading = header[1].replace(/^\*\*(.+)\*\*$/, "$1");
      continue;
    }
    const title = /^\s*(?:\d+[.)、]|[-*+])\s+\*\*(.+?)\*\*/.exec(line)?.[1].trim();
    if (!title || !wanted.has(title)) continue;
    if (!heading || sections.has(title)) return;
    sections.set(title, heading);
  }
  if (sections.size === wanted.size && new Set(sections.values()).size > 1) return sections;
}

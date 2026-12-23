import { candidateBrief } from './candidate-planning';
import { planningFeature } from './case-module-tree';
import type { ConversationDto, TestCaseDto, WorkspaceCandidateDto } from './casepilot-api';

type Hint = { feature?: string; platform?: string; point?: string };
type PickLabel = (english: string, chinese: string) => string;
type CaseRow = Pick<TestCaseDto, 'id' | 'case_type'>;

// A displayed case may belong to an older plan. Use its own generation or
// exact adoption receipt, never the brief currently open in the workspace.
export function caseMapHints(
  conversation: ConversationDto | null, drafts: WorkspaceCandidateDto[],
  adopted: ReadonlyMap<string, WorkspaceCandidateDto>, points: ReadonlyMap<string, string>,
) {
  const hints = new Map<string, Hint>();
  function add(id: string, draft: WorkspaceCandidateDto) {
    const { snapshot } = draft;
    let feature = snapshot.test_feature?.trim();
    if (!feature && conversation && !draft.ref.startsWith('codex-') && snapshot.test_point_ids?.length) {
      const plan = candidateBrief(conversation, draft)?.content.planning;
      const ids = new Set(snapshot.test_point_ids);
      const owners = plan?.test_points?.filter(point => ids.has(point.id))
        .map(point => planningFeature(plan.feature_points ?? [], {
          primary_feature_id: point.primary_feature_id, feature_point_ids: point.feature_point_ids ?? [],
        }));
      if (owners?.length === ids.size && new Set(owners).size === 1) feature = owners[0]?.name?.trim();
    }
    const point = points.get(id);
    const tag = snapshot.tags?.[0]?.trim();
    const platform = tag && point?.startsWith(tag + ' · ') ? tag : undefined;
    hints.set(id, { feature, point, platform });
  }
  for (const draft of drafts) add(draft.id, draft);
  for (const [id, draft] of adopted) add(id, draft);
  return hints;
}

// Fold related, explicit test types for the diagram only. Do not classify a
// case from its title, steps, priority, or free-form tags.
const categories = [
  [['Function & interaction', '功能与交互'], ['Function & validation', '功能与校验'],
    '功能|功能性|输入校验|参数校验|边界|校验|functional|functionality|validation|input validation|boundary'],
  [['Function & interaction', '功能与交互'], ['UI & navigation', '界面与导航'],
    '导航|易用性|可用性|交互|界面|ui|ux|navigation|usability|interaction'],
  [['Sessions & security', '会话与安全'], ['Identity & sessions', '身份与会话'],
    '授权|鉴权|认证|权限|会话|时效性|authorization|authentication|permissions|session|sessions|expiration'],
  [['Sessions & security', '会话与安全'], ['Data protection', '数据保护'],
    '安全|安全性|隐私|数据隔离|数据安全|privacy|data isolation|security|data security'],
  [['Stability & compatibility', '稳定性与兼容性'], ['Reliability & errors', '可靠性与异常'],
    '网络|异常|容错|稳定性|可靠性|network|exception|negative|error handling|stability|reliability'],
  [['Stability & compatibility', '稳定性与兼容性'], ['Platform behavior', '平台与生命周期'],
    '生命周期|兼容性|兼容|跨平台|lifecycle|compatibility|cross-platform'],
] as const;
const byType = new Map(categories.flatMap(category =>
  category[2].split('|').map(type => [type, category] as const)));

function groupsForType(type: string, pick: PickLabel) {
  const key = type.toLowerCase().replace(/(?:测试(?:用例)?| tests?)$/, '').trim();
  const group = byType.get(key);
  return {
    family: group && pick(group[0][0], group[0][1]),
    category: group && pick(group[1][0], group[1][1]),
  };
}

export function testTypeBranch(type: string, pick: PickLabel) {
  return groupsForType(type, pick).category ?? type;
}

type Branch = { id: string; parent?: string; title: string; count: number; depth: number };
type Leaf<T> = { row: T; parent?: string; labels: string[] };

// Insert read-only branches below real modules, up to three levels in total.
// Keep leaves in tree order so keyboard navigation follows the visual order.
export function caseMapBranches<T extends CaseRow>(
  module: string, rows: T[], hints: ReadonlyMap<string, Hint> | undefined, pick: PickLabel,
) {
  const branches: Branch[] = [];
  const leaves: Leaf<T>[] = [];
  const parts = module.split('/').map(part => part.normalize('NFKC'));
  const dimensions = ['feature', 'family', 'category', 'type', 'platform'] as const;
  const entries = rows.map(row => {
    const { feature, platform } = hints?.get(row.id) ?? {};
    const type = row.case_type?.trim() ?? "";
    return { row, feature, platform, type, ...groupsForType(type, pick) };
  });

  function visit(items: typeof entries, labels: string[], parent?: string, start = 0) {
    if (parts.length + labels.length < 3) {
      for (let i = start; i < dimensions.length; i++) {
        const dimension = dimensions[i];
        const groups = new Map<string, typeof entries>();
        const direct: typeof entries = [];
        for (const item of items) {
          const value = item[dimension];
          if (!value || parts.includes(value.normalize('NFKC')) || labels.includes(value)) {
            direct.push(item);
          } else {
            const group = groups.get(value) ?? [];
            group.push(item);
            groups.set(value, group);
          }
        }
        // Explicit features are meaningful even with a single case. Inferred
        // levels must split the branch into multiple useful groups.
        if (!groups.size || (dimension !== 'feature' && [...groups.values()].filter(group => group.length > 1).length < 2)) continue;
        for (const [title, group] of groups) {
          if (dimension !== 'feature' && group.length === 1) {
            direct.push(group[0]);
            continue;
          }
          const id = 'group-' + encodeURIComponent(JSON.stringify([module, ...labels, title]));
          branches.push({ id, parent, title, count: group.length, depth: labels.length + 1 });
          visit(group, [...labels, title], id, i + 1);
        }
        for (const { row } of direct) leaves.push({ row, parent, labels });
        return;
      }
    }
    for (const { row } of items) leaves.push({ row, parent, labels });
  }
  visit(entries, []);
  return { branches, leaves };
}

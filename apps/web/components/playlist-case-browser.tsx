"use client";

import { ChevronRight, PencilLine, Play, Search, X } from "lucide-react";
import { useState } from "react";
import { CaseAutomationDetails, CaseIdentifier } from "@/components/case-automation";
import { CaseFilterBar } from "@/components/case-filter-bar";
import type { PlaylistDto, TestCaseDto } from "@/lib/casepilot-api";
import { emptyCaseSearch, hasCaseSearch, matchesCaseCriteria, type CaseSearchCriteria } from "@/lib/case-search";
import { useI18n } from "@/lib/i18n";

export function PlaylistFilters({ value, onChange, collectionNames }: {
  value: CaseSearchCriteria;
  onChange: (next: CaseSearchCriteria) => void;
  collectionNames: Map<string, string>;
}) {
  const { pick } = useI18n();
  return <CaseFilterBar value={value.filters} onChange={filters => onChange({ ...value, filters })}
    onClearExtra={hasCaseSearch(value) || value.query ? () => onChange(emptyCaseSearch) : undefined}>
    <div className="playlist-search">
      <Search size={16} aria-hidden />
      <input value={value.query} onChange={event => onChange({ ...value, query: event.target.value })}
        aria-label={pick("Search cases", "搜索用例")}
        placeholder={pick("Search collection, name, ID, module, or tag", "搜索用例集合、名称、编号、模块或标签")} />
      {value.query && <button type="button" aria-label={pick("Clear search", "清空搜索")}
        onClick={() => onChange({ ...value, query: "" })}><X size={15} /></button>}
    </div>
    <select aria-label={pick("Collection", "用例集合")} value={value.collectionId}
      onChange={event => onChange({ ...value, collectionId: event.target.value })}>
      <option value="">{pick("All collections", "全部集合")}</option>
      {Array.from(collectionNames, ([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select>
    <select aria-label={pick("Priority", "优先级")} value={value.priority}
      onChange={event => onChange({ ...value, priority: event.target.value as CaseSearchCriteria["priority"] })}>
      <option value="">{pick("All priorities", "全部优先级")}</option>
      {["P0", "P1", "P2"].map(priority => <option key={priority}>{priority}</option>)}
    </select>
    <select aria-label={pick("Automation", "自动化状态")} value={value.automation}
      onChange={event => onChange({ ...value, automation: event.target.value as CaseSearchCriteria["automation"] })}>
      <option value="">{pick("All modes", "全部自动化状态")}</option>
      <option value="automated">{pick("Automated", "自动化")}</option>
      <option value="manual">{pick("Manual", "手动")}</option>
    </select>
  </CaseFilterBar>;
}

export function PlaylistCaseSummary({ item, compact }: { item: TestCaseDto; compact?: boolean }) {
  const metadata = [item.module, item.case_type, ...item.tags.map(tag => `#${tag}`)].filter(Boolean).join(" · ");
  return <span className="playlist-case-summary">
    <strong title={item.title}>{item.title}</strong>
    <small>
      <b data-priority={item.priority}>{item.priority}</b>
      <code><CaseIdentifier item={item} /></code>
      {!compact && <span title={metadata}>v{item.revision_number}{metadata && ` · ${metadata}`}</span>}
    </small>
  </span>;
}

export function PlaylistCasePreview({ item }: { item: TestCaseDto }) {
  const { pick } = useI18n();
  return <div className="playlist-preview">
    {item.description && <p>{item.description}</p>}
    {item.preconditions.length > 0 && <p><strong>{pick("Preconditions", "前置条件")}</strong> {item.preconditions.join(" / ")}</p>}
    {item.steps.map((step, index) => <p key={index}>{index + 1}. {step.action} → {step.expected}</p>)}
    <CaseAutomationDetails item={item} />
  </div>;
}

export function PlaylistDetails({ playlist, collectionNames, onEdit }: {
  playlist: PlaylistDto;
  collectionNames: Map<string, string>;
  onEdit: () => void;
}) {
  const { pick } = useI18n();
  const [criteria, setCriteria] = useState(emptyCaseSearch);
  const filtered = hasCaseSearch(criteria);
  const rows = playlist.cases.filter(({ test_case, available }) => !filtered ||
    (available && test_case && matchesCaseCriteria(test_case, criteria, collectionNames)));
  const blocked = playlist.unavailable_case_ids.length > 0 || !playlist.case_count;
  const sources = playlist.source_collection_names.join(" · ");
  return <section className="playlist-details">
    <header className="playlist-heading">
      <div>
        <h2>{playlist.name}</h2>
        <p title={sources}>{sources}</p>
      </div>
      <div className="playlist-actions">
        <button className="management-button" type="button" onClick={onEdit}><PencilLine size={15} />
          {blocked ? pick("Fix unavailable cases", "处理不可用用例") : pick("Edit playlist", "编辑清单")}
        </button>
        {!blocked && <a className="management-button management-button--primary" href={`/executions/new/${encodeURIComponent(playlist.id)}`}>
          <Play size={15} />{pick("Create task", "创建执行任务")}
        </a>}
      </div>
    </header>
    <PlaylistFilters value={criteria} onChange={setCriteria} collectionNames={collectionNames} />
    <div className="playlist-section-heading">
      <strong>{pick("Execution order", "执行顺序")}</strong>
      <span role="status">{pick(`${rows.length} of ${playlist.case_count} cases`, `显示 ${rows.length} / ${playlist.case_count} 条`)}</span>
      {filtered && <span>{pick("Filters only change this view. Tasks use the entire playlist.", "筛选仅影响当前视图，创建任务会使用完整清单。")}</span>}
    </div>
    {!rows.length && <p className="playlist-placeholder">{pick("No matching cases", "没有匹配的用例")}</p>}
    <ol className="playlist-detail-list">
      {rows.map(({ case_id, position, test_case: item, available }) =>
        <li key={case_id} value={position + 1}>
          {item && available ? <details>
            <summary>
              <PlaylistCaseSummary item={item} />
              <ChevronRight size={16} />
            </summary>
            <PlaylistCasePreview item={item} />
          </details> : <strong className="playlist-warning">{pick("Unavailable", "用例不可用")} · {case_id}</strong>}
        </li>)}
    </ol>
  </section>;
}

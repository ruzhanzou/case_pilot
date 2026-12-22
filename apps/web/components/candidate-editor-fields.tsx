"use client";

import { useEffect, useRef } from "react";
import { CaseContentFields } from "@/components/case-content-fields";
import type { AgentTestCaseDraft, WorkspaceCandidateDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import styles from "./candidate-editor-fields.module.css";

export function canSaveCandidate({ snapshot }: WorkspaceCandidateDto) {
  return Boolean(snapshot.title.trim()) && snapshot.steps.some(step => step.action.trim()) &&
    snapshot.steps.some(step => step.expected.trim());
}

export function CandidateEditorFields({ candidate, onChange, focusTitle = false }: {
  candidate: WorkspaceCandidateDto;
  onChange: (draft: WorkspaceCandidateDto) => void;
  focusTitle?: boolean;
}) {
  const { pick } = useI18n();
  const { snapshot } = candidate;
  const title = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusTitle) title.current?.focus();
  }, [candidate.id, focusTitle]);
  const update = (patch: Partial<AgentTestCaseDraft>) => {
    onChange({ ...candidate, snapshot: { ...snapshot, ...patch } });
  };

  return <>
    <label>
      {pick("Title", "标题")}
      <input ref={title} value={snapshot.title} onChange={event => update({ title: event.target.value })} />
    </label>
    <div className={styles.classification}>
      <label>
        {pick("Module", "模块")}
        <input value={snapshot.module} onChange={event => update({ module: event.target.value })} />
      </label>
      <label>
        {pick("Priority", "优先级")}
        <select value={snapshot.priority} onChange={event => update({ priority: event.target.value as AgentTestCaseDraft["priority"] })}>
          <option value="P0">P0</option>
          <option value="P1">P1</option>
          <option value="P2">P2</option>
        </select>
      </label>
    </div>
    <label>
      {pick("Preconditions (one per line)", "前置条件（每行一条）")}
      <textarea rows={3} value={snapshot.preconditions.join("\n")}
        onChange={event => update({ preconditions: event.target.value.split("\n") })} />
    </label>
    <CaseContentFields key={`${candidate.id}-${candidate.version}`} steps={snapshot.steps}
      onChange={steps => update({ steps })} />
  </>;
}

"use client";

import { useId } from "react";
import { useI18n } from "@/lib/i18n";

export function KnowledgeSearchToggle({ available, checked, disabled, onToggle }: {
  available: boolean | undefined;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const { pick } = useI18n();
  const descriptionId = useId();
  const label = pick("Search knowledge base", "搜索知识库");
  return (
    <button
      type="button" role="switch" className="knowledge-search-toggle"
      aria-label={label} aria-checked={available === true && checked}
      aria-describedby={available === true ? undefined : descriptionId}
      disabled={disabled || available !== true} onClick={onToggle}
    >
      <span>{label}</span>
      {available !== true && (
        <small id={descriptionId} className="knowledge-search-toggle__status">
          {available === false ? pick("Not configured", "暂未配置") : pick("Checking availability…", "正在检查…")}
        </small>
      )}
      <span className="knowledge-search-toggle__track" aria-hidden="true" />
    </button>
  );
}

"use client";

import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { caseFilterFields, type CaseFilters, type FilterCondition } from "@/lib/case-filters";
import { useI18n } from "@/lib/i18n";

type Props<Field extends string> = {
  value: CaseFilters<Field>;
  onChange: (next: CaseFilters<Field>) => void;
  onClearExtra?: () => void;
  fields?: readonly (readonly [Field, string, string])[];
  statuses?: { value: string; en: string; zh: string }[];
  choices?: Partial<Record<Field, Record<string, readonly [string, string]>>>;
  children?: ReactNode;
  summary?: ReactNode;
};

export function CaseFilterBar<Field extends string>({
  value, onChange, onClearExtra, fields, statuses, choices, children, summary,
}: Props<Field>) {
  const { pick } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const rowsId = useId();
  const options = fields ?? caseFilterFields;
  const { conditions, mode } = value;
  const update = (id: number, patch: Partial<FilterCondition<Field>>) =>
    onChange({ ...value, conditions: conditions.map(row => row.id === id ? { ...row, ...patch } : row) });
  const add = () => {
    const id = (conditions.at(-1)?.id ?? 0) + 1;
    onChange({ ...value, conditions: [...conditions, {
      id, field: options[0][0] as Field, operator: "contains", value: "",
    }] });
    setExpanded(true);
    requestAnimationFrame(() => document.getElementById(rowsId)?.lastElementChild?.scrollIntoView({ block: "nearest" }));
  };

  return <section className="case-filters" aria-label={pick("Case filters", "用例筛选")}>
    <div className="case-filters__toolbar">
      {children}
      {conditions.length > 1 && <select aria-label={pick("Filter combination", "条件组合方式")} value={mode}
        onChange={event => onChange({ ...value, mode: event.target.value as CaseFilters["mode"] })}>
        <option value="and">{pick("AND · Match all", "AND · 满足全部条件")}</option>
        <option value="or">{pick("OR · Match any", "OR · 满足任一条件")}</option>
      </select>}
      <button type="button" className="management-button" onClick={add}>
        <Plus size={14} />{pick("Add filter", "添加条件")}
      </button>
      {conditions.length > 0 && <button type="button" className="management-button"
        aria-expanded={expanded} aria-controls={rowsId} onClick={() => setExpanded(!expanded)}>
        {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        {expanded
          ? pick(`Collapse (${conditions.length})`, `收起条件 (${conditions.length})`)
          : pick(`Expand (${conditions.length})`, `展开条件 (${conditions.length})`)}
      </button>}
      {(conditions.length > 0 || onClearExtra) && <button type="button" className="management-button"
        onClick={() => { onChange({ conditions: [], mode: "and" }); onClearExtra?.(); }}>
        {pick("Clear filters", "清空筛选")}
      </button>}
      {summary && <span role="status">{summary}</span>}
    </div>
    {conditions.length > 0 && <div id={rowsId} className="case-filters__rows" hidden={!expanded}>
      {conditions.map(({ id, field, operator, value }, index) => {
        const values = choices?.[field];
        const label = pick(`Filter ${index + 1} value`, `条件 ${index + 1} 值`);
        return <div className="case-filters__row" key={id}>
          <span>{index === 0 ? pick("Where", "条件") : mode.toUpperCase()}</span>
          <select aria-label={pick(`Filter ${index + 1} field`, `条件 ${index + 1} 字段`)} value={field}
            onChange={event => update(id, { field: event.target.value as Field, value: "" })}>
            {options.map(([key, en, zh]) => <option key={key} value={key}>{pick(en, zh)}</option>)}
          </select>
          <select aria-label={pick(`Filter ${index + 1} operator`, `条件 ${index + 1} 运算符`)} value={operator}
            onChange={event => update(id, { operator: event.target.value as FilterCondition["operator"] })}>
            <option value="contains">{pick("CONTAINS", "CONTAINS · 包含")}</option>
            <option value="not_contains">{pick("NOT CONTAINS", "NOT CONTAINS · 不包含")}</option>
            <option value="equals">{pick("EQUALS", "EQUALS · 等于")}</option>
            <option value="not_equals">{pick("NOT EQUALS", "NOT EQUALS · 不等于")}</option>
          </select>
          {values || field === "status" || field === "priority" ?
            <select aria-label={label} value={value} onChange={event => update(id, { value: event.target.value })}>
              <option value="">{pick("Choose a value", "请选择")}</option>
              {values ? Object.entries(values).map(([key, [en, zh]]) =>
                <option key={key} value={key}>{pick(en, zh)}</option>)
                : field === "status" ? statuses?.map(option =>
                <option key={option.value} value={option.value}>{pick(option.en, option.zh)}</option>)
                : ["P0", "P1", "P2"].map(key => <option key={key}>{key}</option>)}
            </select> :
            <input aria-label={label} value={value} placeholder={pick("Enter a value", "输入筛选内容")}
              onChange={event => update(id, { value: event.target.value })} />}
          <button type="button" className="management-button" aria-label={pick(`Remove filter ${index + 1}`, `删除条件 ${index + 1}`)}
            onClick={() => onChange({ mode, conditions: conditions.filter(row => row.id !== id) })}><Trash2 size={14} /></button>
        </div>;
      })}
      <small>{statuses
        ? pick("Empty conditions are ignored. Assignee selection applies to all results.", "忽略空条件。执行人筛选始终作用于全部结果。")
        : pick("Empty conditions are ignored.", "忽略空条件。")}</small>
    </div>}
  </section>;
}

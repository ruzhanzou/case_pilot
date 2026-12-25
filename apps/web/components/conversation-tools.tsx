"use client";

import { BookSearch, ChevronDown, Plug, SlidersHorizontal, Wrench, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import type { ConversationTool, GenerationModelsDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import styles from "./conversation-tools.module.css";

const knowledgeKey = "search_internal_knowledge";

export type ToolCapabilities = {
  spaceId?: string;
  agent?: boolean;
  directGeneration?: boolean;
  knowledge: boolean;
  dictation?: boolean;
  dictationFormat?: GenerationModelsDto["dictation_format"];
  tools: ConversationTool[];
  projects?: GenerationModelsDto["internal_projects"];
  failed?: boolean;
};

export function toolCapabilities(spaceId: string | undefined, result?: GenerationModelsDto): ToolCapabilities {
  return {
    spaceId,
    agent: result?.workbench_agent_enabled,
    directGeneration: result?.direct_generation_available ??
      result?.models.some(model => model.provider === "Codex App Server"),
    dictation: result?.dictation_available,
    dictationFormat: result?.dictation_format,
    // Ordinary generation uses the local index. Codex reports the authorized MCP explicitly.
    knowledge: !!result && (result.knowledge_search_available ??
      !result.models.some(model => model.provider === "Codex App Server")),
    tools: result?.available_tools ?? [],
    projects: result?.internal_projects,
    failed: !result,
  };
}

const preferenceChanges = "casepilot:composer-preference";
const memoryOnly = new Map<string, boolean>();

function subscribePreference(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(preferenceChanges, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(preferenceChanges, notify);
  };
}

// Only the preference persists. Sources, selections and tool permissions never come from storage.
function usePreference(name: string, accountId: string, spaceId?: string) {
  const key = `casepilot.${name}.v1:${accountId}:${spaceId}`;
  const enabled = useSyncExternalStore(subscribePreference, () => {
    if (!spaceId) return false;
    if (memoryOnly.has(key)) return memoryOnly.get(key) === true;
    try { return localStorage.getItem(key) === "1"; } catch { return false; }
  }, () => false);
  const change = (next: boolean) => {
    if (!spaceId) return;
    try {
      if (next) localStorage.setItem(key, "1");
      else localStorage.removeItem(key);
      memoryOnly.delete(key);
    } catch {
      memoryOnly.set(key, next);
    }
    window.dispatchEvent(new Event(preferenceChanges));
  };
  return { enabled, change };
}

// Keep a draft's tool choices through the first upload, first send and collection handoff.
export function useToolPreferences(accountId: string, spaceId?: string) {
  const reuse = usePreference("prefer-existing", accountId, spaceId);
  const plan = usePreference("review-points", accountId, spaceId);
  const [choice, setChoice] = useState<{spaceId?: string; conversationId?: string; names: string[]}>();
  return {
    reuse, plan,
    bindDraft(id: string) {
      setChoice(current => current && current.spaceId === spaceId && !current.conversationId
        ? { ...current, conversationId: id } : current);
    },
    forConversation(conversationId?: string) {
      return {
        names: choice && choice.spaceId === spaceId && choice.conversationId === conversationId
          ? choice.names : [],
        change: (names: string[]) => setChoice({ spaceId, conversationId, names }),
      };
    },
  };
}

export type ToolPreferences = ReturnType<typeof useToolPreferences>;

export function composerTools(
  capabilities: ToolCapabilities | undefined,
  preference: ReturnType<ToolPreferences["forConversation"]>,
  { collection, selectionReady, contextOnly }: { collection?: boolean; selectionReady?: boolean; contextOnly: boolean },
) {
  const items = (capabilities?.tools ?? []).filter(tool => tool.scope === "space" || collection);
  const selectable = items.filter(tool => !contextOnly && (tool.scope !== "selection" || selectionReady));
  const enabledToolNames = selectable.map(tool => tool.name).filter(name => preference.names.includes(name));
  const useSpaceKnowledge = !!capabilities?.knowledge && preference.names.includes(knowledgeKey);
  const available = selectable.map(tool => tool.name);
  const enabled = [...enabledToolNames];
  if (capabilities?.knowledge) available.unshift(knowledgeKey);
  if (useSpaceKnowledge) enabled.unshift(knowledgeKey);
  const change = (names: string[]) => preference.change([
    ...preference.names.filter(name => !available.includes(name)), ...names,
  ]);
  return { items, available, enabled, change, enabledToolNames, useSpaceKnowledge, contextOnly,
    knowledge: capabilities?.knowledge, failed: capabilities?.failed };
}

export function PlanSwitch({ preference, disabled }: {
  preference: ToolPreferences["plan"]; disabled: boolean;
}) {
  const { pick } = useI18n();
  return <button type="button" className={styles.context} role="switch"
    aria-checked={preference.enabled} disabled={disabled}
    onClick={() => preference.change(!preference.enabled)}
    title={pick("Turn on to review test points first. Otherwise simple requests go straight to drafts.",
      "关闭时简单需求直接生成候选用例，开启后可先调整测试点和生成范围。")}>
    <span className={styles.track} aria-hidden="true" />
    {pick("Review test points first", "先确认测试点")}
  </button>;
}

export function ContextPrepare({ checked, disabled, onToggle }: {
  checked: boolean; disabled: boolean; onToggle: () => void;
}) {
  const { pick } = useI18n();
  return (
    <button type="button" className={styles.context} role="switch"
      aria-checked={checked} disabled={disabled} onClick={onToggle}
      title={disabled && !checked ? pick("Available when drafting from requirements", "从需求新建时可用")
        : pick("Clarify requirements before drafting cases", "先梳理需求，确认后再生成用例")}>
      <span className={styles.track} aria-hidden="true" />
      {pick("Clarify first", "先梳理需求")}
    </button>
  );
}

export function ConversationTools({ tools, disabled, reuse, projectPicker, caseActions, children }: {
  tools: ReturnType<typeof composerTools>; disabled: boolean; reuse?: ToolPreferences["reuse"]; children?: ReactNode;
  projectPicker?: ReactNode;
  caseActions?: (close: () => void) => ReactNode;
}) {
  const { pick } = useI18n();
  const [open, setOpen] = useState(false);
  const { enabled, available, change } = tools;
  const label = pick("Tools", "工具");
  const heading = pick("Connected tools", "已接入工具");
  const reuseLabel = pick("Prefer existing cases", "优先复用已有用例");
  const reuseHint = pick(
    "Remembered in this workspace on this browser. Your current request takes priority.",
    "本浏览器会记住当前空间的偏好。每轮优先按你的具体要求处理。",
  );
  const row = (name: string, title: string, description?: string) => {
    const checked = enabled.includes(name);
    const selectable = available.includes(name);
    const detail = selectable ? description : tools.contextOnly
      ? pick("Available in regular conversation", "仅在普通对话中可用")
      : pick("Select saved cases first", "请先勾选正式用例并等待保存");
    return (
      <button type="button" key={name} role="switch" className={styles.row}
        aria-label={title} aria-checked={checked} disabled={!selectable || disabled}
        onClick={() => change(checked ? enabled.filter(item => item !== name) : [...enabled, name])}>
        {name === knowledgeKey ? <BookSearch size={17} /> : <Wrench size={16} />}
        <span>{title}{detail && <small>{detail}</small>}</span>
        <span className={styles.track} aria-hidden="true" />
      </button>
    );
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <span className={styles.controls}>
        <Popover.Trigger asChild>
          <button type="button" aria-label={label} title={label} disabled={disabled}
            className={styles.trigger} data-enabled={!!enabled.length}>
            <SlidersHorizontal size={16} />
            <span>{label}</span>
            {enabled.length > 0 && <b>{enabled.length}</b>}
            <ChevronDown size={14} />
          </button>
        </Popover.Trigger>
        {projectPicker}
        {reuse?.enabled && <button type="button" className={styles.preference}
          aria-label={pick("Turn off preference for existing cases", "关闭优先复用已有用例")}
          title={pick("Turn off for this workspace", "关闭当前空间的复用偏好")}
          onClick={() => reuse.change(false)}>
          {tools.contextOnly ? pick("Reuse paused", "本轮暂停复用") : pick("Prefer existing", "优先复用")} <X size={13} aria-hidden="true" />
        </button>}
      </span>
      <Popover.Portal>
        <Popover.Content side="top" sideOffset={9} align="start" collisionPadding={12}
          className={styles.panel} aria-label={heading}>
          <header>
            <strong>{heading}</strong>
            {available.length > 1 && <button type="button" role="switch"
              aria-checked={enabled.length === available.length} disabled={disabled}
              onClick={() => change(enabled.length === available.length ? [] : available)}>
              {pick("All tools", "全部工具")}<span className={styles.track} aria-hidden="true" />
            </button>}
          </header>
          {tools.failed ? <p role="status">{pick("Couldn't load tools. Refresh to retry.", "工具加载失败，请刷新重试。")}</p>
            : tools.knowledge === undefined ? <p role="status">{pick("Checking tools…", "正在检查可用工具…")}</p>
            : !tools.items.length && !tools.knowledge ? <p role="status">
              <Plug size={18} />{pick("No tools connected in this workspace.", "当前空间暂未接入工具。")}
            </p> : <>
              {tools.knowledge && row(knowledgeKey, pick("Search knowledge base", "搜索知识库"))}
              {tools.items.map(tool => row(tool.name, tool.label || tool.name, tool.description))}
            </>}
          {(children || reuse) && <div className={styles.settings}>
            {children ?? (reuse && <button type="button" role="switch" className={styles.row}
              aria-label={reuseLabel} aria-checked={reuse.enabled} disabled={disabled}
              onClick={() => reuse.change(!reuse.enabled)}>
              <span>{reuseLabel}</span><span className={styles.track} aria-hidden="true" />
            </button>)}
            {reuse?.enabled && <small className={styles.hint}>{reuseHint}</small>}
          </div>}
          {caseActions?.(() => setOpen(false))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

"use client";

import { ChevronDown, Folder, LockKeyhole } from "lucide-react";
import { useState } from "react";
import type { ConversationDto, InternalProject } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import styles from "./conversation-tools.module.css";

// This is a preview. The API independently resolves names from the authorized directory.
function matches(projects: InternalProject[], text: string) {
  const content = text.toLowerCase().trim().replace(/\s+/g, " ");
  return projects.filter(project => [project.name, ...project.aliases].some(name => {
    const literal = name.toLowerCase().trim().replace(/\s+/g, " ").replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
    return new RegExp("(^|[^a-z0-9])" + literal + "(?![a-z0-9])").test(content);
  }));
}

type Options = {
  spaceId?: string;
  conversation?: ConversationDto | null;
  projects?: InternalProject[];
  prompt: string;
  collectionName?: string;
  disabled: boolean;
};

export function useConversationProject({ spaceId, conversation, projects, prompt, collectionName, disabled }: Options) {
  const { pick } = useI18n();
  const [override, setOverride] = useState<{ scope: string; id: string }>();
  // Uploads can create a conversation before the first message. Keep a manual draft choice.
  const lastMessage = conversation?.messages.at(-1);
  const scope = [spaceId, collectionName || lastMessage ? conversation?.id : "", lastMessage?.id].join(":");
  const choice = scope === override?.scope ? override.id : undefined;
  const context = conversation?.context;
  const bound = context?.internal_project as Pick<InternalProject, "id" | "name"> | undefined;
  if (!projects?.length && !bound) return { picker: null, choice: undefined, changed: false };

  const mode = choice ?? (context?.internal_project_disabled ? "off" : bound?.id ?? "auto");
  let value = mode;
  if (mode === "auto" && projects) {
    let hits = matches(projects, prompt);
    if (!hits.length && collectionName) hits = matches(projects, collectionName);
    if (hits.length === 1) value = hits[0].id;
  }
  const selected = projects?.find(item => item.id === value);
  const auto = pick("Auto project", "自动识别项目");
  const off = pick("No project", "不绑定项目");
  const unavailable = pick("Project unavailable", "项目不可用");
  const title = selected
    ? pick("Internal project · Use project evidence for product rules", "内部项目 · 产品规则以项目资料为准")
    : pick("Detect projects from messages and collection names", "根据消息或用例集名称识别项目");
  const picker = (
    <label className={styles.project} data-active={!!selected} title={title}>
      {selected ? <LockKeyhole size={13} /> : <Folder size={14} />}
      <span>{selected?.name ?? (value === "off" ? off : value === "auto" ? auto : unavailable)}</span>
      <ChevronDown size={13} />
      <select aria-label={pick("Internal project", "内部项目")} value={value} disabled={disabled}
        onChange={event => setOverride({ scope, id: event.target.value })}>
        <option value="auto">{pick("Auto-detect project", "自动识别项目")}</option>
        {projects?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        {!selected && value !== "auto" && value !== "off" && <option disabled value={value}>{unavailable}</option>}
        <option value="off">{off}</option>
      </select>
    </label>
  );
  return { choice, picker, changed: (value === "off" || value === "auto" ? undefined : value) !== bound?.id };
}

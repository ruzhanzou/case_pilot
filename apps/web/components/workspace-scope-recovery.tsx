"use client";

import { useCallback, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n";

type Transition = { conversationId: string; failed: boolean };

/** Once a new scope is observed, keep old actions unavailable until rebinding. */
export function useWorkspaceScopeRecovery() {
  const [transition, setTransition] = useState<Transition | null>(null);
  const current = useRef<Transition | null>(null);
  const publish = useCallback((value: Transition | null) => {
    current.current = value;
    setTransition(value);
  }, []);
  const run = useCallback(async (conversationId: string, isCurrent: () => boolean, load: () => Promise<boolean>) => {
    if (!isCurrent()) return false;
    const ticket = { conversationId, failed: false };
    publish(ticket);
    try {
      if (await load()) {
        if (current.current === ticket && isCurrent()) publish(null);
        return true;
      }
    } catch {
      // Avoid replaying an already accepted message or approval on a read retry.
    }
    if (current.current === ticket && isCurrent()) publish({ conversationId, failed: true });
    return false;
  }, [publish]);
  return { transition, current, clear: publish, run };
}

export function WorkspaceScopeRecovery({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  const { pick } = useI18n();
  return (
    <div className="principle-empty" aria-busy={!failed}>
      <p role={failed ? "alert" : "status"}>
        {failed
          ? pick("Could not load the current collection. Actions are paused until it is loaded.", "当前集合加载失败，操作已暂停。")
          : pick("Loading the current collection. Actions are paused.", "正在加载当前集合，操作已暂停。")}
      </p>
      {failed && <button type="button" onClick={onRetry}>{pick("Retry loading current collection", "重试加载当前集合")}</button>}
    </div>
  );
}

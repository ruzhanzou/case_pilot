import type { Dispatch, RefObject, SetStateAction } from "react";
import type { ConversationDto } from "@/lib/casepilot-api";
import type { createWorkspaceSnapshotClock } from "@/lib/workbench-refresh";

export type NavigationRef = RefObject<{ active: boolean }>;
export type SnapshotClock = ReturnType<typeof createWorkspaceSnapshotClock>;
export type WorkspaceWriter = {
  workspace: ConversationDto | null;
  setWorkspace: Dispatch<SetStateAction<ConversationDto | null>>;
  refreshNavigation: NavigationRef;
  setError: (message: string) => void;
};
export type RefreshWorkspace = () => Promise<ConversationDto | null>;

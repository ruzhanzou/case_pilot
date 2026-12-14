import type { CaseChangeSetDto, ConversationDto } from "./casepilot-api";

/** A refresh may outlive its navigation. Check ownership after every read. */
export async function refreshCurrentWorkspace(options: {
  isCurrent: () => boolean;
  loadWorkspace: () => Promise<ConversationDto | null>;
  applyWorkspace: (workspace: ConversationDto) => unknown;
  loadChangeSet: (id: string) => Promise<CaseChangeSetDto>;
  applyChangeSet: (changeSet: CaseChangeSetDto) => void;
  ownsSnapshot?: () => boolean;
}): Promise<ConversationDto | null> {
  if (!options.isCurrent()) return null;
  const workspace = await options.loadWorkspace();
  if (!workspace || !options.isCurrent()) return null;
  if (options.applyWorkspace(workspace) === false) return null;
  const review = workspace.operation_plan?.operations.find(
    item => item.status === "awaiting_confirmation" && item.related_change_set_id,
  );
  if (review?.related_change_set_id) {
    const changeSet = await options.loadChangeSet(review.related_change_set_id);
    if (!options.isCurrent() || options.ownsSnapshot?.() === false) return null;
    if (changeSet.status === "ready") options.applyChangeSet(changeSet);
  }
  return workspace;
}

/** Ordered by the server snapshot timestamp, then request order for equal timestamps. */
export function createWorkspaceSnapshotClock() {
  let issued = 0, accepted = 0, barrier = 0;
  let stamp = -Infinity, submillis = 0;
  return {
    issue: () => ++issued,
    invalidatePending: () => { barrier = issued + 1; },
    owns: (ticket: number) => accepted === ticket && ticket >= barrier,
    accept(ticket: number, snapshot: Pick<ConversationDto, "updated_at">) {
      if (ticket < barrier) return false;
      const time = Date.parse(snapshot.updated_at);
      // Python JSON timestamps may have microsecond precision, unlike Date.parse.
      const fraction = /\.(\d{4,})(?:Z|[+-]\d\d:\d\d)$/.exec(snapshot.updated_at ?? "")?.[1];
      const micro = Number(fraction?.slice(3, 6).padEnd(3, "0") ?? 0);
      if (Number.isFinite(time)) {
        if (time < stamp || (time === stamp && (micro < submillis ||
            (micro === submillis && ticket < accepted)))) return false;
        stamp = time;
        submillis = micro;
      } else if (ticket < accepted) {
        return false;
      }
      accepted = ticket;
      return true;
    },
  };
}

/** An old observer must neither update a new thread nor clear a newer job. */
export function createJobObserverGuard(
  navigation: { active: boolean },
  currentNavigation: { current: { active: boolean } },
  watchedJob: { current: string },
  jobId: string,
): () => boolean {
  return () => navigation.active && currentNavigation.current === navigation && watchedJob.current === jobId;
}

import { ClipboardList } from "lucide-react";
import type { WorkbenchActionProps } from "@/extensions/sdk";
import { slug, title } from "./navigation";

export function TaskButton({
  openPage, collectionId, locale, busy, selectedCaseIds, selectionVersion, selectionPending,
}: WorkbenchActionProps) {
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={selectionPending}
      data-selection-version={selectionVersion ?? undefined}
      data-selection-count={selectedCaseIds.length}
      title={title[locale]}
      aria-label={title[locale]}
      onClick={() => collectionId ? openPage(slug, collectionId) : openPage(slug)}
    >
      <ClipboardList size={17} />
      <span>{title[locale]}</span>
    </button>
  );
}

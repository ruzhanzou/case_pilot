import type { WorkbenchSelection } from "@/lib/workbench-selection";
import type { WorkbenchScope } from "./sdk";

/** Use the same exact, all-or-nothing revision check as playlist creation. */
export function extensionSelection(
  selection: WorkbenchSelection | null,
  confirmedCases: readonly { id: string }[],
  collectionId: string,
  pending: boolean,
): Pick<WorkbenchScope, "selectedCaseIds" | "selectionVersion" | "selectionPending"> {
  const current = !pending && selection?.active_collection_id === collectionId &&
    confirmedCases.length === selection.items.length &&
    selection.items.every((item, index) =>
      item.kind === "asset" && item.case_id === confirmedCases[index].id);
  return {
    selectionPending: pending,
    selectionVersion: current ? selection.version : null,
    selectedCaseIds: current ? confirmedCases.map(row => row.id) : [],
  };
}

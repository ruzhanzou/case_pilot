import type { WebExtensions } from "@/extensions/sdk";
import { caseRelations } from "./features/case-relations";

export default {
  workbenchActions: [caseRelations.action],
  routes: [caseRelations.route, caseRelations.legacyRoute],
  caseImportFields: [caseRelations.frNumber],
  collectionFields: [caseRelations.collectionFr],
} satisfies WebExtensions;

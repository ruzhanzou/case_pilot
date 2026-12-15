import type { WebExtensions } from "@/extensions/sdk";
import { caseRelations } from "./features/case-relations";

export default {
  routes: [caseRelations.route],
  caseImportFields: [caseRelations.frNumber],
} satisfies WebExtensions;

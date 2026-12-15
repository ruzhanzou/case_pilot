import type { LucideIcon } from "lucide-react";
import type { ComponentType } from "react";
import type { Locale } from "@/lib/i18n";
import type { ExcelCaseColumn } from "@/lib/test-case-excel";

export { extensionRequest } from "@/lib/casepilot-api";

export type ExtensionContext = {
  accountId: string;
  spaceId: string;
  spaceRole: string;
  locale: Locale;
  openPage: (slug: string, ...segments: string[]) => void;
};

export type WorkbenchScope = {
  mode: "create" | "workspace";
  conversationId?: string;
  collectionId?: string;
  /** Server selection revision. Null means no usable selection snapshot. */
  selectionVersion: number | null;
  /** Saving or reconciling. Never act on a cached selection during this interval. */
  selectionPending: boolean;
  /** Only acknowledged formal cases in this collection, in selection order. */
  selectedCaseIds: readonly string[];
  busy: boolean;
};

export type WorkbenchActionProps = ExtensionContext & WorkbenchScope;
export type ExtensionPageProps = ExtensionContext & { segments: readonly string[] };

/** First header is used for display/export. A reply fills only empty cells. */
export type CaseImportField = ExcelCaseColumn & {
  question: Record<Locale, string>;
  hint: Record<Locale, string>;
};

export type WebExtensions = {
  caseImportFields?: readonly CaseImportField[];
  workbenchActions?: readonly {
    id: string;
    component: ComponentType<WorkbenchActionProps>;
  }[];
  routes?: readonly {
    slug: string;
    title: Record<Locale, string>;
    /** Omit the icon to register a page without a sidebar entry. */
    icon?: LucideIcon;
    component: ComponentType<ExtensionPageProps>;
  }[];
};

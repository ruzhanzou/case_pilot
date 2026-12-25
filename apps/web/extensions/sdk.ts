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
  /** Opens the bound collection through the workspace's unsaved-edit guard. */
  openCurrentCollection?: () => void;
  /** Server selection revision. Null means no usable selection snapshot. */
  selectionVersion: number | null;
  /** Saving or reconciling. Never act on a cached selection during this interval. */
  selectionPending: boolean;
  /** Only acknowledged formal cases in this collection, in selection order. */
  selectedCaseIds: readonly string[];
  busy: boolean;
};

export type WorkbenchActionProps = ExtensionContext & WorkbenchScope;
/** Transient list position when returning from a collection in this space. */
export type CollectionListPosition = { search: string; offset: number };
export type ExtensionPageProps = ExtensionContext & {
  segments: readonly string[];
  collectionListPosition?: CollectionListPosition;
  openCollection: (collectionId: string, from?: CollectionListPosition) => void;
  onCreateCollection: () => void;
};

/** First header is used for display/export. A reply fills only empty cells. */
export type CaseImportField = ExcelCaseColumn & {
  question: Record<Locale, string>;
  hint: Record<Locale, string>;
};

/** Optional plain-text collection metadata, independent of per-case import fields. */
export type CollectionField = {
  key: string;
  label: Record<Locale, string>;
  placeholder?: Record<Locale, string>;
};

export type WebExtensions = {
  caseImportFields?: readonly CaseImportField[];
  collectionFields?: readonly CollectionField[];
  workbenchActions?: readonly {
    id: string;
    component: ComponentType<WorkbenchActionProps>;
  }[];
  routes?: readonly {
    slug: string;
    title: Record<Locale, string>;
    /** Omit for a page without its own sidebar entry. */
    icon?: LucideIcon;
    /** Replace the collection index at /cases. Collection and case details stay built in. */
    libraryHome?: boolean;
    component: ComponentType<ExtensionPageProps>;
  }[];
};

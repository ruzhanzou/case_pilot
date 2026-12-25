import type { CaseImportField, CollectionField } from "@/extensions/sdk";
import { lazy } from "react";
import { BackToCollectionButton } from "./action";
import { slug, title } from "./navigation";

const frNumber = {
  key: "fr_number",
  headers: ["FR number", "FR", "FR No.", "FR ID", "FR 编号"],
  question: {
    en: "FR number for blank Excel cells",
    "zh-CN": "为 Excel 中缺少 FR 编号的用例补填",
  },
  hint: {
    en: "Only fills blank cells. The collection’s FR number is unchanged.",
    "zh-CN": "只补充表中空缺的编号，保留原有编号和集合关联。",
  },
} satisfies CaseImportField;

const collectionFr = {
  key: frNumber.key,
  label: { en: "FR number", "zh-CN": "FR 编号" },
  placeholder: {
    en: "Optional · Applies to all cases in this collection",
    "zh-CN": "选填，关联集合内的所有用例",
  },
} satisfies CollectionField;

export const caseRelations = {
  action: { id: "back-to-collection", component: BackToCollectionButton },
  frNumber,
  collectionFr,
  route: {
    slug,
    title,
    libraryHome: true,
    component: lazy(async () => ({ default: (await import("./page")).CaseRelationsPage })),
  },
  legacyRoute: {
    slug: "case-relations",
    title,
    component: lazy(async () => ({ default: (await import("./page")).LegacyRelationsPage })),
  },
};

import type { CaseImportField } from "@/extensions/sdk";
import { Network } from "lucide-react";
import { lazy } from "react";
import { slug, title } from "./navigation";

const frNumber = {
  key: "fr_number",
  headers: ["FR number", "FR", "FR No.", "FR ID", "FR 编号"],
  question: {
    en: "Which FR number should these cases use?",
    "zh-CN": "这些用例要绑定哪个 FR number？",
  },
  hint: {
    en: "Only fills blanks in Excel. Cases without an FR appear under Other.",
    "zh-CN": "只补充表中空缺的编号。没有 FR 关联的用例列在 Other。",
  },
} satisfies CaseImportField;

export const caseRelations = {
  frNumber,
  route: {
    slug,
    title,
    icon: Network,
    component: lazy(async () => ({ default: (await import("./page")).CaseRelationsPage })),
  },
};

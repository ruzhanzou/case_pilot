import { caseAutomationStatus } from "./case-automation";
import { emptyCaseFilters, matchesCaseFilters, type CaseFilters } from "./case-filters";
import type { CaseCollectionDto, TestCaseDto } from "@/lib/casepilot-api";

export function matchesCollectionSearch(
  collection: CaseCollectionDto,
  query: string,
) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;

  const target = collection.test_target;
  const targetValues = target
    ? [
        target.source_system,
        target.target_type,
        String(target.target_id),
        target.target_key,
        target.title,
        ...target.linked_fr_ids.map(String),
        ...target.linked_qpm_ids.map(String),
      ]
    : [];
  const creatorValues = collection.creator
    ? [
        collection.creator.id,
        collection.creator.display_name,
        collection.creator.email,
      ]
    : [];
  const document = [
    collection.name,
    collection.description,
    ...Object.values(collection.custom_fields ?? {}),
    ...creatorValues,
    ...targetValues,
  ]
    .join(" ")
    .toLocaleLowerCase();

  return terms.every((term) => document.includes(term));
}

export function matchesCaseSearch(testCase: TestCaseDto, query: string, collectionNames: string[] = []) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;

  const targetValues = (testCase.test_targets ?? []).flatMap((target) => [
    target.source_system,
    target.target_type,
    String(target.target_id),
    target.target_key,
    target.title,
    ...target.linked_fr_ids.map(String),
    ...target.linked_qpm_ids.map(String),
  ]);
  const creatorValues = testCase.creator
    ? [
        testCase.creator.id,
        testCase.creator.display_name,
        testCase.creator.email,
      ]
    : [];
  const document = [
    ...collectionNames,
    testCase.case_key,
    testCase.title,
    testCase.module,
    testCase.case_type,
    testCase.priority,
    testCase.source,
    ...Object.values(testCase.import_fields ?? {}),
    ...testCase.tags,
    ...creatorValues,
    ...targetValues,
  ]
    .join(" ")
    .toLocaleLowerCase();

  return terms.every((term) => document.includes(term));
}

export type CaseSearchCriteria = {
  query: string;
  collectionId: string;
  priority: TestCaseDto["priority"] | "";
  automation: "automated" | "manual" | "";
  filters: CaseFilters;
};

export const emptyCaseSearch: CaseSearchCriteria = {
  query: "", collectionId: "", priority: "", automation: "", filters: emptyCaseFilters,
};

export function hasCaseSearch(criteria: CaseSearchCriteria) {
  return Boolean(criteria.query.trim() || criteria.collectionId || criteria.priority ||
    criteria.automation || criteria.filters.conditions.some(condition => condition.value.trim()));
}

export function matchesCaseCriteria(
  item: TestCaseDto,
  criteria: CaseSearchCriteria,
  collectionNames: Map<string, string>,
) {
  const { query, collectionId, priority, automation, filters } = criteria;
  if (collectionId && !item.collection_ids.includes(collectionId)) return false;
  if (priority && item.priority !== priority) return false;
  if (automation && Boolean(caseAutomationStatus(item)) !== (automation === "automated")) return false;
  if (!matchesCaseFilters(item, filters)) return false;
  return matchesCaseSearch(item, query, item.collection_ids.map(id => collectionNames.get(id) ?? ""));
}

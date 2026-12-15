import { isExtensionSlug } from "@/lib/casepilot-route";
import type { WebExtensions } from "./sdk";

export function createRegistry({ routes = [], workbenchActions = [], caseImportFields = [] }: WebExtensions) {
  const pages = new Map<string, typeof routes[number]>();
  for (const route of routes) {
    if (!isExtensionSlug(route.slug) || pages.has(route.slug)) {
      throw new Error(`Invalid, reserved or duplicate extension route: ${route.slug}`);
    }
    pages.set(route.slug, route);
  }
  const ids = new Set<string>();
  for (const { id } of workbenchActions) {
    if (!id.trim() || ids.has(id)) {
      throw new Error(`Missing or duplicate workbench action ID: ${id}`);
    }
    ids.add(id);
  }
  const keys = new Set(["title", "description", "test_procedure", "validation", "automation_info"]);
  for (const { key, headers } of caseImportFields) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key) || keys.has(key) || !headers[0]?.trim()) {
      throw new Error(`Invalid or duplicate import field: ${key}`);
    }
    keys.add(key);
  }
  if (keys.size > 16) throw new Error("Too many import fields");
  return { pages, workbenchActions, caseImportFields };
}

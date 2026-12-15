import { isExtensionSlug } from "@/lib/casepilot-route";
import type { WebExtensions } from "./sdk";

export function createRegistry({ routes = [], workbenchActions = [] }: WebExtensions) {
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
  return { pages, workbenchActions };
}

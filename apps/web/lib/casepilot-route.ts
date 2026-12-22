export type ExtensionRoute = { page: "extension"; slug: string; segments: readonly string[] };

export type CasePilotRoute =
  | ExtensionRoute
  | {
      page: "workbench";
      conversationId?: string;
      collectionId?: string;
    }
  | { page: "knowledge" }
  | { page: "library"; collectionId?: string; caseId?: string }
  | { page: "playlists"; playlistId?: string }
  | { page: "execution"; collectionId?: string; runId?: string; playlistId?: string };

const reserved = new Set([
  "workbench", "knowledge", "cases", "playlists", "executions", "case-projects", "api",
]);

export function isExtensionSlug(slug: string): boolean {
  return /^[a-z][a-z0-9-]*$/.test(slug) && !reserved.has(slug);
}

function validSegment(value: string): boolean {
  return value !== "" && value !== "." && value !== "..";
}

function segment(value: string | undefined): string | undefined {
  return value ? decodeURIComponent(value) : undefined;
}

export function parseCasePilotRoute(
  routeSegments: string[] | undefined,
  extensionRoutes?: ReadonlyMap<string, unknown>,
  libraryHomeSlug?: string,
): CasePilotRoute {
  const [section, resource, id] = routeSegments ?? [];
  if (!section || section === "workbench") {
    if (resource === "conversations" && id) {
      return { page: "workbench", conversationId: segment(id) };
    }
    if (resource === "collections" && id) {
      return { page: "workbench", collectionId: segment(id) };
    }
    return { page: "workbench" };
  }
  if (section === "knowledge") return { page: "knowledge" };
  if (section === "cases") {
    if (libraryHomeSlug && (!resource || resource === "views")) {
      return parseCasePilotRoute([libraryHomeSlug, ...(routeSegments ?? []).slice(2)], extensionRoutes);
    }
    return {
      page: "library",
      collectionId: segment(resource),
      caseId: segment(id),
    };
  }
  if (section === "playlists") return { page: "playlists", playlistId: segment(resource) };
  if (section === "executions") {
    if (resource === "tasks" && id) return { page: "execution", runId: segment(id) };
    if (resource === "new" && id) return { page: "execution", playlistId: segment(id) };
    return { page: "execution", collectionId: segment(resource) };
  }
  if (extensionRoutes?.has(section) && isExtensionSlug(section)) {
    try {
      const segments = (routeSegments ?? []).slice(1).map(decodeURIComponent);
      if (segments.every(validSegment)) return { page: "extension", slug: section, segments };
    } catch {
      // Fall back just like an unknown route for malformed percent-encoded links.
    }
  }
  return { page: "workbench" };
}

function encode(value: string): string {
  return encodeURIComponent(value);
}

export function casePilotPath(route: CasePilotRoute, libraryHomeSlug?: string): string {
  if (route.page === "extension") {
    if (!isExtensionSlug(route.slug) || !route.segments.every(validSegment)) {
      throw new Error("Invalid extension route");
    }
    if (route.slug === libraryHomeSlug) {
      return route.segments.length ? `/cases/views/${route.segments.map(encode).join("/")}` : "/cases";
    }
    return "/" + [route.slug, ...route.segments.map(encode)].join("/");
  }
  if (route.page === "knowledge") return "/knowledge";
  if (route.page === "playlists") return route.playlistId ? `/playlists/${encode(route.playlistId)}` : "/playlists";
  if (route.page === "execution") {
    if (route.runId) return `/executions/tasks/${encode(route.runId)}`;
    if (route.playlistId) return `/executions/new/${encode(route.playlistId)}`;
    return route.collectionId
      ? `/executions/${encode(route.collectionId)}`
      : "/executions";
  }
  if (route.page === "library") {
    if (!route.collectionId) return "/cases";
    const collectionPath = `/cases/${encode(route.collectionId)}`;
    return route.caseId
      ? `${collectionPath}/${encode(route.caseId)}`
      : collectionPath;
  }
  if (route.conversationId) {
    return `/workbench/conversations/${encode(route.conversationId)}`;
  }
  if (route.collectionId) {
    return `/workbench/collections/${encode(route.collectionId)}`;
  }
  return "/workbench";
}

import { extensionRequest } from "@/extensions/sdk";

export type Task = { id: string; description: string; status: string };

export function loadTasks(spaceId: string, collectionId: string | undefined, signal: AbortSignal) {
  const query = new URLSearchParams();
  if (collectionId) query.set("collection_id", collectionId);
  return extensionRequest<Task[]>(spaceId, ["execution-tasks"], { query, signal });
}

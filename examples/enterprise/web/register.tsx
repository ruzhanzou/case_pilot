import { ClipboardList } from "lucide-react";
import { useEffect, useState } from "react";
import {
  extensionRequest,
  type ExtensionPageProps,
  type WebExtensions,
  type WorkbenchActionProps,
} from "@/extensions/sdk";

const slug = "excutiontask";
const title = { en: "Execution tasks", "zh-CN": "执行任务" };

function TaskButton({
  openPage, collectionId, locale, busy, selectedCaseIds, selectionVersion, selectionPending,
}: WorkbenchActionProps) {
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={selectionPending}
      data-selection-version={selectionVersion ?? undefined}
      data-selection-count={selectedCaseIds.length}
      title={title[locale]}
      aria-label={title[locale]}
      onClick={() => collectionId ? openPage(slug, collectionId) : openPage(slug)}
    >
      <ClipboardList size={17} />
      <span>{title[locale]}</span>
    </button>
  );
}

type Task = { id: string; description: string; status: string };

function TaskPage({ spaceId, segments, locale, openPage }: ExtensionPageProps) {
  const [collectionId] = segments;
  const [tasks, setTasks] = useState<Task[]>();
  const [failed, setFailed] = useState(false);
  const zh = locale === "zh-CN";
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams();
    if (collectionId) query.set("collection_id", collectionId);
    void extensionRequest<Task[]>(spaceId, ["execution-tasks"], { query, signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setTasks(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [spaceId, collectionId]);

  return (
    <section style={{ padding: 24, overflow: "auto" }}>
      <h1>{zh ? "最近的执行任务" : "Recent execution tasks"}</h1>
      {collectionId && (
        <button type="button" onClick={() => openPage(slug)}>
          {zh ? "查看整个空间" : "Show all tasks in this space"}
        </button>
      )}
      {failed ? <p role="alert">{zh ? "任务加载失败" : "Could not load tasks"}</p>
        : !tasks ? <p role="status">{zh ? "加载中…" : "Loading…"}</p>
        : !tasks.length ? <p>{zh ? "暂无执行任务" : "No execution tasks yet"}</p>
        : <ul>{tasks.map(task => (
          <li key={task.id}>
            <a href={`/executions/tasks/${encodeURIComponent(task.id)}`}>{task.description}</a>
            {" · "}{task.status}
          </li>
        ))}</ul>}
    </section>
  );
}

export default {
  workbenchActions: [{ id: "execution-tasks", component: TaskButton }],
  routes: [{ slug, title, icon: ClipboardList, component: TaskPage }],
} satisfies WebExtensions;

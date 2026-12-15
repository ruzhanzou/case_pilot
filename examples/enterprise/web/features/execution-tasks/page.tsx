import { useEffect, useState } from "react";
import type { ExtensionPageProps } from "@/extensions/sdk";
import { loadTasks, type Task } from "./client";
import { slug } from "./navigation";

export function TaskPage({ spaceId, segments, locale, openPage }: ExtensionPageProps) {
  const [collectionId] = segments;
  const [tasks, setTasks] = useState<Task[]>();
  const [failed, setFailed] = useState(false);
  const zh = locale === "zh-CN";
  useEffect(() => {
    const controller = new AbortController();
    void loadTasks(spaceId, collectionId, controller.signal)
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

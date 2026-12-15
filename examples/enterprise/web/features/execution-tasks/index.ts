import { ClipboardList } from "lucide-react";
import { TaskButton } from "./action";
import { slug, title } from "./navigation";
import { TaskPage } from "./page";

export const executionTasks = {
  action: { id: "execution-tasks", component: TaskButton },
  route: { slug, title, icon: ClipboardList, component: TaskPage },
};

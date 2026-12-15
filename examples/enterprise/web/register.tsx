import type { WebExtensions } from "@/extensions/sdk";
import { executionTasks } from "./features/execution-tasks";

export default {
  workbenchActions: [executionTasks.action],
  routes: [executionTasks.route],
} satisfies WebExtensions;

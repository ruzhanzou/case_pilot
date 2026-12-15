/// <reference types="vite/client" />
import { createRegistry } from "./registry";
import type { WebExtensions } from "./sdk";

// Vite resolves exactly one optional entry at build time, never the API source.
const [entry] = Object.values(import.meta.glob<{ default: WebExtensions }>(
  "../../../enterprise/web/register.tsx",
  { eager: true },
));

export const extensions = createRegistry(entry ? entry.default : {});

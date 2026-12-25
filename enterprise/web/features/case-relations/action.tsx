import { ArrowLeft } from "lucide-react";
import type { WorkbenchActionProps } from "@/extensions/sdk";

export function BackToCollectionButton({ mode, collectionId, openCurrentCollection, locale }: WorkbenchActionProps) {
  if (mode !== "workspace" || !collectionId || !openCurrentCollection) return null;

  const label = locale === "zh-CN" ? "返回用例集合" : "Back to case collection";
  return (
    <button type="button" onClick={openCurrentCollection} title={label} aria-label={label}>
      <ArrowLeft size={17} />
      <span>{label}</span>
    </button>
  );
}

"use client";

import { Eye, EyeOff, FolderTree, Fullscreen, ListTree, Maximize2, Minus, Minimize2, Plus, RotateCcw, Scan } from "lucide-react";
import { useI18n } from "@/lib/i18n";

type Controls = {
  percent: number | string;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onReset: () => void;
  onGlobalView: () => void;
  onExpandAll?: () => void;
  onCollapseAll?: () => void;
  onToggleModules?: () => void;
  modulesOnly: boolean;
  lockModules?: boolean;
};

export function MindMapControls({ percent, onZoomIn, onZoomOut, onFit, onReset, onGlobalView,
  onExpandAll, onCollapseAll, onToggleModules, modulesOnly, lockModules }: Controls) {
  const { pick } = useI18n();
  const modulesLabel = modulesOnly ? pick("Show case leaves", "显示用例叶子节点") : pick("Hide case leaves", "隐藏用例叶子节点");
  return <div className="case-map-controls" role="group" aria-label={pick("Mind map zoom controls", "脑图缩放工具")}>
    <button type="button" aria-label={pick("Zoom out", "缩小脑图")} title={pick("Zoom out", "缩小脑图")} onClick={onZoomOut}>
      <Minus size={17} />
    </button>
    <span aria-live="polite">{percent}%</span>
    <button type="button" aria-label={pick("Zoom in", "放大脑图")} title={pick("Zoom in", "放大脑图")} onClick={onZoomIn}>
      <Plus size={17} />
    </button>
    <i />
    <button type="button" aria-label={pick("Fit to canvas", "适应画布")} title={pick("Fit to canvas", "适应画布")} onClick={onFit}>
      <Scan size={16} />
    </button>
    <button type="button" aria-label={pick("Reset to 100 percent", "恢复百分之百")} title={pick("Reset to 100%", "恢复 100%")} onClick={onReset}>
      <RotateCcw size={16} />
    </button>
    <i />
    <button type="button" className="case-map-controls__details" aria-label={pick("Show entire mind map", "全局显示脑图")}
      title={pick("Zoom out to show every node", "缩放至全部节点完整显示")} onClick={onGlobalView}>
      <Maximize2 size={16} /> {pick("Global view", "全局显示")}
    </button>
    {onToggleModules && <button type="button" className="case-map-controls__details" aria-label={modulesLabel}
      aria-pressed={modulesOnly} disabled={lockModules} onClick={onToggleModules}
      title={lockModules ? pick("Finish editing first", "请先完成编辑") : modulesLabel}>
      {modulesOnly ? <ListTree size={16} /> : <FolderTree size={16} />}
      {modulesOnly ? pick("Show cases", "显示用例") : pick("Modules only", "只看模块")}
    </button>}
    {onExpandAll && <button type="button" className="case-map-controls__details" onClick={onExpandAll}
      title={pick("Show all case details", "展示全部用例详情")} aria-label={pick("Expand all case details", "展开全部用例详情")}>
      <Eye size={16} /> {pick("Expand all details", "展开全部详情")}
    </button>}
    {onCollapseAll && <button type="button" className="case-map-controls__details" onClick={onCollapseAll}
      aria-label={pick("Collapse all test cases", "折叠所有用例")} title={pick("Collapse details and keep titles visible", "收起详情，保留标题")}>
      <EyeOff size={16} /> {pick("Collapse all cases", "折叠所有用例")}
    </button>}
  </div>;
}

export function FullscreenControl({ isFullscreen, onToggleFullscreen, label }: {
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  label?: string;
}) {
  const { pick } = useI18n();
  return <button type="button" className="case-map-fullscreen-button"
    aria-label={label ?? (isFullscreen ? pick("Exit mind map fullscreen", "退出脑图全屏") : pick("Enter mind map fullscreen", "进入脑图全屏"))}
    title={isFullscreen ? pick("Exit fullscreen", "退出全屏") : pick("View mind map fullscreen", "全屏查看脑图")}
    onClick={onToggleFullscreen}>
    {isFullscreen ? <Minimize2 size={16} /> : <Fullscreen size={16} />}
    <span>{isFullscreen ? pick("Exit fullscreen", "退出全屏") : pick("Fullscreen", "全屏查看")}</span>
  </button>;
}

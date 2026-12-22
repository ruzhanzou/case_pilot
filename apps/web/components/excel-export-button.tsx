"use client";

import { useRef, useState } from "react";
import { Download, LoaderCircle } from "lucide-react";
import { useI18n } from "@/lib/i18n";

export function ExcelExportButton({ onExport, disabled, title, label }: {
  onExport: () => Promise<void | string>;
  disabled?: boolean;
  title: string;
  label?: string;
}) {
  const { pick } = useI18n();
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  async function handleExport() {
    if (pending.current || disabled) return;
    pending.current = true;
    setExporting(true);
    setError("");
    try {
      const message = await onExport();
      if (message) setError(message);
    } catch {
      setError(pick("Export failed. Please try again.", "导出失败，请重试。"));
    } finally {
      pending.current = false;
      setExporting(false);
    }
  }
  return (
    <div>
      <button type="button" className="management-button" disabled={disabled || exporting}
        title={title} aria-busy={exporting} onClick={() => void handleExport()}>
        {exporting ? <LoaderCircle size={16} className="auth-spinner" /> : <Download size={16} />}
        {exporting ? pick("Exporting…", "正在导出…") : label ?? pick("Export Excel", "导出 Excel")}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

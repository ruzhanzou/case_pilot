"use client";

import { ArrowUpRight } from "lucide-react";
import { ExcelExportButton } from "@/components/excel-export-button";
import { extensions } from "@/extensions/installed";
import { adoptedCases } from "@/lib/candidate-adoption";
import { listTestCases, type CaseCollectionDto, type ConversationMessageDto } from "@/lib/casepilot-api";
import { casePilotPath } from "@/lib/casepilot-route";
import { createCaseWorkbook, downloadExcel, resolveExportCases } from "@/lib/excel-export";
import { useI18n } from "@/lib/i18n";

export function AdoptionActions({ message, collection, onOpenLibrary }: {
  message: ConversationMessageDto;
  collection: CaseCollectionDto;
  onOpenLibrary: () => void;
}) {
  const { pick } = useI18n();
  const batch = adoptedCases(message, collection.id);
  const exportBatch = async () => {
    const latest = await listTestCases(collection.id);
    const items = resolveExportCases(batch, latest, "filtered");
    if (!items) return pick("Some cases have changed or were removed. Review the collection before exporting.",
      "本批用例已变更或移除，请到正式集合核对后再导出。");
    await downloadExcel(await createCaseWorkbook(items, extensions.caseImportFields),
      collection.name + pick("-adopted-", "-本批入库-") + message.id.slice(0, 8));
  };

  return <div className="adoption-actions">
    <button type="button" className="principle-artifact-link" onClick={onOpenLibrary}>
      <ArrowUpRight size={14} />{pick("View saved collection", "查看正式集合")}
    </button>
    {batch.length > 0 && <>
      <ExcelExportButton
        title={pick("Export only the revisions in this receipt", "仅导出本次入库且版本未变的用例")}
        label={pick(`Export batch (${batch.length})`, `导出本批（${batch.length}）`)}
        onExport={exportBatch}
      />
      <details>
        <summary>{pick(`View this batch (${batch.length})`, `查看本次 ${batch.length} 条`)}</summary>
        <ol>
          {batch.map(row => <li key={row.id}>
            <a href={casePilotPath({ page: "library", collectionId: collection.id, caseId: row.id })}
              target="_blank" rel="noopener noreferrer" title={pick("Open current case", "打开当前正式用例")}>
              {row.title} <ArrowUpRight size={13} />
            </a>
          </li>)}
        </ol>
      </details>
    </>}
  </div>;
}

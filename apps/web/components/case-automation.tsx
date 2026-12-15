"use client";

import { Bot } from "lucide-react";
import { caseAutomationStatus } from "@/lib/case-automation";
import type { TestCaseDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

export function CaseAutomationIcon() {
  const { pick } = useI18n();
  const label = pick("Automated test case", "自动化用例");
  return <span className="case-automation-icon" role="img" aria-label={label} title={label}>
    <Bot size={15} aria-hidden="true" />
  </span>;
}

export function CaseIdentifier({ item }: { item: TestCaseDto }) {
  return <>{caseAutomationStatus(item) && <CaseAutomationIcon />}{item.case_key}</>;
}

export function CaseAutomationDetails({ item }: { item: TestCaseDto }) {
  const { pick } = useI18n();
  const info = item.import_fields?.automation_info;
  const bindings = item.automation_cases ?? [];
  if (!info?.trim() && !bindings.length) return null;

  return <section className="case-automation-details">
    <h3>{pick("Automation details", "自动化信息")}</h3>
    {info?.trim() && <div className="case-automation-original">
      <span>automation_info</span>
      <pre>{info}</pre>
    </div>}
    {bindings.map((binding, index) => (
      <dl key={index}>
        <dt>{pick("Test name", "用例名称")}</dt><dd>{binding.case_name}</dd>
        <dt>{pick("Owner", "维护人")}</dt><dd>{binding.creator}</dd>
        <dt>{pick("Repository", "Git 仓库")}</dt><dd>{binding.git}</dd>
        <dt>{pick("Branch", "分支")}</dt><dd>{binding.branch}</dd>
        <dt>{pick("Commit", "提交号")}</dt><dd>{binding.commit}</dd>
        <dt>{pick("Created", "创建时间")}</dt><dd>{binding.create_time}</dd>
        <dt>{pick("Updated", "更新时间")}</dt><dd>{binding.update_time}</dd>
      </dl>
    ))}
  </section>;
}

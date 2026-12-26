"""Canonical test brief shared by HTTP confirmation and batch generation.

Workers only omit the planning tree when the full Markdown matches this rendering
exactly. Independent edits and older renderings must be preserved verbatim.
"""

from typing import Any

from casepilot_agent.planning_boundary import point_boundary_markdown

BRIEF_SECTIONS = (
    ("测试范围", "scope"),
    ("角色", "roles"),
    ("核心流程", "core_flows"),
    ("业务规则", "business_rules"),
    ("约束", "constraints"),
    ("风险", "risks"),
    ("覆盖维度", "coverage_dimensions"),
    ("假设", "assumptions"),
)


def render_test_brief_markdown(version: int, content: dict[str, Any]) -> str:
    lines = [
        f"# 结构化测试说明 V{version}",
        "",
        "## 测试对象",
        "",
        str(content.get("test_object") or "待澄清"),
        "",
        "## 测试目标",
        "",
        str(content.get("test_objective") or "未提供"),
    ]
    for title, key in BRIEF_SECTIONS:
        lines.extend(["", f"## {title}", ""])
        values = content.get(key) or []
        lines.extend(f"- {value}" for value in values)
        if not values:
            lines.append("未提供")
    lines.extend(["", "## 测试对象澄清", ""])
    questions = content.get("open_questions") or []
    if not questions:
        lines.append("测试对象已明确，无需澄清。")
    for item in questions:
        lines.append(f"- **待澄清**：{item.get('question', '')}")
        if item.get("impact"):
            lines.append(f"  - 影响：{item['impact']}")
    planning = content.get("planning") or {}
    reuse = planning.get("reuse") or {}
    if reuse:
        labels = {
            "fresh": "全新生成",
            "regression": "回归补充",
            "change": "按变更生成",
            "new": "新增",
            "reuse": "复用",
            "modify": "修改",
        }
        lines.extend(
            [
                "",
                "## 生成与复用策略",
                "",
                labels.get(reuse.get("strategy"), "全新生成"),
                reuse.get("note", ""),
            ]
        )
        for item in reuse.get("decisions", []):
            source = item.get("source") or {}
            choice = reuse.get("user_choices", {}).get(item["point_id"])
            choice_label = (
                "不纳入本次"
                if choice == "exclude"
                else "重新生成"
                if choice == "new"
                else "使用建议"
            )
            lines.append(
                f"- {item['point_id']}：建议"
                f"{labels.get(item['action'], item['action'])}；本次"
                f"{choice_label}；{item.get('reason', '')}；"
                f"{source.get('label', '')} "
                f"{source.get('locator', '')}"
            )
    if planning.get("test_points"):
        lines.extend(["", "## 测试规划", ""])
        for feature in planning.get("feature_points", []):
            lines.append(f"- {feature['module']} / {feature['name']}")
            for point in planning["test_points"]:
                if feature["id"] in point["feature_point_ids"]:
                    scenario = point.get("scenario") or feature["name"]
                    lines.append(f"  - {scenario} / {point['title']}（待生成）")
                    samples = point_boundary_markdown(point)
                    if samples:
                        lines.extend("    " + line for line in samples.splitlines())
    return "\n".join(lines).strip() + "\n"

"""Only declared steps and known skills can appear in public progress events."""

PLAN_STEPS = (
    "search",
    "coverage",
    "fill_gaps",
    "reference",
    "read_files",
    "generate",
    "review",
    "rewrite",
    "regenerate",
    "adopt",
    "playlist",
    "execute_task",
)
SKILLS = (
    "inspect_reuse",
    "plan_test_points",
    "generate_cases",
    "rewrite_cases",
    "context-builder",
    "test-point-designer",
    "test-case-generator",
    "test-case-reviewer",
    "context-maintainer",
)


def progress_fields(tool, data):
    if tool in {"load_workbench_skill", "load_voice_design_skill"}:
        skill = data.get("skill_id")
        if skill in SKILLS:
            return {"skill_id": skill}
    if tool == "outline_work":
        plan = data.get("plan")
        if (
            isinstance(plan, list)
            and 1 <= len(plan) <= 8
            and all(item in PLAN_STEPS for item in plan)
        ):
            return {"plan": plan}
    return {}

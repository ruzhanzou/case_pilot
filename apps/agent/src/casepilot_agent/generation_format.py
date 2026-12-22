"""Normalize empty model output fields before validating new case drafts."""


def nonblank_items(value):
    if value is None:
        return []
    if not isinstance(value, list):
        return value
    # Leave malformed values for the model's typed validator.
    return [item for item in value if not isinstance(item, str) or item.strip()]


def normalize_generated_case(row, *, cited=False):
    """Keep case order, step order and evidence together. Never supply assertions."""
    if not isinstance(row, dict):
        return row
    case = {**row, "preconditions": nonblank_items(row.get("preconditions"))}
    if not isinstance(row.get("steps"), list):
        return case
    steps = []
    fields = {"action", "expected", "evidence_ids"} if cited else {"action", "expected"}
    for raw in row["steps"]:
        if not isinstance(raw, dict):
            steps.append(raw)
            continue
        step = dict(raw)
        for key in ("action", "expected"):
            if step.get(key) is None:
                step[key] = ""
        if cited and step.get("evidence_ids") is None:
            step["evidence_ids"] = []
        # Only a completely blank padding row can be discarded. In particular,
        # keep unknown fields and dangling citations so validation rejects them.
        if (
            step.keys() == fields
            and step.get("evidence_ids", []) == []
            and all(
                isinstance(step[k], str) and not step[k].strip() for k in ("action", "expected")
            )
        ):
            continue
        steps.append(step)
    return {**case, "steps": steps}

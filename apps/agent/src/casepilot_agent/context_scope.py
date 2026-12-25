"""Select the already verified rules and materials needed by one design task."""

from collections.abc import Collection


def select_rule_scope(review: dict, ids: Collection[str]) -> dict:
    selected = [rid for rid in review["verified_rule_ids"] if rid in ids]
    rules = [rule for rule in review["rules"] if rule["id"] in selected]
    targets = {rule["target_id"] for rule in rules}
    materials = {
        mid for rule in rules
        for mid in [*rule["input_ids"], rule["output_id"], *rule["reference_ids"]]
    }
    return {
        "verified_rule_ids": selected,
        "rules": rules,
        "targets": [
            {**target, "materials": [
                m for m in target["materials"] if m["id"] in materials or m["role"] == "dependency"
            ]}
            for target in review["targets"] if target["id"] in targets
        ],
    }


def rule_ids_schema(allowed: list[str] | None) -> dict:
    # An ordinary chat discovers its edition through read_context after tools are bound.
    return {
        "type": "array", "minItems": 1,
        "items": {"type": "string", **({"enum": allowed} if allowed is not None else {})},
        "description": "仅关联本次 Context 的 verified_rule_ids，逐条选取适用规则。"
                       "规则限定范围，不能代替预期结果的 evidence_ids。",
    }


def valid_rule_ids(ids: object, allowed: list[str]) -> bool:
    return (
        isinstance(ids, list) and 0 < len(ids) <= len(allowed)
        and all(isinstance(key, str) and key in allowed for key in ids)
        and len(set(ids)) == len(ids)
    )

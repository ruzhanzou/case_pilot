"""Bound user-facing clarification independently of model calls and evidence lookups."""

import re

from casepilot_api.context_review import ContextReview, Gap, Question

MAX_QUESTIONS = 3
USER_LIMITS = {"quick": 0, "standard": 3, "deep": None}
_NUMBERED = re.compile(r"^([1-3])(?:\.(?!\d)|[、:：)）])\s*(.+)$")
_UNSURE = {
    "暂不确定", "不确定", "不知道", "整组暂不确定", "unsure", "not sure", "i don't know",
    "not sure about this group",
}


def user_budget(data):
    used = data.get("user_rounds")
    if used is None:
        # Old editions saved an answer for every correction, even without a question.
        used = sum(bool(a.get("question")) for a in data.get("answers", []))
        used += int(data.get("status") == "waiting")
    return {"user_rounds": used, "max_user_rounds": USER_LIMITS[data.get("depth", "standard")]}


def question_text(summary):
    group = summary.get("questions", [])
    if len(group) < 2:
        return summary.get("question", "")
    return "\n".join(f"{i}. {item['question']}" for i, item in enumerate(group, 1))


def _normalize(text):
    text = _NUMBERED.sub(r"\2", text.strip())
    return " ".join(text.casefold().split()).rstrip("？?。.!！")


def unsure(text):
    lines = [line for line in text.splitlines() if line.strip()]
    return bool(lines) and all(_normalize(line) in _UNSURE for line in lines)


def _numbered(text):
    return {
        int(match[1]): match[2]
        for line in text.splitlines() if (match := _NUMBERED.match(line.strip()))
    }


def deferred_keys(prior, answer):
    keys = [q["key"] for q in prior.get("questions", [])] or [prior["gaps"][0]["key"]]
    if len(keys) > 1 and (numbered := _numbered(answer)):
        return {key for i, key in enumerate(keys, 1) if i in numbered and unsure(numbered[i])}
    return set(keys) if unsure(answer) else set()


def restore_deferred(review: ContextReview, skipped: list[Gap], reply_source: str | None):
    """Don't silently erase a deferred decision when answering a different question."""
    if not skipped:
        return
    rules = {r.id for r in review.rules}
    updated = {
        rule.id for rule in review.rules
        if any(f and f.source == reply_source for f in (rule.when, rule.observe, rule.criterion))
    }
    gaps = {g.key: g for g in review.gaps}
    for gap in skipped:
        current = gaps.get(gap.key)
        if not current and gap.blocks and set(gap.blocks) <= updated:
            # A later reply can settle an older decision together with the current one.
            # Grounding below still checks each field and any other outstanding gaps.
            continue
        if not current:
            current = gap.model_copy()
            review.gaps.append(current)
        # Never weaken a newly reported conflict. Missing rule IDs mean the
        # affected scope cannot be isolated safely in the updated review.
        affected = list(dict.fromkeys([*current.blocks, *gap.blocks]))
        if set(affected) - rules or (review.structured and not (current.blocks and gap.blocks)):
            affected = ["*"]
        current.blocks = affected
        current.conflict |= gap.conflict
        if gap.priority == "blocking" or current.priority == "optional":
            current.priority = gap.priority


def _answered(reply):
    prompts = reply["question"].splitlines()
    if len(prompts) > 1 and (numbered := _numbered(reply["answer"])):
        return [_normalize(q) for i, q in enumerate(prompts, 1) if i in numbered]
    return [_normalize(q) for q in prompts]


def select_questions(review: ContextReview, answers, deferred, depth, rounds):
    """Keep only distinct, actionable gaps. A legacy single question targets the first gap."""
    candidates = {q.key: q for q in review.questions}
    if review.gaps and review.question and not any(
        q.question == review.question for q in review.questions
    ):
        key = review.gaps[0].key
        candidates.setdefault(
            key, Question(key=key, question=review.question, options=review.options)
        )
    seen = {line for reply in answers for line in _answered(reply)}
    selected = []
    # The model's query belongs to its first gap, even if a different question survives.
    first_key = review.gaps[0].key if review.gaps else None
    for gap in sorted(review.gaps, key=lambda g: g.priority != "blocking"):
        q = candidates.pop(gap.key, None)
        if q is None or gap.key in deferred or gap.priority == "optional":
            continue
        if gap.priority == "important" and (depth == "quick" or rounds >= 13):
            continue
        normalized = _normalize(q.question)
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        if not selected and gap.key != first_key:
            review.gaps.remove(gap)
            review.gaps.insert(0, gap)
            review.query = ""
        q.options = list(dict.fromkeys(opt for opt in q.options if not unsure(opt)))
        selected.append(q)
        if len(selected) == MAX_QUESTIONS:
            break
    review.questions = selected
    review.question = selected[0].question if selected else ""
    review.options = selected[0].options if selected else []

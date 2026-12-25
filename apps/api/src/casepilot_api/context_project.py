"""Keep user-supplied project background separate from public product knowledge."""

import re

from casepilot_api.context_questions import unsure
from casepilot_api.context_review import ContextReview, Fact, Gap

BACKGROUND = "project_background"


def _user_quote(fact: Fact | None, goal, answers, project_name):
    if not fact or fact.text == project_name or unsure(fact.text):
        return False
    if fact.source == "goal":
        text = goal
    elif match := re.fullmatch(r"answer:([1-9][0-9]*)", fact.source):
        index = int(match[1]) - 1
        if index >= len(answers):
            return False
        text = answers[index]["answer"]
    else:
        return False
    return not unsure(text) and fact.text in text


def project_review(review: ContextReview, goal, answers, *, bound, name=None, prior=None):
    """Never bind a directory project by model output, or let it downgrade a binding."""
    prior = prior or {}
    if bound or prior.get("project_kind") == "internal":
        review.project_kind = "internal"
    if review.project_kind != "external":
        review.knowledge_notes = []
    if review.project_kind != "internal":
        review.project_background = None
        return review

    # An update may omit unchanged text. Reuse only this build's actual user quote.
    previous = prior.get(BACKGROUND)
    for fact in (review.project_background, Fact.model_validate(previous) if previous else None):
        if _user_quote(fact, goal, answers, name):
            review.project_background = fact
            return review

    # Discard premature details, search queries and product guesses. The original
    # goal and replies remain on the edition for the next assessment.
    zh = bool(re.search(r"[\u3400-\u9fff]", goal))
    scope = "待补充项目背景" if zh else "Project background needed"
    question = (
        "请先用一两句话介绍这个内部项目，谁在用它、用它完成什么工作？"
        if zh else "First, who uses this internal project and what do they use it for?"
    )
    return ContextReview(
        scope=scope, project_kind="internal", project_background=None, targets=[], rules=[],
        details=[], facts=[], fact_sources=[], constraints=[], constraint_sources=[],
        assumptions=[], exclusions=[], verified_scope="", query="", question=question, options=[],
        gaps=[Gap(key=BACKGROUND, priority="blocking", description=scope,
                  conflict=False, blocks=["*"])],
    )

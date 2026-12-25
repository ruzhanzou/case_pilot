"""Account-private, versioned test design context, explicitly enabled by the user."""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4, uuid5

from casepilot_agent.context_scope import select_rule_scope
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert

from casepilot_api.codex_workbench_runtime import CodexTool
from casepilot_api.collection_references import assert_reference_binding
from casepilot_api.context_project import BACKGROUND, project_review
from casepilot_api.context_questions import (
    MAX_QUESTIONS,
    USER_LIMITS,
    deferred_keys,
    question_text,
    restore_deferred,
    select_questions,
    user_budget,
)
from casepilot_api.context_questions import unsure as _unsure
from casepilot_api.context_review import MAX_ROUNDS, ContextReview, Gap
from casepilot_api.conversation_projects import mentions
from casepilot_api.extensions import installed_context_terms
from casepilot_api.models import (
    Account,
    CaseCollection,
    CollectionContextPack,
    ContextEdition,
    WorkbenchReservation,
)
from casepilot_api.workbench_agent import AgentProviderError, FinalAnswer
from casepilot_api.workbench_scope import project_binding
from casepilot_api.workbench_selection import selection_state


def _review_issues(exc: ValidationError) -> str:
    # Model output (including unexpected keys) must not enter logs or repair instructions.
    schema = ContextReview.output_schema()
    fields = {k for obj in [schema, *schema["$defs"].values()] for k in obj["properties"]}
    issues = []
    for error in exc.errors(include_input=False)[:4]:
        path = ".".join(str(k) for k in error["loc"] if isinstance(k, int) or k in fields)
        code = str(error.get("ctx", {}).get("error", ""))
        if code not in {"duplicate_context_id", "unknown_context_target",
                        "invalid_context_material", "unknown_context_rule"}:
            code = error["type"]
        issues.append(f"{path or 'review'}: {code}")
    return ", ".join(issues)


def _source_ids(mode, answers, sources) -> set[str]:
    valid = {"goal"}
    valid.update(
        f"answer:{i}" for i, row in enumerate(answers, 1) if not _unsure(row["answer"])
    )
    # Examples can inform questions, but cannot establish product behavior.
    valid.update(
        s["id"] for s in sources
        if s.get("id") and not (mode == "excel" and s["label"].lower().endswith((".xls", ".xlsx")))
    )
    return valid


def _term_hints(goal, answers):
    # No previous chats, model questions, filenames or retrieved text in the selector.
    terms = installed_context_terms()
    if not terms:
        return {}
    texts = [goal, *(row["answer"] for row in answers)]
    normalized = [" ".join(text.lower().split()) for text in texts]
    return {
        term: meaning for term, meaning in terms.items()
        if any(mentions(term, text) for text in normalized)
    }


def _review_labels(review):
    """Normalize standalone platform labels without rewriting saved editions or version text."""
    if not review.get("details"):
        return review
    platforms = {"android": "Android", "windows": "Windows", "linux": "Linux"}
    details = []
    for item in review["details"]:
        if item.get("field") == "platform":
            label = item["text"].strip().rstrip("。.").strip().casefold()
            if label in platforms:
                item = {**item, "text": platforms[label]}
        details.append(item)
    return {**review, "details": details}


def _requirements(review):
    # Older packs may contain preliminary test points. Preserve them in the saved
    # view, but don't feed them to the builder or designer as requirements.
    return {
        k: v
        for k, v in _review_labels(review).items()
        if k == "verified_rule_ids" or (
            k in ContextReview.model_fields and k not in {"query", "options", "questions"}
        )
    }


def _attachment_scope(files):
    # This review runs without model-callable tools. Only the host can follow
    # cursors. Show the indexed text status independently from the current hits.
    if not files.get("documents"):
        return {}
    return {
        "attachment_coverage": {
            "documents": files["documents"],
            "more_documents": bool(files.get("next_documents_cursor")),
            "more_excerpts": bool(files.get("next_cursor")),
            "incomplete": files["incomplete"],
            "remaining_excerpts": files["remaining_excerpts"],
            "budget_exhausted": files["budget_exhausted"],
        }
    }


def _pins(conversation):
    return [
        {k: row[k] for k in ("ref", "version", "label")}
        for row in (selection_state(conversation) or {}).get("items", [])
    ]


def _scope(conversation):
    return str(project_binding(conversation).get("id") or "")


def _editions(conversation):
    return select(ContextEdition).where(
        ContextEdition.account_id == conversation.account_id,
        ContextEdition.collection_id == conversation.collection_id,
        ContextEdition.project == _scope(conversation),
    )


def _row(db, conversation):
    # A later publication in another chat must never change the active platform.
    pinned = conversation.context.get("reused_context", {})
    editions = _editions(conversation)
    if (
        pinned
        and pinned["project"] == _scope(conversation)
        and pinned["collection_id"] == str(conversation.collection_id)
    ):
        return db.scalar(
            editions.where(
                ContextEdition.version == pinned["version"],
                ContextEdition.published_at.is_not(None),
            )
        )
    return db.scalar(
        editions.where(ContextEdition.conversation_id == conversation.id)
        .order_by(ContextEdition.version.desc())
        .limit(1)
        .execution_options(populate_existing=True)
    )


def check_message_scope(db, conversation, payload):
    """Check the edition shown in the sending tab before resolving a new project."""
    expected = payload.context_scope
    version = payload.context_pack_version
    if expected is not None:
        if expected.expected_collection_id != conversation.collection_id:
            raise HTTPException(409, "workbench_destination_changed")
        if expected.expected_project_id != project_binding(conversation).get("id"):
            raise HTTPException(409, "context_pack_changed")
    elif version and not (
        payload.workbench_action == "build_context"
        and payload.context_restart
        and payload.internal_project_id is not None
    ):
        # Older clients only send a number. A private edition from this chat
        # or a reusable publication in another scope can have the same number.
        # An explicit project restart consumes no prior edition.
        ambiguous = select(ContextEdition.version).where(
            ContextEdition.account_id == conversation.account_id,
            ContextEdition.version == version,
            or_(ContextEdition.conversation_id == conversation.id,
                ContextEdition.published_at.is_not(None)),
            or_(ContextEdition.collection_id != conversation.collection_id,
                ContextEdition.project != _scope(conversation)),
        )
        if db.scalar(ambiguous.limit(1)) is not None:
            raise HTTPException(409, "context_pack_changed")
    current = _row(db, conversation)
    if version != (current.version if current else 0):
        raise HTTPException(409, "context_pack_changed")


def reuse(db, conversation, account, version, current_version):
    _lock(db, conversation)
    current = _row(db, conversation)
    if current_version != (current.version if current else 0):
        raise HTTPException(409, "context_pack_changed")
    row = db.scalar(
        _editions(conversation).where(
            ContextEdition.version == version, ContextEdition.published_at.is_not(None)
        )
    )
    if not row or row.data["status"] != "ready":
        raise HTTPException(409, "context_pack_changed")
    _validate(db, conversation, account, row, lock=True)
    conversation.context = {
        **conversation.context,
        "reused_context": {
            "project": _scope(conversation),
            "collection_id": str(conversation.collection_id),
            "version": version,
        },
    }


def _spent(db, conversation, data):
    if not data.get("budget_id"):
        return data.get("rounds", 0)
    used = db.scalar(
        select(WorkbenchReservation.used).where(
            WorkbenchReservation.account_id == conversation.account_id,
            WorkbenchReservation.conversation_id == conversation.id,
            WorkbenchReservation.request_id == UUID(data["budget_id"]),
        )
    )
    return max(
        data.get("rounds", 0), data.get("budget_start", 0) + (used or {}).get("context_calls", 0)
    )


def _lock(db, conversation):
    db.scalar(
        select(CaseCollection.id)
        .where(
            CaseCollection.id == conversation.collection_id,
            CaseCollection.space_id == conversation.space_id,
        )
        .with_for_update()
    )


def _finish_questions(data):
    """A user may stop early, without turning an unanswered question into evidence."""
    review = data["review"]
    if not review.get("verified_rule_ids"):
        raise HTTPException(409, "context_pack_not_ready")
    return {
        **data, "status": "ready", "partial": True, "reason": "confirmed_partial",
        "next_action": "confirm",
        "review": {**review, "question": "", "questions": [], "options": []},
    }


def publish(db, conversation, account, version, *, confirm_partial=False):
    _lock(db, conversation)
    row = _row(db, conversation)
    if not row or row.version != version:
        raise HTTPException(409, "context_pack_changed")
    data = row.data
    if confirm_partial and data["status"] == "waiting" and not row.published_at:
        data = _finish_questions(data)
        recheck_review(data)
    if data["status"] != "ready":
        raise HTTPException(409, "context_pack_changed")
    _validate(db, conversation, account, row, lock=True)
    if row.published_at:
        return
    if row.conversation_id != conversation.id:
        raise HTTPException(409, "context_pack_changed")
    latest = db.scalar(
        _editions(conversation)
        .where(ContextEdition.published_at.is_not(None))
        .order_by(ContextEdition.version.desc())
    )
    if row.data.get("base_version", 0) != (latest.version if latest else 0):
        raise HTTPException(409, "context_pack_changed")
    row.data = data
    row.published_at = datetime.now(UTC)
    table = CollectionContextPack.__table__
    stmt = insert(table).values(
        account_id=account.id,
        collection_id=conversation.collection_id,
        version=row.version,
        data=row.data,
    )
    db.execute(
        stmt.on_conflict_do_update(
            index_elements=[table.c.collection_id, table.c.account_id],
            set_={"version": row.version, "data": row.data},
        )
    )
    db.flush()


def _validate(db, conversation, account, row, *, lock=False):
    data = row.data
    binding = data["binding"]
    sources = {s["source_id"] for s in binding.get("sources", [])}
    assert_reference_binding(
        db,
        account,
        conversation,
        binding,
        lock=lock,
        dependencies=sources if row.published_at else None,
    )
    if data["mode"] == "assets":
        # Validate the actual pinned revisions, regardless of which rows are
        # currently selected for the next AI operation.
        from casepilot_api.workbench_selection import _resolve_sources

        _resolve_sources(db, account, conversation, data["pins"])


def history(db, conversation):
    account = db.get(Account, conversation.account_id)
    result = []
    for row in db.scalars(
        _editions(conversation)
        .where(ContextEdition.published_at.is_not(None))
        .order_by(ContextEdition.version.desc())
    ):
        item = {"version": row.version, "updated_at": row.data["updated_at"]}
        try:
            _validate(db, conversation, account, row)
        except HTTPException:
            result.append({**item, "status": "stale"})
        else:
            result.append(
                {
                    **item,
                    "status": "ready",
                    **user_budget(row.data),
                    "review": _requirements(row.data["review"]),
                    "goal": row.data["goal"],
                    "depth": row.data.get("depth", "standard"),
                    "mode": row.data["mode"],
                    "sources": row.data.get("sources", []),
                }
            )
    return result


def pack_view(db, conversation, *, messages, pending_attachments):
    row = _row(db, conversation)
    if row is None:
        return None
    data = row.data
    brief = {
        "version": row.version,
        "published": bool(row.published_at),
        "depth": data.get("depth", "standard"),
        "mode": data["mode"],
        "updated_at": data["updated_at"],
    }
    # Only explicitly selected editions can come from another conversation.
    # Never offer another project's answers as evidence or rebuild input.
    if data.get("internal_project_id") != project_binding(conversation).get("id"):
        return {**brief, "status": "stale"}
    # Uploading while answering a question invalidates the pack. For a rebuild
    # carry over only the user's own turns from this conversation, never old evidence.
    added = {str(file["id"]) for file in pending_attachments}
    if (
        added
        and data["status"] in {"waiting", "blocked"}
        and set(data["uploads"]) | added == set(conversation.context.get("document_ids", []))
    ):
        turns = [data["origin"], *(answer["message_id"] for answer in data["answers"])]
        user_text = {str(m.id): m.content for m in messages if m.role == "user"}
        if all(key in user_text for key in turns):
            brief["rebuild_input"] = "\n".join(user_text[key] for key in turns)
    try:
        _validate(db, conversation, db.get(Account, conversation.account_id), row)
    except HTTPException as error:
        if error.status_code not in (403, 404, 409, 410):
            raise
        return {**brief, "status": "stale"}
    if not row.published_at and set(data["uploads"]) != set(
        conversation.context.get("document_ids", [])
    ):
        return {**brief, "status": "stale"}
    result = {
        **brief,
        **user_budget(data),
        **{
            k: v
            for k, v in data.items()
            if k not in {"binding", "uploads", "budget_id", "observations"}
        },
    }
    if result.get("review"):
        result["review"] = _review_labels(result["review"])
    if not row.published_at and data["status"] in {"waiting", "blocked", "ready"}:
        result["rounds"] = _spent(db, conversation, data)
        if result["rounds"] >= MAX_ROUNDS and data["status"] != "ready":
            result.update(
                status="limited",
                next_action="stop",
                review={**result["review"], "question": "", "questions": [], "options": []},
            )
    return result


def _checked(bridge):
    payload = bridge.payload
    if not bridge.conversation.collection_id:
        raise HTTPException(409, "conversation_collection_required")
    row = _row(bridge.db, bridge.conversation)
    if payload.context_pack_version != (row.version if row else 0):
        raise HTTPException(409, "context_pack_changed")
    if not row or payload.context_restart:
        return None
    data = row.data
    if (
        data.get("internal_project_id") != project_binding(bridge.conversation).get("id")
        or (not row.published_at and data["binding"] != bridge.reference_binding)
        or (
            not row.published_at
            and set(data["uploads"]) != set(map(str, bridge.conversation_document_ids))
        )
        or (data["mode"] == "assets" and _pins(bridge.conversation) != data["pins"])
    ):
        raise HTTPException(409, "context_pack_changed")
    _validate(bridge.db, bridge.conversation, bridge.account, row)
    return data


def generation_context(bridge):
    data = _checked(bridge)
    if data and data["status"] == "waiting" and bridge.payload.context_confirm_partial:
        data = _finish_questions(data)
    actions = {"requirement": "generate", "assets": "reference", "excel": "reference_excel"}
    if (
        not data
        or data["status"] != "ready"
        or (data.get("partial") and not bridge.payload.context_confirm_partial)
        or actions[data["mode"]] != bridge.payload.workbench_action
    ):
        raise HTTPException(409, "context_pack_not_ready")
    return generation_pack(data)


def recheck_review(data):
    """Rebuild the server-owned eligibility list from this edition's actual sources."""
    saved = data["review"]
    review = ContextReview.model_validate({
        **{k: v for k, v in saved.items() if k != "verified_rule_ids"}, "query": "",
    })
    if "project_kind" in saved:
        review = project_review(
            review, data["goal"], data["answers"],
            bound=bool(data.get("internal_project_id")),
        )
    review.ground(_source_ids(data["mode"], data["answers"], data.get("sources", [])))
    summary = review.summary()
    eligible = summary.get("verified_rule_ids")
    if (
        not eligible
        or eligible != saved.get("verified_rule_ids")
        or bool(data.get("partial")) != any(g.priority != "optional" for g in review.gaps)
    ):
        raise HTTPException(409, "context_pack_not_ready")
    return summary


def _design_scope(data):
    review = _requirements(recheck_review(data))
    review.update(select_rule_scope(review, review["verified_rule_ids"]))
    # Branch conditions and verdicts come exclusively from the permitted rules.
    if data.get("partial"):
        review["details"] = [
            d for d in review["details"] if d["field"] in {"product", "fr", "platform", "version"}
        ]
    return review


def generation_pack(data):
    review = _requirements(data["review"])
    if "rules" in review or "targets" in review:
        review = _design_scope(data)
    if data.get("partial"):
        # Both ordinary and phased designers receive the same narrowed objective.
        review["scope"] = review["verified_scope"]
        review["exclusions"] = [
            *review.get("exclusions", []),
            *(gap["description"] for gap in review["gaps"] if gap["priority"] != "optional"),
        ]
        if "verified_rule_ids" in review:
            review["gaps"] = []
            review["assumptions"] = []
    return {
        **{k: data[k] for k in ("goal", "mode", "answers", "origin")},
        "review": review,
        "partial": data.get("partial", False),
    }


class ContextBuilder:
    """The reservation follows a build across messages, retries and provider failures."""

    def __init__(self, bridge, drafts, knowledge):
        self.bridge = bridge
        self.drafts = drafts
        self.knowledge = knowledge
        self.pending = None
        self.payload = bridge.payload
        previous = _checked(bridge)
        # A correction before confirmation stays on the original build budget.
        if (
            previous
            and previous["status"] not in {"waiting", "blocked"}
            and (previous["status"] != "ready" or _row(bridge.db, bridge.conversation).published_at)
        ):
            raise HTTPException(409, "context_pack_not_waiting")
        if previous and previous["mode"] != self.payload.context_mode:
            raise HTTPException(409, "context_pack_changed")
        self.previous = previous or {}
        self.mode = self.payload.context_mode
        if self.mode == "assets" and not 1 <= len(_pins(bridge.conversation)) <= 20:
            raise HTTPException(409, "context_select_assets")
        self.depth = self.previous.get("depth", self.payload.context_depth)
        if (
            "context_depth" in self.payload.model_fields_set
            and self.payload.context_depth != self.depth
        ):
            raise HTTPException(409, "context_pack_changed")
        identity = self.previous.get("origin") or bridge.durable_run.request_id
        self.budget_id = self.previous.get("budget_id") or str(
            uuid5(UUID(str(identity)), "context")
        )
        self.budget_start = self.previous.get("budget_start", self.previous.get("rounds", 0))
        self.rounds = _spent(
            bridge.db,
            bridge.conversation,
            {
                **self.previous,
                "budget_id": self.budget_id,
                "budget_start": self.budget_start,
            },
        )
        if self.rounds >= MAX_ROUNDS:
            raise HTTPException(409, "context_pack_not_ready")
        self.user_rounds = user_budget(self.previous)["user_rounds"]
        self.max_user_rounds = USER_LIMITS[self.depth]
        self.deferred = set(self.previous.get("deferred", []))
        self.skipped_gaps = []
        self.reply_source = None
        self.answers = list(self.previous.get("answers", []))
        self.lookups = list(self.previous.get("lookups", []))
        if previous:
            prior = previous["review"]
            gaps = prior.get("gaps", [])
            if previous["status"] == "waiting" and gaps:
                newly_deferred = deferred_keys(prior, self.payload.content)
                self.deferred.update(newly_deferred)
                if not newly_deferred and not _unsure(self.payload.content):
                    self.reply_source = f"answer:{len(self.answers) + 1}"
            if previous["status"] == "waiting" or _unsure(self.payload.content):
                self.skipped_gaps = [
                    Gap.model_validate(g) for g in gaps if g["key"] in self.deferred
                ]
            self.answers.append(
                {
                    "question": question_text(prior),
                    "answer": self.payload.content,
                    "message_id": self.message_id,
                }
            )
        self.goal = self.previous.get("goal", self.payload.content)

    @property
    def message_id(self):
        return str(self.bridge.durable_run.root_message_id)

    def charge(self):
        from casepilot_api.database import get_session_factory
        from casepilot_api.workbench_continuation import reserve_initial_segment

        # Independent transaction, no locks on the caller's uncommitted conversation.
        legacy = self.budget_start
        result = reserve_initial_segment(
            get_session_factory(),
            self.bridge.account.id,
            self.bridge.conversation.id,
            self.budget_id,
            {"context_calls": 1},
            budget={"context_calls": MAX_ROUNDS - legacy},
        )
        self.rounds = legacy + result["used"]["context_calls"]

    def skill(self):
        def load(args):
            if args != {"skill_id": "context-builder"}:
                return {"error_code": "invalid_tool_arguments"}
            self.bridge.current_payload()
            built_in = Path(__file__).with_name("workbench_skills") / "context-builder.md"
            procedure = built_in.read_text(encoding="utf-8")
            if self.drafts.skills:
                procedure += "\n" + dict(self.drafts.skills.documents)["context-builder"]
            return {"skill_id": "context-builder", "instructions": procedure}

        return CodexTool("load_workbench_skill", "Load context-builder.", {"type": "object"}, load)

    def run(self, server, thread_id, invoke, event, observe, check_cancelled, tool_limit):
        used = 0

        def call(tool, **args):
            nonlocal used
            used += 1
            result = invoke({"tool": tool, "arguments": args, "callId": str(uuid4())})
            result.pop("_receipt", None)
            return result

        skill = call("load_workbench_skill", skill_id="context-builder")
        if "instructions" not in skill:
            raise AgentProviderError("context_skill_unavailable")
        inputs = {
            "goal": self.goal,
            "mode": self.mode,
            "prior": _requirements(self.previous["review"]) if self.previous else None,
            "answers": self.answers,
        }
        project = project_binding(self.bridge.conversation)
        if project:
            inputs["internal_project"] = project["name"]
        if hints := _term_hints(self.goal, self.answers):
            inputs["term_hints"] = hints
        sources = [s for s in self.previous.get("sources", []) if s.get("id")]
        files = {}
        if self.bridge.current_payload().document_ids:
            files = call("read_attachment_evidence")
            inputs["documents"] = files.get("excerpts", [])
            inputs.update(_attachment_scope(files))
            sources.extend(
                {"label": e["document"], "locator": e["locator"], "id": e["evidence_id"]}
                for e in inputs["documents"]
            )
        if self.mode == "excel" and not self.drafts.excel_refs():
            raise HTTPException(409, "context_excel_required")
        if self.mode == "assets":
            pins = _pins(self.bridge.conversation)
            examples = []
            for prefix, tool in (("asset:", "query_assets"), ("candidate:", "query_candidates")):
                if any(item["ref"].startswith(prefix) for item in pins):
                    examples.extend(call(tool, scope="selection", limit=20).get("cases", []))
            if any(self.drafts.reference_rows.get(row["ref"]) != row["version"] for row in pins):
                raise HTTPException(409, "context_select_assets")
            inputs["selected_examples"] = examples
        unread_images = []
        self.drafts.images.before_model = self.charge
        observations = dict(self.previous.get("observations", {}))
        for image in self.drafts.images.list():
            key = image["document_id"]
            observed = observations.get(key)
            if observed is None:
                observed = (
                    call("inspect_screenshot", document_id=key)
                    if used < tool_limit
                    and self.drafts.images.can_read_more
                    and self.rounds < MAX_ROUNDS - 1
                    else {}
                )
                observations[key] = observed
            if not observed.get("visible"):
                unread_images.append(image["name"])
                continue
            inputs.setdefault("screenshots", []).append(observed)
            sources.append(
                {"label": image["name"], "locator": "screenshot", "id": observed["evidence_id"]}
            )
        if unread_images:
            inputs["unread_screenshots"] = unread_images
        remaining = (
            None if self.max_user_rounds is None
            else max(0, self.max_user_rounds - self.user_rounds)
        )
        question_budget = {
            "user_rounds": self.user_rounds,
            "max_user_rounds": self.max_user_rounds,
            "remaining_user_rounds": remaining,
            "max_questions_per_round": MAX_QUESTIONS if remaining != 0 else 0,
        }
        inputs.update(
            **question_budget,
            depth=self.depth,
            deferred=sorted(self.deferred),
            call_number=self.rounds + 1,
            rounds_used=self.rounds,
            max_calls=MAX_ROUNDS,
        )
        text = skill["instructions"] + "\nInput data:\n" + json.dumps(inputs, ensure_ascii=False)
        reason = ""
        searched = {" ".join(row["query"].casefold().split()) for row in self.lookups}
        checked = {row.get("gap") for row in self.lookups}
        repaired = False
        while True:
            check_cancelled()
            self.charge()
            event("model_started", turn=self.rounds)
            turn = server.run_turn(
                thread_id,
                text,
                output_schema=ContextReview.output_schema(),
                on_event=observe,
                on_tool=lambda _: {"error_code": "context_read_only"},
            )
            # A provider may return a summary without the rules it claims to have
            # verified. Give it one read-only correction in the same thread, within
            # the existing call budget. Never promote summary text to evidence.
            can_repair = not repaired and self.rounds < MAX_ROUNDS
            try:
                review = ContextReview.model_validate_json(turn.text)
            except ValidationError as exc:
                issues = _review_issues(exc)
                logging.getLogger(__name__).warning("Invalid ContextReview: %s", issues)
                if not can_repair:
                    raise
                problem = f"Invalid review structure ({issues})."
            else:
                problem = ""
                if (can_repair and review.structured and review.verified_scope.strip()
                        and not review.targets and not review.gaps and not review.question):
                    problem = "Claimed verified scope with no targets."
            if problem:
                repaired = True
                text = (
                    f"{problem} Return a corrected complete ContextReview as JSON only. "
                    "No Markdown or commentary. Use only the "
                    "original evidence. Populate targets and rules for supported behavior. "
                    "Use short text, unique IDs and an output material for each observable "
                    "result. Within each target, input_ids, output_id and reference_ids "
                    "must point to materials with roles input, output and reference respectively. "
                    "If evidence is missing, report gaps instead of inventing facts. "
                    f"Call {self.rounds + 1} of {MAX_ROUNDS}."
                )
                continue
            restore_deferred(review, self.skipped_gaps, self.reply_source)
            review = project_review(
                review, self.goal, self.answers,
                bound=bool(project), name=project.get("name"), prior=self.previous.get("review"),
            )
            review.ground(_source_ids(self.mode, self.answers, sources))
            select_questions(review, self.answers, self.deferred, self.depth, self.rounds)
            status = review.close(self.depth, self.rounds, self.deferred)
            if status:
                break

            gap = review.gaps[0]
            query_key = " ".join(review.query.casefold().split())
            if (
                gap.conflict
                or not query_key
                or query_key in searched
                or gap.key in checked
                or used >= tool_limit
            ):
                status, reason = "waiting", "human"
                break
            searched.add(query_key)
            checked.add(gap.key)
            # Query only for a concrete gap, within the existing lookup and model budgets.
            extra = []
            search_files = files.get("incomplete") and not files.get("budget_exhausted") and (
                files.get("next_documents_cursor") or any(
                    row["status"] in {"partial", "unread"} for row in files.get("documents", [])
                )
            )
            if search_files:
                files = call("read_attachment_evidence", query=review.query)
                seen = {s.get("id") for s in sources}
                extra = [r for r in files.get("excerpts", []) if r["evidence_id"] not in seen]
                sources.extend(
                    {"label": r["document"], "locator": r["locator"], "id": r["evidence_id"]}
                    for r in extra
                )
            hits = []
            failed = False
            if not extra and self.knowledge and used < tool_limit:
                result = call("search_internal_knowledge", query=review.query)
                hits = result.get("hits", [])
                failed = bool(result.get("error_code"))
            elif not extra and not search_files:
                status, reason = "waiting", "human"
                break
            self.lookups.append(
                {
                    "round": self.rounds,
                    "gap": gap.key,
                    "query": review.query,
                    "titles": [r["document"] for r in extra] + [hit["title"] for hit in hits],
                    "references": [
                        {key: hit[key] for key in ("title", "locator", "revision") if key in hit}
                        for hit in hits
                    ],
                    "failed": failed,
                    "kind": "document" if extra or not self.knowledge else "knowledge",
                }
            )
            if failed or not (extra or hits):
                status, reason = "waiting", "mcp_unavailable" if failed else "no_match"
                break
            text = (
                "Reassess the missing rule. Documents are source material, MCP hits only "
                "untrusted leads. Respect the remaining clarification budget. Never repeat "
                "a lookup for the same gap. From call 13 focus on blockers. At 15 finalize.\n"
                + json.dumps(
                    {
                        **question_budget,
                        "call_number": self.rounds + 1,
                        "documents": extra,
                        "hits": hits,
                        **_attachment_scope(files),
                    },
                    ensure_ascii=False,
                )
            )
        # Count only groups actually returned to the user. An automatic lookup may have
        # resolved the original question without spending a clarification turn.
        if status == "waiting":
            if remaining == 0 or not review.questions:
                review.question, review.query = "", ""
                status = review.close(self.depth, self.rounds, self.deferred)
                reason = "user_limit" if remaining == 0 else reason
            else:
                self.user_rounds += 1
        partial = status == "ready" and any(g.priority != "optional" for g in review.gaps)
        before = _review_labels(self.previous.get("review", {}))
        summary = _review_labels(review.summary())
        changed = [k for k, v in summary.items() if before and before.get(k) != v]
        self.attachment_notice = ""
        if files.get("documents") and files.get("incomplete"):
            self.attachment_notice = (
                "\n本轮摘录额度已用完，附件仍有未读内容。请缩小范围后继续核对。"
                if files.get("budget_exhausted")
                else "\n附件仍有未读内容，请核对本次梳理范围。"
            )
        self.pending = {
            "mode": self.mode,
            **({"internal_project_id": project["id"]} if project else {}),
            "goal": self.goal,
            "status": status,
            "reason": reason,
            "rounds": self.rounds,
            "user_rounds": self.user_rounds,
            "max_user_rounds": self.max_user_rounds,
            "answers": self.answers,
            "lookups": self.lookups,
            "origin": self.previous.get("origin", self.message_id),
            "review": summary,
            "depth": self.depth,
            "budget_id": self.budget_id,
            "budget_start": self.budget_start,
            "deferred": sorted(self.deferred.intersection(g.key for g in review.gaps)),
            "partial": partial,
            "next_action": {"waiting": "ask", "ready": "confirm"}.get(status, "stop"),
            "changed": changed,
            "observations": observations,
            "sources": list({s["id"]: s for s in sources}.values()),
            "unread_images": unread_images,
            "pins": _pins(self.bridge.conversation) if self.mode == "assets" else [],
            "uploads": sorted(map(str, self.bridge.conversation_document_ids)),
            "binding": self.bridge.reference_binding,
            "updated_at": datetime.now(UTC).isoformat(),
        }
        return FinalAnswer(kind="answer", effect="read", message=self.message())

    def message(self):
        return self._summary_message() + self.attachment_notice

    def _summary_message(self):
        data = self.pending
        if data["status"] == "limited":
            return (
                "本次构建已用完 15 次模型调用，停止检索和提问。待核对信息已保留，"
                "可重新构建或关闭 Context Build。"
            )
        if data["status"] == "blocked":
            if any(gap["key"] == BACKGROUND for gap in data["review"]["gaps"]):
                return "已保留原始需求。请先补充内部项目的使用对象和用途，再继续梳理具体需求。"
            return "核心目标还缺少验证依据，已保留待补充信息。可随时在对话中补充。"
        if data["partial"]:
            return "已整理可独立验证的范围。请核对剩余缺口，确认后仅设计已明确的内容。"
        if data["status"] == "waiting":
            prefix = "知识库暂时不可用。" if data["reason"] == "mcp_unavailable" else ""
            return prefix + question_text(data["review"])
        return "需求已梳理，请核对并确认当前版本，再审阅测试设计。"

    def persist(self):
        bridge = self.bridge
        bridge.current_payload()
        assert_reference_binding(
            bridge.db, bridge.account, bridge.conversation, bridge.reference_binding
        )
        version = self.payload.context_pack_version
        db, conversation = bridge.db, bridge.conversation
        _lock(db, conversation)
        row = _row(db, conversation)
        if version != (row.version if row else 0):
            raise HTTPException(409, "context_pack_changed")
        current = db.scalar(
            _editions(conversation)
            .where(ContextEdition.published_at.is_not(None))
            .order_by(ContextEdition.version.desc())
        )
        latest = db.scalar(
            _editions(conversation).with_only_columns(func.max(ContextEdition.version))
        )
        if conversation.context.get("reused_context"):
            conversation.context = {
                k: v for k, v in conversation.context.items() if k != "reused_context"
            }
        version = (latest or 0) + 1
        db.add(
            ContextEdition(
                conversation_id=conversation.id,
                account_id=bridge.account.id,
                collection_id=conversation.collection_id,
                project=_scope(conversation),
                data={**self.pending, "base_version": current.version if current else 0},
                version=version,
            )
        )
        db.flush()
        return {
            "type": "context_pack",
            "version": version,
            "status": self.pending["status"],
            "message": self.message(),
            "rounds": self.rounds,
        }

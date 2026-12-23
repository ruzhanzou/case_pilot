"""Authorized current-revision retrieval for the Codex workbench.

The agent supplies a natural-language request and optional short concept terms.
Retrieval is lexical over existing revision search fields, not vector search.
"""

import re
from uuid import UUID

from sqlalchemy import case, select

from casepilot_api.models import (
    CaseCollection,
    CollectionCaseMembership,
    TestCase,
    TestCaseRevision,
)
from casepilot_api.workbench_selection import authorize, selection_state
from casepilot_api.workbench_sources import bounded_rows


def search_terms(query, keywords):
    query = re.sub(r"^(?:请|帮我|请帮我)?(?:找出|查找|搜索|查询|找一下|找)?", "", query.strip())
    query = re.sub(r"(?:的?(?:测试)?用例|相关(?:的)?用例)[。？?！!]*$", "", query).strip()
    values = list(keywords[:8]) + re.findall(r"[\w-]{2,}", query[:300])
    terms = [v.strip().lower() for v in values if 2 <= len(v.strip()) <= 80]
    return tuple(dict.fromkeys(terms))[:8]


class CodexCaseAssets:
    def __init__(self, db, account, conversation):
        self.db = db
        self.account = account
        self.conversation = conversation

    def _query(self, *columns, scope, collection_id):
        authorize(self.db, self.account, self.conversation)
        conversation = self.conversation
        memberships = (
            select(CollectionCaseMembership.test_case_id)
            .join(CaseCollection, CaseCollection.id == CollectionCaseMembership.collection_id)
            .where(
                CaseCollection.space_id == conversation.space_id,
                CaseCollection.deleted_at.is_(None),
            )
        )
        if collection_id:
            memberships = memberships.where(CaseCollection.id == UUID(str(collection_id)))
        if scope == "current_collection":
            memberships = memberships.where(CaseCollection.id == conversation.collection_id)
        if scope not in {"space", "current_collection", "selection"}:
            raise ValueError("invalid_source_scope")
        query = (
            select(*columns).select_from(TestCase)
            .join(TestCaseRevision, TestCase.current_revision_id == TestCaseRevision.id)
            .where(
                TestCaseRevision.test_case_id == TestCase.id,
                TestCase.space_id == conversation.space_id,
                TestCase.deleted_at.is_(None),
                TestCase.id.in_(memberships),
            )
        )
        if scope == "selection":
            state = selection_state(conversation) or {}
            ids = [UUID(i["case_id"]) for i in state.get("items", []) if i["kind"] == "asset"]
            query = query.where(TestCase.id.in_(ids))
        return query

    def search(self, query="", keywords=(), *, scope="current_collection", collection_id=None,
               priorities=(), limit=10, offset=0):
        """Return concise ranked summaries; no steps or preconditions in responses."""
        rev = TestCaseRevision
        terms = search_terms(query, keywords)
        limit = max(1, min(25, int(limit)))
        offset = max(0, int(offset))
        statement = self._query(
            TestCase.id, TestCase.case_key, rev.id, rev.title, rev.module, rev.priority,
            rev.case_type, rev.tags,
            scope=scope, collection_id=collection_id,
        )
        if (query.strip() or keywords) and not terms:
            return {"cases": [], "has_more": False, "next_offset": None,
                    "search_mode": "no_searchable_terms"}
        if priorities:
            statement = statement.where(rev.priority.in_(priorities))
        if terms:
            weights = [
                case(
                    (rev.title.icontains(term, autoescape=True), 5),
                    (rev.management_search_text.icontains(term, autoescape=True), 3),
                    (rev.reuse_search_text.icontains(term, autoescape=True), 2),
                    (rev.description.icontains(term, autoescape=True), 1),
                    else_=0,
                )
                for term in terms
            ]
            score = sum(weights)
            statement = statement.where(score > 0).order_by(score.desc())
        rows = list(self.db.execute(
            statement.order_by(TestCase.id).offset(offset).limit(limit + 1),
        ))
        results = [
            {"ref": f"asset:{cid}", "case_key": case_key, "version": str(rid), "source_ref": {
                "kind": "asset", "case_id": str(cid), "revision_id": str(rid),
            }, "title": title, "module": module[:120], "priority": priority,
                "case_type": case_type, "tags": [str(tag)[:50] for tag in (tags or [])[:8]]}
            for cid, case_key, rid, title, module, priority, case_type, tags in rows[:limit]
        ]
        return {"cases": results, "has_more": len(rows) > limit,
                "next_offset": offset + limit if len(rows) > limit else None,
                "search_mode": "ranked_keyword" if terms else "catalog"}

    def matches_batch(self, scope, pairs):
        """Recheck membership and all revisions without fetching snapshots again."""
        statement = self._query(
            TestCase.id, TestCase.current_revision_id, scope=scope, collection_id=None,
        ).limit(len(pairs) + 1)
        current = {(f"asset:{cid}", str(version)) for cid, version in self.db.execute(statement)}
        return bool(pairs) and len(pairs) == len(current) and current == set(pairs)

    def detail(self, case_id, revision_id, *, scope="current_collection", collection_id=None):
        """Fetch the exact revision observed in search; do not silently substitute newer content."""
        statement = self._query(
            TestCase.case_key, TestCaseRevision, scope=scope, collection_id=collection_id,
        ).where(TestCase.id == UUID(str(case_id)), TestCaseRevision.id == UUID(str(revision_id)))
        row = self.db.execute(statement).one_or_none()
        if row is None:
            return {"case": None, "status": "not_available_or_revision_changed"}
        case_key, revision = row
        snapshot = {key: getattr(revision, key) for key in (
            "title", "description", "module", "priority", "case_type", "tags",
            "preconditions", "steps", "source_refs",
        )}
        item = {"ref": f"asset:{case_id}", "kind": "asset", "case_key": case_key,
                "version": str(revision.id),
                "source_ref": {"kind": "asset", "case_id": str(case_id),
                               "revision_id": str(revision.id)}, "snapshot": snapshot}
        bounded = bounded_rows([item], compact=True)
        return {"case": bounded["cases"][0],
                "status": "detail_truncated" if bounded["cases"][0].get("snapshot_truncated")
                else "available"}


def case_asset_tools(bridge):
    from casepilot_api.codex_workbench_runtime import CodexTool

    assets = CodexCaseAssets(bridge.db, bridge.account, bridge.conversation)
    scope = {"type": "string", "enum": ["current_collection", "selection"]}
    ids = {"type": "string", "format": "uuid"}

    def search(args):
        valid = {"query", "keywords", "scope", "limit", "offset"}
        query, terms = args.get("query", ""), args.get("keywords", [])
        limit, offset = args.get("limit", 10), args.get("offset", 0)
        if (set(args) - valid or not isinstance(query, str) or len(query) > 300
                or not isinstance(terms, list) or len(terms) > 8
                or any(not isinstance(term, str) or len(term) > 80 for term in terms)
                or type(limit) is not int or not 1 <= limit <= 15
                or type(offset) is not int or not 0 <= offset <= 1000
                or args.get("scope", "current_collection") not in scope["enum"]):
            return {"error_code": "invalid_tool_arguments"}
        return assets.search(**args)

    def detail(args):
        if (set(args) - {"case_id", "revision_id", "scope"}
                or args.get("scope", "current_collection") not in scope["enum"]):
            return {"error_code": "invalid_tool_arguments"}
        try:
            result = assets.detail(UUID(args["case_id"]), UUID(args["revision_id"]),
                                   scope=args.get("scope", "current_collection"))
        except (ValueError, KeyError, TypeError, AttributeError):
            return {"error_code": "invalid_tool_arguments"}
        if result["case"] is None:
            return {"error_code": "not_available_or_revision_changed"}
        return result

    return [
        CodexTool("search_case_assets",
                  "Search current official use cases. Map natural language to short concept "
                  "terms and synonyms in keywords; returns ranked summaries, never all steps. "
                  "Use selection scope when the user asks about only selected cases.",
                  {"type": "object", "properties": {
                      "query": {"type": "string", "maxLength": 300},
                      "keywords": {"type": "array", "maxItems": 8, "items":
                                   {"type": "string", "maxLength": 80}},
                      "scope": scope, "limit": {"type": "integer", "minimum": 1, "maximum": 15},
                      "offset": {"type": "integer", "minimum": 0, "maximum": 1000}},
                   "additionalProperties": False}, search),
        CodexTool("get_case_asset", "Read one case's full details by observed case/revision IDs "
                  "when the steps matter. Never substitute a newer revision.",
                  {"type": "object", "properties": {
                      "case_id": ids, "revision_id": ids, "scope": scope},
                   "required": ["case_id", "revision_id"], "additionalProperties": False}, detail),
    ]

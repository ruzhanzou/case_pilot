"""Exercise the scoped evidence reader and citation spans without a live model."""

from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from casepilot_api.codex_evidence import CodexEvidence, assert_codex_evidence_spans
from casepilot_api.codex_workbench_drafts import CodexCaseDrafts
from casepilot_api.collection_references import capture_reference_binding
from casepilot_api.database import get_session_factory
from casepilot_api.models import (
    Account,
    KnowledgeChunk,
    KnowledgeDocument,
    KnowledgeSource,
    Space,
    SpaceMembership,
)
from casepilot_api.schemas import ConversationMessageCreate


@pytest.fixture
def attachments():
    with get_session_factory()() as db:
        account = Account(
            email=f"{uuid4().hex}@casepilot.test", display_name="A", password_hash="-",
        )
        space = Space(name="Evidence")
        db.add_all([account, space])
        db.flush()
        db.add(SpaceMembership(space_id=space.id, account_id=account.id))
        source = KnowledgeSource(
            space_id=space.id, account_id=account.id, name="Rules", status="ready",
            persistence="space",
        )
        db.add(source)
        db.flush()
        conversation = SimpleNamespace(
            space_id=space.id, account_id=account.id, collection_id=None, context={},
        )

        def make(files, *, excel=False):
            ids = []
            base = uuid4().int & ~0xFFFF
            for i, (name, chunks) in enumerate(files.items(), 1):
                doc = KnowledgeDocument(
                    space_id=space.id, source_id=source.id, original_name=name,
                    mime_type="image/png" if name.endswith(".png") else "text/plain",
                    storage_key=uuid4().hex, size_bytes=1, checksum="a" * 64, status="ready",
                    id=UUID(int=base + i),
                )
                db.add(doc)
                db.flush()
                for ordinal, content in enumerate(chunks):
                    db.add(KnowledgeChunk(
                        space_id=space.id, document_id=doc.id, source_id=source.id,
                        chunk_type="parent", ordinal=ordinal, content=content, token_count=10,
                        contextual_content=content, search_text=content, locator=f"§{ordinal}",
                    ))
                if not name.startswith("private"):
                    ids.append(doc.id)
            db.flush()
            payload = ConversationMessageCreate(content="test").model_copy(update={
                "document_ids": ids, "workbench_action": "reference_excel" if excel else None,
            })
            return CodexEvidence(SimpleNamespace(
                db=db, account=account, conversation=conversation,
                conversation_document_ids=ids, current_payload=lambda: payload,
                reference_binding=capture_reference_binding(db, conversation, payload),
            ))

        yield make


def test_pages_include_long_parent_tails_and_each_authorized_document(attachments):
    text = "甲" * (480 * 7) + "最终例外"
    files = {"a": [text], **{str(i): [f"rule {i}"] for i in range(6)}}
    reader = attachments({**files, "private.txt": ["secret"], "picture.png": ["picture"]})
    first = reader.read({})
    assert len({row["document"] for row in first["excerpts"]}) == 6
    assert {d["document"] for d in first["documents"]} == files.keys()
    assert {d["status"] for d in first["documents"]} == {"complete", "partial", "unread"}
    assert first["incomplete"] and first["truncated"] and first["warnings"]
    assert first["remaining_excerpts"] == 10 and not first["budget_exhausted"]
    # Identical observations let the workbench's no-progress guard stop retry loops.
    assert reader.read({}) == first
    pages = [first]
    while pages[-1]["next_cursor"]:
        assert len(pages) <= 3
        pages.append(reader.read({"cursor": pages[-1]["next_cursor"]}))
    assert [len(page["excerpts"]) for page in pages] == [6, 6, 2]
    assert all(d["status"] == "complete" for d in pages[-1]["documents"])
    assert not pages[-1]["incomplete"] and not pages[-1]["truncated"]
    rows = [row for page in pages for row in page["excerpts"]]
    assert all(len(row["content"]) <= 480 for row in rows)
    assert "".join(row["content"] for row in rows if row["document"] == "a") == text
    assert len(reader.spans) == len(rows)
    tail = rows[-1]["evidence_id"]
    assert reader.refs[tail].excerpt == "最终例外"
    assert reader.spans[tail]["end"] == len(text)
    assert_codex_evidence_spans(reader.bridge.db, reader.bridge.conversation.space_id, reader.spans)


def test_document_literal_query_overlap_and_unavailable_text(attachments):
    text = "x" * 360 + "%_ABC" + "y" * 350 + "%_abc" + "!" * 50
    reader = attachments({
        "a": [text, "ABC"], "b": ["%_abc"], "no-text": [], "private": ["secret"],
    })
    docs = reader.read({"query": "not-present"})
    assert not docs["excerpts"] and docs["incomplete"] and docs["warnings"]
    assert not docs["truncated"]  # A missing hit is different from a clipped result.
    assert {d["document"]: d["status"] for d in docs["documents"]} == {
        "a": "unread", "b": "unread", "no-text": "unavailable",
    }
    doc_id = docs["documents"][0]["document_id"]
    args = {"document_id": doc_id, "query": "%_aBc"}
    matches = reader.read(args)
    assert len(matches["excerpts"]) == 1 and matches["excerpts"][0]["content"] == text[260:740]
    assert matches["incomplete"] and not matches["next_cursor"]
    assert reader.read(args)["remaining_excerpts"] == 15
    # Intersecting windows cannot count twice towards completion.
    overlap = reader.read({"document_id": doc_id, "query": "yy"})
    assert overlap["documents"][0]["status"] == "partial"
    sibling = reader.bridge.reference_binding["sources"][0]["documents"][-1]["id"]
    assert reader.read({"document_id": sibling})["error_code"]
    assert reader.read({"document_id": []})["error_code"]
    assert reader.read({"cursor": {}})["error_code"]
    assert reader.read({"query": "x" * 101})["error_code"] == "invalid_evidence_query"


def test_literal_miss_guides_one_short_search_without_consuming_evidence(attachments):
    reader = attachments({"a": ["冷链订单出库需要审批。"], "b": ["仓储信息"]})
    miss = reader.read({"query": "冷链 订单 出库 审批"})
    assert miss["excerpts"] == [] and not reader.refs
    assert any("shorter" in warning and "all" in warning for warning in miss["warnings"])
    invalid = reader.read({"document_id": miss["documents"][0]["document_id"], "start": 0})
    assert invalid["error_code"] == "invalid_evidence_query"
    assert "resume_positions" in invalid["hint"]
    hit = reader.read({"query": "冷链订单"})
    assert [row["document"] for row in hit["excerpts"]] == ["a"]
    assert hit["remaining_excerpts"] == miss["remaining_excerpts"] - 1
    assert not any("shorter" in warning for warning in hit["warnings"])


def test_excel_pages_scope_and_per_turn_budget(attachments):
    files = {"rules": ["spec"], "book.xlsx": [f"{i}: rule" for i in range(20)]}
    reader = attachments(files, excel=True)
    tool = CodexCaseDrafts.evidence_tool(SimpleNamespace(
        evidence=reader, voice_guidance_sent=True, action="reference_excel",
    ))
    assert {"document_id", "cursor", "query"} <= tool.input_schema["properties"].keys()
    first = tool.handler({})
    assert [row["document"] for row in first["excerpts"][:2]] == ["book.xlsx", "rules"]
    requested = tool.handler({"document_id": first["documents"][0]["document_id"]})
    assert requested["excerpts"] == [first["excerpts"][1]]
    cursor = first["next_cursor"]
    assert CodexEvidence(reader.bridge).read({"cursor": cursor})["error_code"]
    assert reader.read({"cursor": cursor, "query": "new"})["error_code"]
    second = tool.handler({"cursor": cursor})
    third = tool.handler({"cursor": second["next_cursor"]})
    assert len(third["excerpts"]) == 4 and len(reader.refs) == 16
    assert third["budget_exhausted"] and third["remaining_excerpts"] == 0
    assert third["truncated"] and third["incomplete"] and not third["next_cursor"]
    assert "budget" in " ".join(third["warnings"]).lower()
    assert "conflict" in third["precedence"]
    position, = third["resume_positions"]
    assert position["parent_offset"] == 15 and position["start"] == 0
    remaining = CodexEvidence(reader.bridge).read(position)
    assert [e["content"] for e in remaining["excerpts"]] == [f"{i}: rule" for i in range(15, 20)]
    assert not tool.handler({"query": "19:"})["excerpts"]


def test_continuation_rechecks_live_binding(attachments):
    reader = attachments({"rules": ["x" * 4000]})
    cursor = reader.read({})["next_cursor"]
    bridge = reader.bridge
    bridge.db.get(KnowledgeDocument, bridge.conversation_document_ids[0]).version += 1
    bridge.db.flush()
    with pytest.raises(HTTPException) as raised:
        reader.read({"cursor": cursor})
    assert raised.value.status_code == 409 and raised.value.detail == "reference_context_changed"


def test_inventory_continues_without_spending_the_excerpt_budget(attachments):
    reader = attachments({f"doc-{i}": [f"rule {i}"] for i in range(30)})
    page = reader.read({})
    docs = list(page["documents"])
    assert 0 < len(docs) < 30
    while page["next_documents_cursor"]:
        page = reader.read({"cursor": page["next_documents_cursor"]})
        assert not page["excerpts"] and page["remaining_excerpts"] == 10
        docs.extend(page["documents"])
        assert len(docs) <= 30
    assert len({d["document_id"] for d in docs}) == 30
    last = reader.read({"document_id": docs[-1]["document_id"]})
    assert last["excerpts"][0]["content"] == "rule 29"


def test_query_hits_spanning_window_boundaries_and_stale_tail(attachments):
    text = "abc" + "x" * 476 + "aBc" + "x" * 3000
    reader = attachments({"rules": [text]})
    hits = reader.read({"query": "abc"})
    assert len(hits["excerpts"]) == 2 and hits["truncated"]
    assert "aBc" in hits["excerpts"][1]["content"]
    cursor = reader.read({})["next_cursor"]
    span = reader.spans[hits["excerpts"][0]["evidence_id"]]
    chunk = reader.bridge.db.get(KnowledgeChunk, UUID(span["chunk_id"]))
    chunk.content = "y" + text[1:]
    reader.bridge.db.flush()
    with pytest.raises(HTTPException) as raised:
        reader.read({"cursor": cursor})
    assert raised.value.status_code == 409 and raised.value.detail == "reference_context_changed"


def test_long_parent_can_resume_across_turns_without_cursors_or_prior_evidence(attachments):
    text = "甲" * (480 * 34) + "最后一条例外"
    reader = attachments({"rules": ["first", text]})
    bridge = reader.bridge
    document_id = str(bridge.conversation_document_ids[0])
    tool = CodexCaseDrafts.evidence_tool(SimpleNamespace(
        evidence=reader, voice_guidance_sent=True, action=None,
    ))
    args = {"document_id": document_id}
    seen = []
    for spans in (15, 31):
        result = reader.read(args)
        while True:
            seen.extend(item["content"] for item in result["excerpts"])
            if not result["next_cursor"]:
                break
            result = reader.read({"cursor": result["next_cursor"]})
        assert result["budget_exhausted"] and result["incomplete"]
        args, = result["resume_positions"]
        assert args == {
            "document_id": document_id, "version": 1, "parent_offset": 1, "start": 480 * spans,
        }
        assert args.keys() <= tool.input_schema["properties"].keys()
        reader = CodexEvidence(bridge)
        assert not reader.refs and not reader.spans
    tail = reader.read(args)
    seen.extend(item["content"] for item in tail["excerpts"])
    assert "".join(seen) == "first" + text
    assert not tail["next_cursor"] and not tail["resume_positions"]
    assert tail["incomplete"]  # Reading the tail does not prove full coverage this turn.
    assert_codex_evidence_spans(bridge.db, bridge.conversation.space_id, reader.spans)


def test_resume_position_revalidates_version_and_scope(attachments):
    reader = attachments({"rules": ["x" * 8500]})
    bridge = reader.bridge
    result = reader.read({})
    while result["next_cursor"]:
        result = reader.read({"cursor": result["next_cursor"]})
    args, = result["resume_positions"]
    for update in (
        {"version": True}, {"start": -1}, {"parent_offset": -1}, {"query": "x"},
        {"start": 9000}, {"parent_offset": 1},
    ):
        assert CodexEvidence(bridge).read({**args, **update})["error_code"]
    doc = bridge.db.get(KnowledgeDocument, UUID(args["document_id"]))
    doc.version += 1
    bridge.db.flush()
    bridge.reference_binding = capture_reference_binding(
        bridge.db, bridge.conversation, bridge.current_payload(),
    )
    newer = CodexEvidence(bridge)
    assert newer.read(args)["error_code"] and not newer.refs
    bridge.current_payload().document_ids = []
    removed = CodexEvidence(bridge)
    assert removed.read({**args, "version": doc.version})["error_code"] and not removed.refs


def test_literal_search_does_not_advance_or_reorder_resume_position(attachments):
    reader = attachments({"rules": ["short", "literal" + "x" * 8500]})
    result = reader.read({})
    assert reader.read({"query": "literal"})["remaining_excerpts"] == 10
    while result["next_cursor"]:
        result = reader.read({"cursor": result["next_cursor"]})
    position, = result["resume_positions"]
    assert position["parent_offset"] == 1 and position["start"] == 15 * 480

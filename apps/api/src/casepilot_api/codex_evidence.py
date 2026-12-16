"""Turn-local, bounded evidence for Codex drafting; references are server-issued."""

from __future__ import annotations

import json
import re
from hashlib import sha256
from uuid import UUID

from casepilot_agent.contracts import SourceRef
from fastapi import HTTPException
from sqlalchemy import func, select

from casepilot_api.collection_references import assert_reference_binding
from casepilot_api.models import KnowledgeChunk

_MAX_SPAN = 480
_MAX_PER_READ = 6
_MAX_PER_TURN = 16


def _digest(text):
    return sha256(text.encode("utf-8")).hexdigest()


class CodexEvidence:
    def __init__(self, bridge):
        self.bridge = bridge
        self.refs = {}
        self.spans = {}

    def read(self, args):
        bridge = self.bridge
        payload = bridge.current_payload()
        binding = bridge.reference_binding
        exact_uploads = set(bridge.conversation_document_ids)
        bound = set(binding["bound_source_ids"])
        allowed = set(payload.document_ids)
        metadata = {
            UUID(doc["id"]): (source, doc)
            for source in binding["sources"] if source["available"]
            for doc in source["documents"]
            if UUID(doc["id"]) in allowed and not doc["mime_type"].startswith(("image/", "video/"))
        }
        action = getattr(payload, "workbench_action", None)
        excel_mode = action == "reference_excel" or (
            action == "build_context" and payload.context_mode == "excel"
        )
        query = args.get("query", "")
        if (set(args) - {"query"} or not isinstance(query, str) or len(query) > 100):
            return {"error_code": "invalid_evidence_query"}
        query = query.strip()
        stmt = select(KnowledgeChunk).where(
            KnowledgeChunk.space_id == bridge.conversation.space_id,
            KnowledgeChunk.document_id.in_(metadata),
            KnowledgeChunk.chunk_type == "parent",
        )
        if query:
            stmt = stmt.where(KnowledgeChunk.content.icontains(query, autoescape=True))
        if excel_mode:
            sheets = [key for key, (_, doc) in metadata.items()
                      if doc["name"].lower().endswith((".xls", ".xlsx"))]
            if not sheets:
                stmt = stmt.where(False)
            elif len(sheets) < len(metadata):
                # Interleave examples and specifications under the same read budget.
                # A long workbook must not hide the updated rules (or vice versa).
                is_sheet = KnowledgeChunk.document_id.in_(sheets)
                rank = func.row_number().over(
                    partition_by=is_sheet,
                    order_by=(
                        KnowledgeChunk.ordinal, KnowledgeChunk.document_id, KnowledgeChunk.id,
                    ),
                )
                stmt = stmt.order_by(rank, is_sheet.desc())
        chunks = list(bridge.db.scalars(stmt.order_by(
            KnowledgeChunk.document_id, KnowledgeChunk.ordinal, KnowledgeChunk.id,
        ).limit(_MAX_PER_READ + 1).execution_options(populate_existing=True)))
        excerpts, limited = [], len(chunks) > _MAX_PER_READ
        for chunk in chunks[:_MAX_PER_READ]:
            source, doc = metadata[chunk.document_id]
            if str(chunk.source_id) != source["source_id"]:
                raise HTTPException(409, "reference_context_changed")
            match = re.search(re.escape(query), chunk.content, re.IGNORECASE) if query else None
            start = max(0, match.start() - 100) if match else 0
            excerpt = chunk.content[start:start + _MAX_SPAN]
            if not excerpt.strip():
                continue
            end = start + len(excerpt)
            origins = (
                (["collection"] if source["source_id"] in bound else [])
                + (["conversation"] if chunk.document_id in exact_uploads else [])
            )
            manifest = {
                "chunk_id": str(chunk.id), "document_id": doc["id"],
                "document_version": doc["version"], "source_id": source["source_id"],
                "source_revision": source["source_revision"],
                "collection_reference_version": binding["collection_version"],
                "text_digest": _digest(chunk.content), "start": start, "end": end,
                "locator": chunk.locator,
            }
            key = "E-" + _digest(json.dumps(manifest, sort_keys=True))[:32]
            if key not in self.refs and len(self.refs) >= _MAX_PER_TURN:
                limited = True
                continue
            self.spans[key] = manifest
            self.refs[key] = SourceRef(
                source_id=source["source_id"], document_id=doc["id"], chunk_id=str(chunk.id),
                label=doc["name"][:300], locator=chunk.locator, excerpt=excerpt,
            )
            excerpts.append({
                "evidence_id": key, "document": doc["name"], "version": doc["version"],
                "locator": chunk.locator, "origins": origins, "content": excerpt,
            })
            limited |= start > 0 or end < len(chunk.content)
        assert_reference_binding(
            bridge.db, bridge.account, bridge.conversation, binding, lock=False,
        )
        return {"excerpts": excerpts, "truncated": limited,
                "precedence": "none; report conflicting or missing evidence"}

    def cited_spans(self, result):
        cited = {key for case in result.step_evidence_ids for step in case for key in step}
        return {key: self.spans[key] for key in sorted(cited) if key in self.spans}


def assert_codex_evidence_spans(db, space_id, spans, *, lock=False):
    """Binding ACL/version checks occur separately, before checking extracted text."""
    for span in sorted(spans.values(), key=lambda item: item["chunk_id"]):
        stmt = select(KnowledgeChunk).where(
            KnowledgeChunk.id == UUID(span["chunk_id"]),
            KnowledgeChunk.space_id == space_id,
        ).execution_options(populate_existing=True)
        if lock:
            stmt = stmt.with_for_update()
        chunk = db.scalar(stmt)
        if (chunk is None or str(chunk.document_id) != span["document_id"]
                or str(chunk.source_id) != span["source_id"] or chunk.locator != span["locator"]
                or _digest(chunk.content) != span["text_digest"]
                or not 0 <= span["start"] < span["end"] <= len(chunk.content)):
            raise HTTPException(409, "reference_context_changed")

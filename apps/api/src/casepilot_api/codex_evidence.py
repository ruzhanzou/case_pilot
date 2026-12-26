"""Turn-local, bounded evidence for Codex drafting; references are server-issued."""

from __future__ import annotations

import json
import re
from collections import defaultdict, deque
from dataclasses import dataclass
from hashlib import sha256
from uuid import UUID, uuid4

from casepilot_agent.contracts import SourceRef
from casepilot_agent.reuse import numbered_excel_steps
from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.orm import load_only

from casepilot_api.collection_references import assert_reference_binding
from casepilot_api.models import KnowledgeChunk

_MAX_SPAN = 480
_MAX_PER_READ = 6
_MAX_PER_TURN = 16
_MAX_DOCUMENTS = 24


@dataclass(frozen=True)
class _Page:
    query: str = ""
    document_id: UUID | None = None
    offset: int = 0
    # Each pending window is (parent ID, next start, digest), never cached text.
    tails: tuple[tuple[UUID, int, str], ...] = ()
    documents_offset: int | None = None
    start: int | None = None


def _digest(text):
    return sha256(text.encode("utf-8")).hexdigest()


def _excel_case(row):
    """Use the same list-marker semantics as the Excel import preview."""
    def clean(value):
        return re.sub(r"^(?:\d+[.)、]|[-*•])\s*", "", value.strip()).strip()

    # Older spreadsheet indexes grouped the entire procedure in one pair.
    steps = row["steps"]
    if len(steps) == 1:
        steps = numbered_excel_steps(steps[0]["action"], steps[0]["expected"])
    return {
        "title": row["title"], "module": row.get("module") or "未分类",
        "priority": row["priority"], "case_type": row["case_type"], "tags": [],
        "preconditions": [clean(text) for text in row["preconditions"]],
        "steps": [{k: clean(step[k]) for k in ("action", "expected")} for step in steps],
    }


class CodexEvidence:
    def __init__(self, bridge):
        self.bridge = bridge
        self.refs = {}
        self.spans = {}
        self.excel_cases = {}
        self._pages = {}
        self._parent_offsets = {}
        self._advances = defaultdict(dict)

    def _cursor(self, metadata, page):
        state = (frozenset(metadata), page)
        for token, existing in self._pages.items():
            if existing == state:
                return token
        token = uuid4().hex
        self._pages[token] = state
        return token

    def _page(self, args, metadata):
        if "cursor" in args:
            token = args["cursor"]
            if set(args) == {"cursor"} and isinstance(token, str) and token in self._pages:
                scope, page = self._pages[token]
                if scope == metadata.keys():
                    return page
            return None
        doc_id = None
        if "document_id" in args:
            doc_id = next((key for key in metadata if str(key) == args["document_id"]), None)
            if doc_id is None:
                return None
        if set(args) == {"document_id", "version", "parent_offset", "start"}:
            if any(type(n) is not int or not 0 <= n < 2**31 for n in (
                args["version"], args["parent_offset"], args["start"],
            )) or args["version"] != metadata[doc_id][1]["version"]:
                return None
            return _Page(document_id=doc_id, offset=args["parent_offset"], start=args["start"])
        query = args.get("query", "")
        if set(args) - {"query", "document_id"} or not isinstance(query, str) or len(query) > 100:
            return None
        return _Page(query.strip(), doc_id)

    def _documents(self, metadata, parents):
        # A search hit can overlap a previous read. Count only distinct characters
        # delivered in this turn, against all indexed parent text, before query filters.
        totals = {key: (length, count) for key, length, count in self.bridge.db.execute(
            select(KnowledgeChunk.document_id, func.sum(func.length(KnowledgeChunk.content)),
                   func.count())
            .where(*parents).group_by(KnowledgeChunk.document_id)
        )}
        seen = defaultdict(int)
        ends = defaultdict(int)
        for span in sorted(self.spans.values(), key=lambda s: s["start"]):
            chunk_id = span["chunk_id"]
            start = max(span["start"], ends[chunk_id])
            seen[span["document_id"]] += max(0, span["end"] - start)
            ends[chunk_id] = max(ends[chunk_id], span["end"])
        documents, positions = [], []
        for key, (_, doc) in metadata.items():
            length, count = totals.get(key, (0, 0))
            read = seen[doc["id"]]
            if not length:
                status = "unavailable"
            elif not read:
                status = "unread"
            else:
                status = "complete" if read == length else "partial"
            # Mixed files and long parents are interleaved. Resume at the first
            # gap in the sequential read, never past a skipped tail or query hit.
            advances = self._advances.get(key)
            if status == "partial" and advances and len(self.refs) >= _MAX_PER_TURN:
                pos = min(advances)
                while pos in advances:
                    pos = advances[pos]
                if pos[0] < count:
                    positions.append({
                        "document_id": doc["id"], "version": doc["version"],
                        "parent_offset": pos[0], "start": pos[1],
                    })
            documents.append({
                "document_id": doc["id"], "document": doc["name"][:110],
                "version": doc["version"], "status": status,
            })
        return documents, positions

    def read(self, args):
        bridge = self.bridge
        payload = bridge.current_payload()
        binding = bridge.reference_binding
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
        if action == "reference_excel" and "excel_case_ids" in args:
            return self._read_cases(args, metadata)
        page = self._page(args, metadata)
        if page is None:
            return {
                "error_code": "invalid_evidence_query",
                "hint": "Use query alone for one short literal, document_id alone to start a "
                        "file, or cursor alone to continue. Only pass version, parent_offset "
                        "and start together in an unchanged resume_positions entry.",
            }
        parents = (
            KnowledgeChunk.space_id == bridge.conversation.space_id,
            KnowledgeChunk.document_id.in_(metadata),
            KnowledgeChunk.chunk_type == "parent",
        )
        excerpts, more, clipped = [], None, False
        if page.documents_offset is None:
            result = self._read_page(page, metadata, parents, excel_mode)
            if result is None:
                return {"error_code": "invalid_evidence_query"}
            excerpts, more, clipped = result

        documents, positions = self._documents(metadata, parents)
        incomplete = not documents or any(doc["status"] != "complete" for doc in documents)
        offset = page.documents_offset or 0
        end = offset + _MAX_DOCUMENTS
        remaining = max(0, _MAX_PER_TURN - len(self.refs))
        warnings = ["Report conflicting rules and ask which applies. No file has precedence."]
        if page.query and documents and not excerpts and not more and remaining:
            warnings.append(
                "No literal match in the searched text. Try one shorter distinctive substring "
                "with query alone across all files. Spaces are literal. Do not retry the same "
                "search separately for every file."
            )
        if not documents:
            warnings.append("No authorized text attachments. Ask for the missing source.")
        elif incomplete:
            if not remaining:
                warnings.append("Excerpt budget exhausted. Disclose unread material and ask "
                                "for a narrower follow-up before claiming coverage.")
                if positions:
                    warnings.append("Next turn, pass one resume_positions entry unchanged. "
                                    "Read again for current citations.")
            else:
                warnings.append("Only part of the indexed text is available or reviewed. "
                                "Follow next_cursor or use document_id/query for missing rules. "
                                "Flag any gaps and ask about unavailable text.")
        assert_reference_binding(
            bridge.db, bridge.account, bridge.conversation, binding, lock=False,
        )
        return {
            "excerpts": excerpts, "truncated": bool(more) or clipped,
            "documents": documents[offset:end], "incomplete": incomplete,
            "next_documents_cursor": self._cursor(metadata, _Page(documents_offset=end))
            if end < len(documents) else None,
            "next_cursor": self._cursor(metadata, more) if more and remaining else None,
            "remaining_excerpts": remaining, "budget_exhausted": not remaining,
            "resume_positions": positions,
            "warnings": warnings, "precedence": "none; report conflicting or missing evidence",
        }

    def _read_cases(self, args, metadata):
        """Resolve exact workbook IDs in one bounded query, never by title similarity."""
        keys = args["excel_case_ids"]
        if (set(args) != {"excel_case_ids"} or not isinstance(keys, list)
                or not 1 <= len(keys) <= _MAX_PER_READ
                or not all(isinstance(k, str) and 0 < len(k.strip()) <= 100 for k in keys)):
            return {"error_code": "invalid_evidence_query"}
        bridge = self.bridge
        sheets = [key for key, (_, doc) in metadata.items()
                  if doc["name"].lower().endswith((".xls", ".xlsx"))]
        rows = KnowledgeChunk.chunk_metadata["reference_cases"]
        limit = 48
        chunks = bridge.db.execute(select(
            KnowledgeChunk.id, KnowledgeChunk.document_id, KnowledgeChunk.source_id,
            KnowledgeChunk.content, KnowledgeChunk.locator, rows.label("cases"),
            KnowledgeChunk.chunk_metadata["sheet"].astext.label("sheet"),
        ).where(
            KnowledgeChunk.space_id == bridge.conversation.space_id,
            KnowledgeChunk.document_id.in_(sheets), KnowledgeChunk.chunk_type == "parent",
            or_(*(rows.contains([{"original_id": k}]) for k in set(keys))),
        ).limit(limit + 1)).all()
        if len(chunks) > limit:
            return {"error_code": "excel_scope_too_large"}
        matches = defaultdict(dict)
        for chunk in chunks:
            for row in chunk.cases:
                code = row.get("original_id")
                if code in keys:
                    # Adjacent parent chunks share metadata for a whole block.
                    matches[code].setdefault((chunk.document_id, chunk.sheet, row["row"]),
                                             (row, []))[1].append(chunk)
        result = {}
        for code in dict.fromkeys(keys):
            if len(matches[code]) != 1:
                continue
            row, parents = next(iter(matches[code].values()))
            for chunk in parents:
                line = re.search(rf"^\| {row['row']} \| .+$", chunk.content, re.MULTILINE)
                if line and code in line.group():
                    break
            else:
                continue
            if len(line.group()) > _MAX_SPAN:
                continue
            source, doc = metadata[chunk.document_id]
            if str(chunk.source_id) != source["source_id"]:
                raise HTTPException(409, "reference_context_changed")
            manifest = {
                "chunk_id": str(chunk.id), "document_id": doc["id"],
                "document_version": doc["version"], "source_id": source["source_id"],
                "source_revision": source["source_revision"],
                "collection_reference_version": bridge.reference_binding["collection_version"],
                "text_digest": _digest(chunk.content), "start": line.start(), "end": line.end(),
                "locator": chunk.locator, "excel_row": row["row"],
                "excel_digest": _digest(json.dumps(row, sort_keys=True)),
            }
            key = "E-" + _digest(json.dumps(manifest, sort_keys=True))[:32]
            if key not in self.refs and len(self.refs) >= _MAX_PER_TURN:
                break
            locator = f"Sheet {chunk.sheet}，行 {row['row']} / {code}"
            self.spans[key] = manifest
            self.refs[key] = SourceRef(
                source_id=source["source_id"], document_id=doc["id"], chunk_id=str(chunk.id),
                label=doc["name"][:300], locator=locator, excerpt=line.group(),
            )
            case = _excel_case(row)
            self.excel_cases[code] = (key, case)
            result[code] = {**case, "evidence_id": key, "locator": locator}
        assert_reference_binding(bridge.db, bridge.account, bridge.conversation,
                                 bridge.reference_binding, lock=False)
        return {"excel_cases": result, "unresolved": [k for k in keys if k not in result],
                "remaining_excerpts": _MAX_PER_TURN - len(self.refs), "incomplete": True}

    def _read_page(self, page, metadata, parents, excel_mode):
        bridge = self.bridge
        binding = bridge.reference_binding
        exact_uploads = set(bridge.conversation_document_ids)
        bound = set(binding["bound_source_ids"])
        stmt = select(KnowledgeChunk).options(load_only(
            KnowledgeChunk.id, KnowledgeChunk.document_id, KnowledgeChunk.source_id,
            KnowledgeChunk.locator, KnowledgeChunk.content,
        )).where(*parents).execution_options(populate_existing=True)
        query = page.query
        pattern = re.compile(re.escape(query), re.IGNORECASE) if query else None
        if query:
            stmt = stmt.where(KnowledgeChunk.content.icontains(query, autoescape=True))
        if page.document_id:
            stmt = stmt.where(KnowledgeChunk.document_id == page.document_id)
        # Give each document's first parent a chance before a second parent.
        rank = func.row_number().over(
            partition_by=KnowledgeChunk.document_id,
            order_by=(KnowledgeChunk.ordinal, KnowledgeChunk.id),
        )
        ordering = (rank, KnowledgeChunk.document_id)
        stmt = stmt.add_columns(rank)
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
                ordering = (rank, is_sheet.desc())
        chunks = list(bridge.db.execute(
            stmt.order_by(*ordering).offset(page.offset).limit(_MAX_PER_READ + 1)
        ))
        if page.start is not None and (not chunks or page.start >= len(chunks[0][0].content)):
            return None
        queue = deque()
        for chunk, row in chunks[:_MAX_PER_READ]:
            if not query:
                self._parent_offsets[chunk.id] = row - 1
            match = pattern.search(chunk.content) if pattern else None
            start = max(0, match.start() - 100) if match else 0
            if page.start is not None and not queue:
                start = page.start
            queue.append((chunk, start, _digest(chunk.content)))
        sequential = page.document_id is not None and not query
        if page.tails:
            pending = {chunk.id: chunk for chunk in bridge.db.scalars(
                stmt.where(KnowledgeChunk.id.in_([key for key, _, _ in page.tails]))
            )}
            for key, start, digest in page.tails:
                chunk = pending.get(key)
                if chunk is None or _digest(chunk.content) != digest:
                    raise HTTPException(409, "reference_context_changed")
                queue.append((chunk, start, digest))
            if sequential:
                queue.rotate(len(page.tails))

        excerpts, clipped = [], False
        while queue and len(excerpts) < _MAX_PER_READ:
            chunk, start, digest = queue.popleft()
            source, doc = metadata[chunk.document_id]
            if str(chunk.source_id) != source["source_id"]:
                raise HTTPException(409, "reference_context_changed")
            excerpt = chunk.content[start:start + _MAX_SPAN]
            end = start + len(excerpt)
            if end < len(chunk.content):
                if not pattern:
                    (queue.appendleft if sequential else queue.append)((chunk, end, digest))
                elif match := pattern.search(chunk.content, end - len(query) + 1):
                    # Include literal hits that straddle the previous window boundary.
                    queue.append((chunk, max(0, match.start() - 100), digest))
            if not excerpt.strip():
                continue
            if query and (start > 0 or end < len(chunk.content)):
                clipped = True
            origins = (
                (["collection"] if source["source_id"] in bound else [])
                + (["conversation"] if chunk.document_id in exact_uploads else [])
            )
            manifest = {
                "chunk_id": str(chunk.id), "document_id": doc["id"],
                "document_version": doc["version"], "source_id": source["source_id"],
                "source_revision": source["source_revision"],
                "collection_reference_version": binding["collection_version"],
                "text_digest": digest, "start": start, "end": end,
                "locator": chunk.locator,
            }
            key = "E-" + _digest(json.dumps(manifest, sort_keys=True))[:32]
            if key not in self.refs and len(self.refs) >= _MAX_PER_TURN:
                queue.appendleft((chunk, start, digest))
                break
            if not query:
                parent = self._parent_offsets[chunk.id]
                self._advances[chunk.document_id][parent, start] = (
                    (parent, end) if end < len(chunk.content) else (parent + 1, 0)
                )
            self.spans[key] = manifest
            self.refs[key] = SourceRef(
                source_id=source["source_id"], document_id=doc["id"], chunk_id=str(chunk.id),
                label=doc["name"][:300], locator=chunk.locator, excerpt=excerpt,
            )
            excerpts.append({
                "evidence_id": key, "document_id": doc["id"],
                "document": doc["name"], "version": doc["version"],
                "locator": chunk.locator, "origins": origins, "content": excerpt,
            })
        more = None
        if queue or len(chunks) > _MAX_PER_READ:
            tails = tuple((chunk.id, start, digest) for chunk, start, digest in queue)
            more = _Page(query, page.document_id, page.offset + _MAX_PER_READ, tails)
        return excerpts, more, clipped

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
        if "excel_digest" in span and not any(
            row["row"] == span["excel_row"]
            and _digest(json.dumps(row, sort_keys=True)) == span["excel_digest"]
            for row in chunk.chunk_metadata.get("reference_cases", [])
        ):
            raise HTTPException(409, "reference_context_changed")

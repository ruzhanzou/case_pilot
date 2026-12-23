"""Validate only provable citations for frozen candidate operations."""

from fastapi import HTTPException

from casepilot_api.codex_evidence import assert_codex_evidence_spans
from casepilot_api.codex_image_evidence import assert_image_evidence
from casepilot_api.collection_references import assert_reference_binding
from casepilot_api.config import get_settings


def validate_job(db, account, conv, data, snapshots=None):
    from casepilot_api.workbench_scope import project_binding

    if "design_project" in data and data["design_project"] != project_binding(conv).get("id"):
        raise HTTPException(409, "candidate_source_job_changed")
    binding = data.get("reference_binding")
    spans = data.get("codex_evidence_spans", {})
    images = data.get("codex_image_evidence", {})
    sources = documents = None
    if (
        snapshots
        and binding
        and data.get("runtime") == "codex_app_server"
        and "codex_evidence_spans" in data
        and not data.get("context_pack")
        and not data.get("conversation_operation_id")
    ):
        refs = [ref for s in snapshots for ref in s.get("source_refs", [])]
        keys = {k for s in snapshots for step in s.get("step_evidence_ids", []) for k in step}
        keys.update(s["excel_reference_id"] for s in snapshots if s.get("excel_reference_id"))
        known = {"REQ-1", *spans, *images}
        known.update(
            "message:" + ref["locator"].split(":", 1)[1]
            for ref in refs
            if (ref.get("locator") or "").startswith("conversation_message:")
        )
        if (
            not binding.get("sources")
            and not spans
            and not images
            and all(k.startswith("PREVIEW-") or k in known for k in keys)
        ):
            known.update(keys)
        if (
            all(s.get("source_refs") for s in snapshots)
            and refs
            and (keys or (not binding.get("sources") and not spans and not images))
            and keys <= known
            and all(
                ref.get("source_id")
                or (ref.get("locator") or "").startswith(("conversation_message:", "design:"))
                for ref in refs
            )
        ):
            spans = {k: s for k, s in spans.items() if k in keys}
            images = {k: s for k, s in images.items() if k in keys}
            sources = {ref["source_id"] for ref in refs if ref.get("source_id")}
            evidence = [*refs, *spans.values(), *images.values()]
            sources.update(s["source_id"] for s in evidence if s.get("source_id"))
            if all(s.get("document_id") for s in evidence if s.get("source_id")):
                documents = {s["document_id"] for s in evidence if s.get("document_id")}
    if data.get("context_pack_version"):
        from casepilot_api.codex_context_build import _editions, _validate
        from casepilot_api.models import ContextEdition

        row = db.scalar(
            _editions(conv).where(
                ContextEdition.version == data["context_pack_version"],
                ContextEdition.published_at.is_not(None),
            )
        )
        if row is None and data.get("confirmed_test_brief_version"):
            raise HTTPException(409, "context_pack_changed")
        if row:
            _validate(db, conv, account, row, lock=True)
        if binding:
            sources = {s["source_id"] for s in binding["sources"]}
    assert_reference_binding(db, account, conv, binding, dependencies=sources, documents=documents)
    assert_codex_evidence_spans(db, conv.space_id, spans, lock=True)
    if images:
        assert_image_evidence(db, conv.space_id, get_settings(), images)


def validate_adoption(db, account, conv, data, batch, scoped):
    """Diagnose a rejected batch without retrying any write or revealing document data."""
    try:
        validate_job(db, account, conv, data, [row.snapshot for row in batch])
    except HTTPException as failure:
        if not scoped or failure.status_code not in (403, 404, 409, 410):
            raise
        # Recheck small subsets only on error. Cap work for large imports and report
        # the remaining range conservatively if its members could not be isolated.
        affected = []
        if 1 < len(batch) <= 20 and not data.get("context_pack_version"):
            for row in batch:
                try:
                    validate_job(db, account, conv, data, [row.snapshot])
                except HTTPException:
                    affected.append(row)
        raise HTTPException(failure.status_code, {
            "code": "candidate_evidence_conflict",
            "candidate_ids": [str(row.id) for row in affected or batch],
        }) from None

"""Rewrite review keeps scoped evidence, never accepts an unreviewed patch."""

import json
from copy import deepcopy
from threading import Barrier, current_thread
from unittest.mock import Mock

import pytest
from agents.exceptions import ModelBehaviorError
from test_rewrite_preservation import original

from casepilot_agent.contracts import (
    QualityReport,
    RewriteCandidate,
    RewriteRequest,
    SourceRef,
    UsageMetadata,
)
from casepilot_agent.pipeline import GenerationPipeline
from casepilot_agent.rewrite_review import (
    REVIEW_STAGE,
    is_regeneration,
    review_group,
    review_groups,
    review_payload,
    rewrite_memory,
)


def entry(ref="case", instruction="重新生成所有用例"):
    base = original()
    proposed = base.model_copy(deep=True)
    proposed.steps[1].action = "点击提交"
    return (
        ref,
        RewriteRequest(test_case=base, instruction=instruction),
        RewriteCandidate(
            proposed=proposed,
            diff=[],
            quality=QualityReport(passed=True, score=100),
            reason="模型自评无需复核",
        ),
    )


def test_only_evidence_and_actual_deltas_reach_review():
    ref, req, candidate = entry()
    req.conversation_memory = [
        {"role": "user", "content": "你好"},
        {"role": "assistant", "content": "过期建议" * 500},
        {"role": "user", "content": "有效期5分钟"},
        {"role": "user", "content": "改为3分钟"},
        {"role": "user", "content": "有效期5分钟"},
        {"role": "user", "content": req.instruction},
        {"role": "user", "content": req.instruction},
    ]
    citation = SourceRef(label="原始要求", excerpt="点击提交时校验", document_id="hidden-id")
    req.test_case.source_refs = [citation]
    candidate.proposed.source_refs = [citation]
    metadata = {"rank": 1, "scores": {"embedding": 0.5}, "document_id": "hidden-id"}
    req.context = {
        "evidence": [{**citation.model_dump(), **metadata}],
        "sources": [metadata],
        "business_rules": ["点击提交时校验", "另一条明确规则"],
        "warnings": [{"diagnostic": "hidden"}],
        "processed_batches": 12,
        "confirmed_reference_refs": [{"label": "hidden"}],
    }
    before = deepcopy(req)
    payload = review_payload([(ref, req, candidate)] * 5)
    assert req == before
    assert payload["conversation_memory"] == req.conversation_memory[3:5]
    assert payload["context"] == {"business_rules": ["另一条明确规则"], "evidence_ref_indexes": [0]}
    assert payload["sources"] == [{"label": "原始要求", "excerpt": "点击提交时校验"}]
    raw = json.dumps(payload, ensure_ascii=False)
    for text in ("过期建议", "hidden", candidate.reason, "test_point_ids", "automated", "status"):
        assert text not in raw
    assert raw.count(req.instruction) == raw.count(citation.excerpt) == 1
    for i, item in enumerate(payload["items"], 1):
        assert item["slot"] == i
        assert item["original"]["source_ref_indexes"] == [0]
        assert item["changes"] == {"step_updates": [{"step_index": 1, "action": "点击提交"}]}


@pytest.mark.parametrize("instruction", ["按上面的第二个方案", "采用第二个"])
def test_relative_followup_keeps_referenced_answer_and_explicit_clears(instruction):
    _, req, candidate = entry(instruction=instruction)
    req.conversation_memory = [
        {"role": "assistant", "content": "旧消息"},
        {"role": "assistant", "content": "方案一保留，方案二清空标签"},
        {"role": "user", "content": req.instruction},
    ]
    candidate.proposed.tags = []
    assert rewrite_memory(req) == req.conversation_memory[1:2]
    item = review_payload([("one", req, candidate)])["items"][0]
    assert item["changes"]["tags"] == []


def test_reviews_do_not_mix_evidence_instructions_or_models():
    entries = [entry(str(i)) for i in range(9)]
    entries[6][1].context = {"evidence": [{"excerpt": "private"}]}
    entries[7][1].model_id = "pro"
    entries[8][1].instruction = "只修改标题"
    groups = list(review_groups(entries))
    assert [len(group) for group in groups] == [5, 1, 1, 1, 1]
    assert all(("private" in str(review_payload(g))) == (g[0][0] == "6") for g in groups)
    assert not is_regeneration("不要重新生成所有用例，只改标题")


class Provider:
    name = "scripted"

    def __init__(self, barrier=None):
        self.barrier = barrier
        self.generated = []
        self.reviewed = []
        self.failures = 0
        self.unchanged = set()

    def complete(self, *, stage, payload, result_type, **kwargs):
        items = payload["items"]
        if stage == REVIEW_STAGE:
            self.reviewed.append(payload)
            if self.failures:
                self.failures -= 1
                raise ModelBehaviorError("malformed")
            checks = [{"slot": item["slot"], "errors": []} for item in reversed(items)]
            return result_type(checks=checks), UsageMetadata(model="review")
        assert stage == "rewrite.batch"
        self.generated.append(payload)
        if self.barrier:
            self.barrier.wait(timeout=5)
        changes = {"step_updates": [{"step_index": 1, "action": "点击提交"}]}
        return result_type.model_validate(
            {
                "items": [
                    {
                        "ref": item["ref"],
                        "reason": "细化",
                        "changes": {"title": "仅改标题"}
                        if item["ref"] in self.unchanged
                        else changes,
                    }
                    for item in reversed(items)
                ]
            }
        ), UsageMetadata(model="generation")


def test_regeneration_reviews_three_parallel_batches_in_order_and_publishes_real_progress():
    provider = Provider(Barrier(3))
    requests = {str(i): entry()[1] for i in range(15)}
    previews, calls = [], []
    result = GenerationPipeline(provider).rewrite_many(
        requests,
        on_batch=lambda done, total: previews.append(list(done)),
        on_usage=lambda inputs, out, usage: calls.append(usage.model),
    )
    assert [len(p) for p in previews] == [5, 10, 15]
    assert all(p == sorted(p, key=int) for p in previews)
    assert list(result) == list(requests)
    assert calls.count("generation") == calls.count("review") == 3
    assert all(len(p["items"]) == 5 for p in provider.reviewed)
    assert all(
        c.quality.passed and c.quality.grounding_status == "unverified" for c in result.values()
    )


def test_regeneration_skips_review_of_cosmetic_changes_and_only_repairs_failed_target():
    provider = Provider()
    provider.unchanged.add("x")
    requests = {key: entry()[1] for key in ("x", "y")}
    result = GenerationPipeline(provider).rewrite_many(requests)
    assert len(provider.reviewed) == 1
    assert len(provider.reviewed[0]["items"]) == 1
    assert len(provider.generated) == 2
    assert list(provider.generated[1]["validation_feedback"]) == ["x"]
    assert [item["ref"] for item in provider.generated[1]["items"]] == ["x"]
    assert not result["x"].quality.passed and not result["x"].diff
    assert result["x"].proposed == requests["x"].test_case
    assert result["y"].quality.passed


def test_transport_retries_are_serial_and_do_not_send_network_diagnostics():
    import httpx
    from openai import APITimeoutError

    caller = current_thread()
    seen = []

    class BusyProvider(Provider):
        def complete(self, *, stage, payload, **kwargs):
            if stage == "rewrite.batch":
                assert "validation_feedback" not in payload
                ref = payload["items"][0]["ref"]
                seen.append(ref)
                if seen.count(ref) == 1 or ref == "5":
                    raise APITimeoutError(request=httpx.Request("POST", "https://example.test"))
                assert current_thread() is caller
            return super().complete(stage=stage, payload=payload, **kwargs)

    requests = {str(i): entry()[1] for i in range(15)}
    provider = BusyProvider()
    result = GenerationPipeline(provider).rewrite_many(requests)
    assert sorted(seen) == ["0", "0", "10", "10", "5", "5"]
    assert len(provider.reviewed) == 2
    for i, candidate in enumerate(result.values()):
        if 5 <= i < 10:
            assert not candidate.quality.passed and not candidate.diff
            assert candidate.proposed == requests[str(i)].test_case
        else:
            assert candidate.quality.passed


@pytest.mark.parametrize("failures", [1, 2])
def test_review_transport_failure_only_retries_review_and_fails_closed(failures):
    provider = Provider()
    provider.failures = failures
    result = GenerationPipeline(provider).rewrite_many({"one": entry()[1]})["one"]
    assert result.quality.passed == (failures == 1)
    assert len(provider.reviewed) == 2 and len(provider.generated) == 1
    assert provider.reviewed[0] == provider.reviewed[1]


def test_missing_and_duplicate_verdicts_cannot_pass_and_foreign_slots_are_fatal():
    from casepilot_agent.rewrite_review import RewriteChecks

    provider = Mock()
    group = [entry("first"), entry("second")]
    check = {"slot": 1, "errors": []}
    provider.complete.return_value = RewriteChecks(checks=[check, check]), None
    assert set(review_group(provider, group, None, None)) == {"first", "second"}
    provider.complete.return_value = RewriteChecks(checks=[{"slot": 3, "errors": []}]), None
    with pytest.raises(ValueError, match="超出本批"):
        review_group(provider, group, None, None)


def test_hundred_ordinary_edits_review_each_target_and_overlap_batches():
    from threading import Lock

    start = Barrier(3, timeout=2)
    lock = Lock()
    first = set()

    class Parallel(Provider):
        def complete(self, *, stage, payload, **kwargs):
            if stage == "rewrite.batch":
                ref = payload["items"][0]["ref"]
                with lock:
                    first.add(ref)
                    wait_for_peers = len(first) <= 3
                if wait_for_peers:
                    start.wait()
            return super().complete(stage=stage, payload=payload, **kwargs)

    requests = {str(i): entry(instruction="将第二步操作改为点击提交")[1] for i in range(100)}
    previews = []
    provider = Parallel()
    result = GenerationPipeline(provider).rewrite_many(
        requests, on_batch=lambda done, total: previews.append(list(done))
    )
    assert [len(p) for p in previews] == [20, 40, 60, 80, 100]
    assert all(p == sorted(p, key=int) for p in previews)
    assert list(result) == list(requests)
    assert all(c.quality.passed and c.proposed.steps[1].action == "点击提交"
               for c in result.values())
    assert [len(p["items"]) for p in provider.reviewed] == [5] * 20


def test_partial_timeout_recovery_overlaps_only_failed_requests():
    import httpx
    from openai import APITimeoutError

    retry = Barrier(2, timeout=2)
    seen = []

    class Slow(Provider):
        def complete(self, *, stage, payload, **kwargs):
            if stage == "rewrite.batch":
                ref = payload["items"][0]["ref"]
                seen.append(ref)
                if ref in {"0", "5"}:
                    if seen.count(ref) == 1:
                        raise APITimeoutError(request=httpx.Request("POST", "https://example.test"))
                    assert "validation_feedback" not in payload
                    retry.wait()
            return super().complete(stage=stage, payload=payload, **kwargs)

    provider = Slow()
    batch = {str(i): entry()[1] for i in range(20)}
    result = GenerationPipeline(provider).rewrite_many(batch)
    assert sorted(seen, key=int) == ["0", "0", "5", "5", "10", "15"]
    assert all(c.quality.passed for c in result.values())
    assert len(provider.reviewed) == 4


@pytest.mark.parametrize("instruction", ["重新生成所有用例", "细化第二步操作"])
def test_long_refs_use_short_model_keys_and_never_guess_duplicate_targets(instruction):
    from uuid import uuid4

    class RepeatedRef(Provider):
        def complete(self, *, stage, payload, **kwargs):
            result, usage = super().complete(stage=stage, payload=payload, **kwargs)
            if stage == "rewrite.batch":
                for item in result.items:
                    item.reason = item.ref
                if len(self.generated) == 1:
                    result.items[1].ref = result.items[0].ref
            return result, usage

    requests = {str(uuid4()): entry(instruction=instruction)[1] for _ in range(5)}
    provider = RepeatedRef()
    result = GenerationPipeline(provider).rewrite_many(requests)
    assert list(result) == list(requests)
    first, retry = provider.generated
    keys = [row["ref"] for row in first["items"]]
    assert len(set(keys)) == 5 and all(len(k) < 6 for k in keys)
    assert [row["ref"] for row in retry["items"]] == keys[-2:]
    assert set(retry["validation_feedback"]) == set(keys[-2:])
    assert [item.reason for item in result.values()] == keys
    assert [item.quality.repair_rounds for item in result.values()] == [0, 0, 0, 1, 1]
    assert all(item.quality.passed for item in result.values())


@pytest.mark.parametrize("extra", [True, False])
def test_unconditional_regeneration_rejects_added_or_lost_assertion_rows(extra):
    class ChangesCheckpoints(Provider):
        def complete(self, *, stage, payload, **kwargs):
            result, usage = super().complete(stage=stage, payload=payload, **kwargs)
            if stage == "rewrite.batch":
                steps = payload["items"][0]["test_case"]["steps"]
                if extra:
                    steps = [{"action": "点击取消", "expected": "已发送取消请求"}, *steps]
                else:
                    steps = steps[1:]
                result = kwargs["result_type"].model_validate({
                    "items": [{"ref": "case", "changes": {"steps": steps}, "reason": "细化"}],
                })
            return result, usage

    provider = ChangesCheckpoints()
    request = entry()[1]
    result = GenerationPipeline(provider).rewrite_many({"case": request})["case"]
    assert not result.quality.passed and not result.diff
    assert result.proposed == request.test_case
    assert len(provider.generated) == 2 and not provider.reviewed
    assert "预期" in provider.generated[-1]["validation_feedback"]["case"]


def test_ten_local_edits_overlap_and_publish_only_reviewed_changes_in_input_order():
    provider = Provider(Barrier(2, timeout=2))
    requests = {str(i): entry(instruction="将第二步操作改为点击提交")[1] for i in range(10)}
    previews = []
    result = GenerationPipeline(provider).rewrite_many(
        requests, on_batch=lambda done, total: previews.append(list(done))
    )
    assert [len(part) for part in previews] == [5, 10]
    assert [len(p["items"]) for p in provider.reviewed] == [5, 5]
    assert all(part == sorted(part, key=int) for part in previews)
    assert list(result) == list(requests)
    assert all(c.quality.passed and c.proposed.steps[1].action == "点击提交"
               for c in result.values())

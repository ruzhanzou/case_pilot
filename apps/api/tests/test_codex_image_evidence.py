"""Full HTTP upload/index/turn/approval, with a real vision-model opt-in."""
from __future__ import annotations

import io
import os
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from casepilot_agent import tasks
from httpx import ASGITransport, AsyncClient
from PIL import Image, ImageDraw, ImageFont, PngImagePlugin

from casepilot_api import codex_image_evidence as vision
from casepilot_api import codex_workbench_entry as entry
from casepilot_api.config import get_settings
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import KnowledgeDocument


def _screenshot(marker):
    image = Image.new("RGB", (880, 480), "#e8eef5")
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((40, 100, 800, 230), radius=20, fill="#ffffff")
    draw.text((60, 130), marker, fill="black", font=ImageFont.load_default(size=48))
    result = io.BytesIO()
    metadata = PngImagePlugin.PngInfo()
    metadata.add_text("test_meta", "never transmit this metadata")
    image.save(result, format="PNG", pnginfo=metadata)
    return result.getvalue()


@pytest.mark.parametrize("mode", ["scripted", "tampered", "detached", "unchanged", "real"])
@pytest.mark.asyncio
async def test_codex_screenshot_http(monkeypatch, tmp_path, mode):
    if mode == "real" and os.environ.get("CASEPILOT_RUN_REAL_CODEX_IMAGE") != "1":
        pytest.skip("opt-in App Server vision acceptance on a synthetic screenshot")
    marker = "AURORA SELECTOR " + uuid4().hex[:6].upper()
    settings = get_settings()
    for key, value in {
        "workbench_agent_enabled": True, "workbench_agent_runtime": "codex_app_server",
        "codex_image_enabled": True, "codex_voice_phases_enabled": False,
        "knowledge_storage_path": str(tmp_path),
    }.items():
        monkeypatch.setattr(settings, key, value)
    monkeypatch.setattr(tasks.settings, "knowledge_storage_path", str(tmp_path))
    known = {}
    if mode != "real":
        def fake_observe(config, bytes_, mime):
            safe = tmp_path / "sanitized.png"
            vision._prepare_image(bytes_, mime, safe)
            assert b"test_meta" not in safe.read_bytes()
            return vision._Observation(visible=f"Visible control label: {marker}", uncertainty="")

        monkeypatch.setattr(vision, "_observe", fake_observe)

        class Probe:
            def __init__(self, *args, **kwargs):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def start_thread(self, **kwargs):
                return "stub"

            def run_turn(self, thread_id, text, *, on_tool, **kwargs):
                assert marker not in text and "data:image" not in text

                def call(name, args, suffix):
                    return on_tool({"tool": name, "callId": suffix, "arguments": args})

                denied = call("inspect_screenshot", {"document_id": known["sibling"]}, "deny")
                assert denied == {"error_code": "image_reference_not_available", "_receipt": None}
                result = call("inspect_screenshot", {"document_id": known["upload"]}, "read")
                assert marker in result["visible"] and result["evidence_id"].startswith("I-")
                seed = {
                    "title": f"校验界面标签 {marker}", "module": "说话人详情", "case_type": "功能",
                    "priority": "P1", "tags": [], "preconditions": ["已打开详情"],
                    "steps": [{"action": "查看下拉控件", "expected": f"控件显示 {marker}",
                               "evidence_ids": [result["evidence_id"]]}],
                }
                ready = call("stage_case_drafts", {"cases": [seed], "review_notes": []}, "draft")
                assert ready["status"] == "staged"
                return SimpleNamespace(text=(
                    '{"kind":"answer","effect":"none","message":"待审草稿","receipt_ids":[]}'
                ))

        run = entry.run_codex_workbench
        monkeypatch.setattr(entry, "run_codex_workbench", lambda **kw: run(make_server=Probe, **kw))

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        async def send(method, path, body=None, statuses=(200, 201, 202), **kwargs):
            response = await client.request(method, "/api/v1" + path, json=body, **kwargs)
            assert response.status_code in statuses, response.text
            return response.json()

        account = await send("POST", "/auth/register", {
            "email": f"vision-{uuid4().hex}@casepilot.test",
            "password": "CasePilot123!", "display_name": "Screenshot acceptance",
        })
        sid = account["spaces"][0]["id"]
        catalog = await send("GET", "/generation-models")
        capability = next(item for item in catalog["models"]
                          if item["id"] == catalog["default_model_id"])
        assert capability["supports_images"] and capability["provider"] == "Codex App Server"
        cid = (await send("POST", f"/spaces/{sid}/collections", {"name": "截图验收"}))["id"]

        async def upload(label):
            row = await send("POST", f"/spaces/{sid}/knowledge-documents", files=[
                ("files", ("panel.png", _screenshot(label), "image/png")),
                ("files", ("other.png", _screenshot("SIBLING"), "image/png")),
            ])
            index = tasks.index_knowledge_source.run(row["source"]["id"])
            assert index["status"] == "ready", index
            return row["document_ids"]

        known["upload"], known["sibling"] = await upload(marker)
        wid = (await send("POST", "/conversations", {"collection_id": cid}))["id"]
        turn = await send("POST", f"/conversations/{wid}/messages", {
            "content": "只生成一条截图可见性用例。要求：详情页显示截图里白色区域的完整英文标签。"
                       "先检查截图并引用准确的截图证据，不要猜文字，不要正式入库。",
            "document_ids": [known["upload"]], "client_request_id": str(uuid4()),
        })
        assert turn["action"]["point_count"] == 1, turn["assistant_message"]
        await send("POST", f"/workspaces/{wid}/design", {
            "version": 1, "collection_id": cid, "action": "confirm", "selected": ["TP-01"],
        })
        draft, = (await send("GET", f"/conversations/{wid}"))["candidates"]
        ref = next(x for x in draft["snapshot"]["source_refs"]
                   if x["document_id"] == known["upload"])
        assert ref["locator"] == "screenshot_model_observation"
        assert marker in ref["excerpt"]
        assert marker in " ".join(step["expected"] for step in draft["snapshot"]["steps"])
        assert await send("GET", f"/collections/{cid}/test-cases") == []
        context = await send("GET", f"/workspaces/{wid}/reference-context")
        assert any(doc["id"] == known["upload"] for source in context["sources"]
                   for doc in source["documents"])
        if mode == "scripted":
            # Attachment survives another normal turn, without resending the document ID.
            turn2 = await send("POST", f"/conversations/{wid}/messages", {
                "content": "根据同一张图继续准备草稿，不入库。",
                "client_request_id": str(uuid4()),
            })
            assert turn2["action"]["point_count"] == 1
            await send("POST", f"/workspaces/{wid}/design", {
                "version": 2, "collection_id": cid, "action": "confirm", "selected": ["TP-01"],
            })
        if mode == "tampered":
            with get_session_factory()() as db:
                document = db.get(KnowledgeDocument, UUID(known["upload"]))
                (Path(settings.knowledge_storage_path) / document.storage_key).write_bytes(
                    _screenshot("CHANGED"),
                )
        if mode == "detached":
            await send("DELETE", f"/conversations/{wid}/attachments/{known['upload']}")
        path = f"/workspaces/{wid}/candidates/commit"
        body = {"candidate_ids": [draft["id"]], "candidate_versions": {draft["id"]: 1}}
        if mode in {"tampered", "detached"}:
            assert await send("POST", path, body, statuses=(409,)) == {
                "detail": "reference_context_changed",
            }
            assert await send("GET", f"/collections/{cid}/test-cases") == []
        elif mode != "scripted":
            assert len(await send("POST", path, body)) == 1

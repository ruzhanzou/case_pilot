"""The same authenticated dictation route supports local and hosted Qwen3-ASR."""

import asyncio
import sys
import wave
from io import BytesIO
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from fastapi import HTTPException
from test_codex_candidate_sync import sandbox  # noqa: F401

from casepilot_api import dictation, qwen_asr
from casepilot_api.config import QWEN_ASR_MODEL, Settings, get_settings


def wav(rate=16000, frames=1600):
    buf = BytesIO()
    with wave.open(buf, "wb") as out:
        out.setparams((1, 2, rate, frames, "NONE", "not compressed"))
        out.writeframes(b"\x01\x00" * frames)
    return buf.getvalue()


@pytest.fixture
def local(tmp_path, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "qwen_asr_home", str(tmp_path))
    # A local failure must never forward the recording to a remote service.
    monkeypatch.setattr(settings, "transcription_url", "https://example.invalid/transcriptions")
    monkeypatch.setattr(dictation, "_remote", AsyncMock(side_effect=AssertionError("unexpected")))
    binary = tmp_path / ("qwen_asr.exe" if sys.platform == "win32" else "qwen_asr")
    binary.touch(mode=0o700)
    model = tmp_path / "model"
    model.mkdir()
    for filename in ("merges.txt", "vocab.json", "model.safetensors"):
        (model / filename).touch()
    return binary


@pytest.mark.asyncio
async def test_local_pcm_only_no_disk_or_automatic_send(sandbox, local, monkeypatch):  # noqa: F811
    client, _, _, _, wid = sandbox
    conversation = (await client.get(f"/conversations/{wid}")).json()
    sid = conversation["space_id"]
    catalog = (await client.get(f"/generation-models?space_id={sid}")).json()
    assert catalog["dictation_available"] and catalog["dictation_format"] == "wav16"
    assert str(local) not in str(catalog)
    url = f"/spaces/{sid}/dictation"
    process = Mock(returncode=0, communicate=AsyncMock(return_value=("打开音乐\n".encode(), None)))
    launch = AsyncMock(return_value=process)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", launch)
    headers = {"content-type": "audio/wav"}
    for content, status in [
        (b"broken", 415),
        (wav(44100), 415),
        (wav(frames=0), 422),
        (wav(frames=120 * 16000 + 1), 413),
    ]:
        assert (await client.post(url, headers=headers, content=content)).status_code == status
    launch.assert_not_called()
    result = await client.post(url, headers=headers, content=wav())
    assert result.json() == {"text": "打开音乐"}
    assert result.headers["cache-control"] == "no-store"
    assert launch.await_args.args[:4] == (str(local), "-d", str(local.parent / "model"), "--stdin")
    assert "DATABASE_URL" not in launch.await_args.kwargs["env"]
    process.communicate.assert_awaited_once_with(wav())
    assert (await client.get(f"/conversations/{wid}")).json()["messages"] == conversation[
        "messages"
    ]
    local.unlink()
    assert (await client.post(url, headers=headers, content=wav())).status_code == 503


@pytest.mark.asyncio
async def test_timeout_stops_the_child(local, monkeypatch):
    process = Mock(
        returncode=None, communicate=AsyncMock(side_effect=TimeoutError), wait=AsyncMock()
    )
    monkeypatch.setattr(asyncio, "create_subprocess_exec", AsyncMock(return_value=process))
    with pytest.raises(HTTPException) as error:
        await qwen_asr.transcribe(local, wav())
    assert error.value.status_code == 502
    process.kill.assert_called_once()
    process.wait.assert_awaited_once()


@pytest.mark.asyncio
async def test_qwen_default_vllm_multipart_and_plain_draft(monkeypatch):
    monkeypatch.delenv("CASEPILOT_TRANSCRIPTION_MODEL", raising=False)
    monkeypatch.delenv("CASEPILOT_QWEN_ASR_HOME", raising=False)
    endpoint = "http://127.0.0.1:8091/v1/audio/transcriptions"
    cfg = Settings(_env_file=None, CASEPILOT_TRANSCRIPTION_URL=endpoint)
    monkeypatch.setattr(dictation, "get_settings", lambda: cfg)
    assert cfg.transcription_model == QWEN_ASR_MODEL == "Qwen/Qwen3-ASR-1.7B"
    assert dictation.capabilities() == {"dictation_available": True, "dictation_format": "wav16"}

    async def upstream(request):
        assert str(request.url) == endpoint
        assert b'name="model"' in request.content and QWEN_ASR_MODEL.encode() in request.content
        assert b'filename="speech.wav"' in request.content and wav() in request.content
        return httpx.Response(200, json={"text": "language Chinese<asr_text>打开音乐"})

    client = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kw: client(
            transport=httpx.MockTransport(upstream),
            **kw,
        ),
    )
    assert await dictation._remote(wav(), "audio/wav") == "打开音乐"
    cfg.transcription_model = "custom"
    assert dictation.capabilities()["dictation_format"] == "native"

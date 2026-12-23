"""Short-lived dictation for the composer. No attachment, message or job is created."""

from urllib.parse import urlsplit
from uuid import UUID

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from casepilot_api import qwen_asr
from casepilot_api.auth import CurrentAccount, DbSession, require_space_membership
from casepilot_api.config import QWEN_ASR_MODEL, get_settings

router = APIRouter(prefix="/api/v1", tags=["dictation"])
MAX_BYTES = 8 * 1024 * 1024
FORMATS = {"audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/wav": "wav"}


def available():
    settings = get_settings()
    if settings.qwen_asr_home:
        return qwen_asr.executable(settings.qwen_asr_home) is not None
    try:
        url = urlsplit(settings.transcription_url)
        local = url.hostname in {"localhost", "127.0.0.1", "::1"}
        return bool(
            url.hostname
            and not (url.username or url.password or url.fragment or url.query)
            and (url.scheme == "https" or (url.scheme == "http" and local))
            and settings.transcription_model.strip()
        )
    except ValueError:
        return False


def capabilities():
    settings = get_settings()
    qwen = settings.qwen_asr_home or settings.transcription_model.strip() == QWEN_ASR_MODEL
    return {
        "dictation_available": available(),
        "dictation_format": "wav16" if qwen else "native",
    }


@router.post("/spaces/{space_id}/dictation")
async def transcribe(space_id: UUID, request: Request, account: CurrentAccount, db: DbSession):
    require_space_membership(db, account.id, space_id)
    db.close()  # Release the read-only transaction before waiting for audio or the provider.
    if not available():
        raise HTTPException(503, "dictation_unavailable")
    mime = request.headers.get("content-type", "").partition(";")[0].lower().strip()
    if mime not in FORMATS:
        raise HTTPException(415, "dictation_format")
    # Raw request stream avoids multipart spooling to local disk.
    audio = bytearray()
    async for chunk in request.stream():
        if len(audio) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "dictation_too_large")
        audio.extend(chunk)
    if not audio:
        raise HTTPException(422, "dictation_empty")
    settings = get_settings()
    if settings.qwen_asr_home:
        if mime != "audio/wav":
            raise HTTPException(415, "dictation_format")
        binary = qwen_asr.executable(settings.qwen_asr_home)
        if not binary:
            raise HTTPException(503, "dictation_unavailable")
        text = await qwen_asr.transcribe(binary, bytes(audio))
    else:
        text = await _remote(bytes(audio), mime)
    if not isinstance(text, str) or not text.strip():
        raise HTTPException(422, "dictation_empty")
    return JSONResponse({"text": text.strip()}, headers={"Cache-Control": "no-store"})


async def _remote(audio: bytes, mime: str):
    settings = get_settings()
    model = settings.transcription_model.strip()
    token = settings.transcription_token.get_secret_value()
    try:
        async with httpx.AsyncClient(timeout=45, trust_env=False, follow_redirects=False) as client:
            result = await client.post(
                settings.transcription_url,
                headers={"Authorization": f"Bearer {token}"} if token else {},
                data={"model": model},
                files={"file": (f"speech.{FORMATS[mime]}", audio, mime)},
            )
            result.raise_for_status()
            body = result.json()
    except (httpx.HTTPError, httpx.InvalidURL, ValueError):
        raise HTTPException(502, "dictation_failed") from None
    text = body.get("text") if isinstance(body, dict) else None
    # Some Qwen endpoints retain the language tag. Never insert it into the draft.
    if model == QWEN_ASR_MODEL and isinstance(text, str) and "<asr_text>" in text:
        return text.rsplit("<asr_text>", 1)[1]
    return text

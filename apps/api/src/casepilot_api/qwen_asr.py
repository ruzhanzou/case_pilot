"""Optional local Qwen3-ASR runner. Only the server operator selects the binary and weights."""

import asyncio
import os
import wave
from contextlib import suppress
from io import BytesIO
from pathlib import Path

from fastapi import HTTPException

RATE = 16_000
MAX_FRAMES = RATE * 120
TIMEOUT_SECONDS = 180
_slot = asyncio.Lock()


def executable(home: str) -> Path | None:
    root = Path(home)
    binary = root / ("qwen_asr.exe" if os.name == "nt" else "qwen_asr")
    model = root / "model"
    if (
        root.is_absolute()
        and binary.is_file()
        and os.access(binary, os.X_OK)
        and (model / "vocab.json").is_file()
        and (model / "merges.txt").is_file()
        and any(model.glob("*.safetensors"))
    ):
        return binary
    return None


def _normalize(audio: bytes) -> bytes:
    # Only pass a fresh PCM header and bounded samples to the native reader.
    try:
        with wave.open(BytesIO(audio), "rb") as source:
            fmt = source.getnchannels(), source.getsampwidth(), source.getframerate()
            if fmt != (1, 2, RATE):
                raise HTTPException(415, "dictation_format")
            frames = source.getnframes()
            if frames > MAX_FRAMES:
                raise HTTPException(413, "dictation_too_large")
            samples = source.readframes(frames)
    except (EOFError, wave.Error, ValueError, OverflowError):
        raise HTTPException(415, "dictation_format") from None
    if not frames or len(samples) != frames * 2:
        raise HTTPException(422, "dictation_empty")
    buf = BytesIO()
    with wave.open(buf, "wb") as output:
        output.setparams((1, 2, RATE, frames, "NONE", "not compressed"))
        output.writeframes(samples)
    return buf.getvalue()


async def transcribe(binary: Path, audio: bytes) -> str:
    wav = _normalize(audio)
    # Avoid loading multiple copies of the weights concurrently on a local workstation.
    if _slot.locked():
        raise HTTPException(429, "dictation_busy")
    async with _slot:
        try:
            proc = await asyncio.create_subprocess_exec(
                str(binary),
                "-d",
                str(binary.parent / "model"),
                "--stdin",
                "--silent",
                "-S",
                "20",
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
                env={key: os.environ[key] for key in ("SystemRoot", "WINDIR") if key in os.environ},
            )
            try:
                stdout, _ = await asyncio.wait_for(proc.communicate(wav), TIMEOUT_SECONDS)
            finally:
                if proc.returncode is None:
                    with suppress(ProcessLookupError):
                        proc.kill()
                    await proc.wait()
            if proc.returncode:
                raise HTTPException(502, "dictation_failed")
            return stdout.decode("utf-8").strip()
        except (OSError, UnicodeDecodeError):
            raise HTTPException(502, "dictation_failed") from None

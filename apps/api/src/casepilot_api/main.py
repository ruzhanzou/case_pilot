import asyncio
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from redis import Redis
from starlette.responses import Response

from casepilot_api.auth import ensure_demo_account
from casepilot_api.auth import router as auth_router
from casepilot_api.case_management import router as case_management_router
from casepilot_api.cases import router as candidate_router
from casepilot_api.codex_execution_tools import router as codex_execution_router
from casepilot_api.collection_references import router as collection_references_router
from casepilot_api.config import get_settings
from casepilot_api.conversations import router as conversation_router
from casepilot_api.database import check_database
from casepilot_api.dictation import router as dictation_router
from casepilot_api.excel_import import router as excel_import_router
from casepilot_api.extensions import install_extensions
from casepilot_api.generation import router as generation_router
from casepilot_api.integrations import router as integrations_router
from casepilot_api.knowledge import router as knowledge_router
from casepilot_api.open_access import router as open_access_router
from casepilot_api.open_assets import router as open_assets_router
from casepilot_api.open_generation import router as open_generation_router
from casepilot_api.planning_review import router as planning_review_router
from casepilot_api.workbench_events import router as workbench_events_router

settings = get_settings()


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    if settings.seed_demo_data:
        await asyncio.to_thread(ensure_demo_account)
    yield


app = FastAPI(
    title="CasePilot API",
    version="1.0.0",
    description="CasePilot 本地用例管理、AI 测试设计与 QA 执行 API。",
    lifespan=lifespan,
)
app.include_router(auth_router)
app.include_router(case_management_router)
app.include_router(excel_import_router)
app.include_router(generation_router)
app.include_router(dictation_router)
app.include_router(knowledge_router)
app.include_router(collection_references_router)
app.include_router(codex_execution_router)
app.include_router(candidate_router)
app.include_router(conversation_router)
app.include_router(workbench_events_router)
app.include_router(integrations_router)
app.include_router(open_access_router)
app.include_router(open_assets_router)
app.include_router(open_generation_router)
app.include_router(planning_review_router)
install_extensions(app)


@app.middleware("http")
async def share_turn_interpretations(request, call_next):
    from casepilot_api.generation_strategy import choice_request_cache
    token = choice_request_cache.set({})
    try:
        return await call_next(request)
    finally:
        choice_request_cache.reset(token)


@app.middleware("http")
async def safe_request_failure(request, call_next):
    from casepilot_api.failure_diagnostics import failure_context, failure_diagnostic

    correlation = {"request_id": str(uuid4())}
    token = failure_context.set(correlation)
    try:
        response = await call_next(request)
    except Exception as error:
        # Never use exc_info, exception text, request bodies, headers or SQL params.
        try:
            diagnostic = failure_diagnostic(error, correlation)
            logging.getLogger("casepilot.safe_failure").error(json.dumps(diagnostic))
        except Exception:
            pass  # A broken diagnostic sink must not replace the original HTTP failure.
        response = JSONResponse(status_code=500, content={
            "detail": "internal_error", "request_id": correlation["request_id"],
        })
    finally:
        failure_context.reset(token)
    response.headers["X-Request-ID"] = correlation["request_id"]
    return response


# Include CORS headers on sanitized errors returned by safe_request_failure.
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.allowed_web_origins),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health/live")
async def live() -> dict[str, str]:
    return {
        "status": "ok",
        "service": "casepilot-api",
        "generation": settings.ai_mode,
    }


@app.get("/health/ready", response_model=None)
async def ready() -> Response:
    checks: dict[str, str] = {}
    try:
        await asyncio.to_thread(check_database)
        checks["postgres"] = "ok"
    except Exception as error:
        checks["postgres"] = f"unavailable: {error.__class__.__name__}"

    redis_client = Redis.from_url(
        settings.redis_url,
        socket_connect_timeout=1,
        socket_timeout=1,
    )
    try:
        await asyncio.to_thread(redis_client.ping)
        checks["redis"] = "ok"
    except Exception as error:
        checks["redis"] = f"unavailable: {error.__class__.__name__}"

    finally:
        redis_client.close()

    status_code = 200 if all(value == "ok" for value in checks.values()) else 503
    status_text = "ok" if status_code == 200 else "degraded"
    return JSONResponse(status_code=status_code, content={"status": status_text, **checks})

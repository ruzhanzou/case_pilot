from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit

from pydantic import AliasChoices, Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

QWEN_ASR_MODEL = "Qwen/Qwen3-ASR-1.7B"
MAX_WORKBENCH_TURNS = 20
MAX_WORKBENCH_TOOL_CALLS = 64
MAX_WORKBENCH_SEGMENTS = 8


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", ".env.local"),
        extra="ignore",
    )

    env: str = Field(default="development", validation_alias="CASEPILOT_ENV")
    api_host: str = Field(default="0.0.0.0", validation_alias="CASEPILOT_API_HOST")
    api_port: int = Field(default=8000, validation_alias="CASEPILOT_API_PORT")
    web_origin: str = Field(
        default="http://localhost:3000",
        validation_alias="CASEPILOT_WEB_ORIGIN",
    )
    ai_mode: str = Field(default="mock", validation_alias="CASEPILOT_AI_MODE")
    agent_provider: str = Field(
        default="mock",
        validation_alias="CASEPILOT_AGENT_PROVIDER",
    )
    agent_api_type: Literal["chat_completions", "responses"] = Field(
        default="chat_completions", validation_alias="CASEPILOT_AGENT_API_TYPE",
    )
    workbench_agent_enabled: bool = Field(
        default=False, validation_alias="CASEPILOT_WORKBENCH_AGENT_ENABLED",
    )
    workbench_agent_runtime: Literal["agents_sdk", "codex_app_server"] = Field(
        default="agents_sdk", validation_alias="CASEPILOT_WORKBENCH_AGENT_RUNTIME",
    )
    codex_app_server_command: str = Field(
        default="codex", validation_alias="CASEPILOT_CODEX_APP_SERVER_COMMAND",
    )
    codex_app_server_model: str = Field(
        default="", validation_alias="CASEPILOT_CODEX_APP_SERVER_MODEL",
    )
    codex_app_server_models: str = Field(
        default="", validation_alias="CASEPILOT_CODEX_APP_SERVER_MODELS",
    )
    codex_app_server_timeout_seconds: float = Field(
        default=180, gt=0, le=900, validation_alias="CASEPILOT_CODEX_APP_SERVER_TIMEOUT_SECONDS",
    )
    codex_batch_reasoning_effort: Literal["", "low", "medium", "high"] = Field(
        default="", validation_alias="CASEPILOT_CODEX_BATCH_REASONING_EFFORT",
    )
    codex_image_enabled: bool = Field(
        default=False, validation_alias="CASEPILOT_CODEX_IMAGE_ENABLED",
    )
    transcription_url: str = Field(default="", validation_alias="CASEPILOT_TRANSCRIPTION_URL")
    transcription_model: str = Field(
        default=QWEN_ASR_MODEL, validation_alias="CASEPILOT_TRANSCRIPTION_MODEL",
    )
    qwen_asr_home: str = Field(default="", validation_alias="CASEPILOT_QWEN_ASR_HOME")
    transcription_token: SecretStr = Field(
        default=SecretStr(""), validation_alias="CASEPILOT_TRANSCRIPTION_TOKEN",
    )
    codex_voice_skill_root: str = Field(
        default="", validation_alias="CASEPILOT_CODEX_VOICE_SKILL_ROOT",
    )

    codex_voice_phases_enabled: bool = Field(
        default=False, validation_alias="CASEPILOT_CODEX_VOICE_PHASES_ENABLED",
    )
    codex_knowledge_mcp_url: str = Field(default="", alias="CASEPILOT_CODEX_KNOWLEDGE_MCP_URL")
    codex_knowledge_mcp_tool: str = Field(
        default="search_knowledge", alias="CASEPILOT_CODEX_KNOWLEDGE_MCP_TOOL",
    )
    codex_knowledge_mcp_token: SecretStr = Field(
        default=SecretStr(""), alias="CASEPILOT_CODEX_KNOWLEDGE_MCP_TOKEN",
    )
    codex_knowledge_mcp_space_ids: str = Field(
        default="", alias="CASEPILOT_CODEX_KNOWLEDGE_MCP_SPACE_IDS",
    )
    codex_knowledge_mcp_timeout_seconds: float = Field(
        default=12, ge=2, le=45, alias="CASEPILOT_CODEX_KNOWLEDGE_MCP_TIMEOUT_SECONDS",
    )
    workbench_agent_max_turns: int = Field(
        default=8, ge=1, le=MAX_WORKBENCH_TURNS,
        validation_alias="CASEPILOT_WORKBENCH_AGENT_MAX_TURNS",
    )
    workbench_agent_max_tool_calls: int = Field(
        default=MAX_WORKBENCH_TOOL_CALLS, ge=1, le=MAX_WORKBENCH_TOOL_CALLS,
        validation_alias="CASEPILOT_WORKBENCH_AGENT_MAX_TOOL_CALLS",
    )
    agent_base_url: str = Field(
        default="https://ark.cn-beijing.volces.com/api/coding/v3",
        validation_alias="CASEPILOT_AGENT_BASE_URL",
    )
    agent_api_key: str = Field(
        default="",
        validation_alias=AliasChoices("CASEPILOT_AGENT_API_KEY", "DASHSCOPE_API_KEY"),
    )
    agent_timeout_seconds: float = Field(
        default=60,
        gt=0,
        validation_alias="CASEPILOT_AGENT_TIMEOUT_SECONDS",
    )
    # Intent and scope selection are short control requests, independent of the
    # user's content-generation model. Empty uses the configured default model.
    agent_routing_model: str = Field(
        default="", validation_alias="CASEPILOT_AGENT_ROUTING_MODEL",
    )
    agent_routing_timeout_seconds: float = Field(
        default=45, gt=0, validation_alias="CASEPILOT_AGENT_ROUTING_TIMEOUT_SECONDS",
    )
    agent_tracing_enabled: bool = Field(
        default=False,
        validation_alias="CASEPILOT_AGENT_TRACING_ENABLED",
    )
    agent_model: str = Field(
        default="doubao-seed-2.0-lite",
        validation_alias="CASEPILOT_AGENT_MODEL",
    )
    agent_pro_model: str = Field(
        default="deepseek-v4-pro",
        validation_alias="CASEPILOT_AGENT_PRO_MODEL",
    )
    agent_local_model: str = Field(
        default="ark-code-latest",
        validation_alias="CASEPILOT_AGENT_LOCAL_MODEL",
    )
    image_models: str = Field(default="", validation_alias="CASEPILOT_AGENT_IMAGE_MODELS")
    image_max_total_bytes: int = Field(
        default=25 * 1024 * 1024,
        gt=0,
        validation_alias="CASEPILOT_AGENT_MAX_IMAGE_BYTES",
    )

    agent_models: str = Field(
        default="",
        validation_alias="CASEPILOT_AGENT_MODELS",
    )
    agent_provider_label: str = Field(
        default="OpenAI Compatible",
        validation_alias="CASEPILOT_AGENT_PROVIDER_LABEL",
    )
    database_url: str = Field(
        default=("postgresql+psycopg://casepilot:casepilot-local@localhost:5432/casepilot"),
        validation_alias="DATABASE_URL",
    )
    redis_url: str = Field(
        default="redis://localhost:6379/0",
        validation_alias="REDIS_URL",
    )
    celery_broker_url: str = Field(
        default="redis://localhost:6379/1",
        validation_alias="CELERY_BROKER_URL",
    )
    celery_result_backend: str = Field(
        default="redis://localhost:6379/2",
        validation_alias="CELERY_RESULT_BACKEND",
    )
    knowledge_storage_path: str = Field(
        default="/var/lib/casepilot/knowledge",
        validation_alias="CASEPILOT_KNOWLEDGE_STORAGE_PATH",
    )
    knowledge_max_file_bytes: int = Field(
        default=25 * 1024 * 1024,
        gt=0,
        validation_alias="CASEPILOT_KNOWLEDGE_MAX_FILE_BYTES",
    )
    session_cookie_name: str = Field(
        default="casepilot_session",
        validation_alias="CASEPILOT_SESSION_COOKIE_NAME",
    )
    session_ttl_hours: int = Field(
        default=168,
        gt=0,
        validation_alias="CASEPILOT_SESSION_TTL_HOURS",
    )
    seed_demo_data: bool = Field(
        default=True,
        validation_alias="CASEPILOT_SEED_DEMO_DATA",
    )
    case_service_api_token: str = Field(
        default="case-service-local",
        validation_alias="CASE_SERVICE_API_TOKEN",
    )
    test_tool_api_token: str = Field(
        default="test-tool-local",
        validation_alias="TEST_TOOL_API_TOKEN",
    )
    test_web_base_url: str = Field(
        default="http://127.0.0.1:8090",
        validation_alias="TEST_WEB_BASE_URL",
    )
    test_web_callback_token: str = Field(
        default="test-web-local",
        validation_alias="TEST_WEB_CALLBACK_TOKEN",
    )
    case_platform_base_url: str = Field(
        default="http://127.0.0.1:3000",
        validation_alias="CASE_PLATFORM_BASE_URL",
    )
    case_platform_link_ttl_seconds: int = Field(
        default=86_400,
        gt=0,
        validation_alias="CASE_PLATFORM_LINK_TTL_SECONDS",
    )
    integration_default_space_id: str = Field(
        default="",
        validation_alias="CASE_SERVICE_DEFAULT_SPACE_ID",
    )
    test_tool_lease_seconds: int = Field(
        default=300,
        gt=0,
        validation_alias="TEST_TOOL_LEASE_SECONDS",
    )
    case_service_mock_mode: bool = Field(
        default=True,
        validation_alias="CASE_SERVICE_MOCK_MODE",
    )
    case_service_generation_prompt: str = Field(
        default=(
            "基于给定测试目标和上下文生成可执行测试用例。"
            "至少覆盖核心路径、异常与恢复、稳定性与回归，输出不少于 6 条用例。"
        ),
        validation_alias="CASE_SERVICE_GENERATION_PROMPT",
    )

    @model_validator(mode="after")
    def validate_production_safety(self) -> "Settings":
        if self.env == "production" and self.seed_demo_data:
            raise ValueError("CASEPILOT_SEED_DEMO_DATA must be false in production")
        if self.ai_mode != "mock" and self.agent_provider != "mock" and not self.agent_api_key:
            raise ValueError("CASEPILOT_AGENT_API_KEY is required for real AI mode")
        if self.env == "production" and (
            self.case_service_api_token == "case-service-local"
            or self.test_tool_api_token == "test-tool-local"
            or self.test_web_callback_token == "test-web-local"
        ):
            raise ValueError("integration tokens must be changed in production")
        return self

    @property
    def allowed_web_origins(self) -> tuple[str, ...]:
        origins: list[str] = []
        loopback_hosts = {"localhost", "127.0.0.1", "::1"}
        for configured_origin in self.web_origin.split(","):
            origin = configured_origin.strip().rstrip("/")
            if not origin:
                continue
            origins.append(origin)
            parsed = urlsplit(origin)
            if parsed.hostname not in loopback_hosts or not parsed.scheme:
                continue
            port = f":{parsed.port}" if parsed.port is not None else ""
            origins.extend(
                (
                    f"{parsed.scheme}://localhost{port}",
                    f"{parsed.scheme}://127.0.0.1{port}",
                    f"{parsed.scheme}://[::1]{port}",
                )
            )
        return tuple(dict.fromkeys(origins))

    @property
    def available_agent_models(self) -> tuple[str, ...]:
        models = [model.strip() for model in self.agent_models.split(",") if model.strip()]
        if not models:
            models = [
                self.agent_model,
                self.agent_pro_model,
                self.agent_local_model,
            ]
        return tuple(dict.fromkeys(models))

    @property
    def routing_model(self) -> str:
        return self.agent_routing_model.strip() or self.agent_model

    @property
    def routing_timeout_seconds(self) -> float:
        return min(self.agent_timeout_seconds, self.agent_routing_timeout_seconds)

    def resolve_agent_model(self, model_id: str) -> str:
        """Use the same model aliases as the generation worker."""
        if model_id in {"test-design-pro", "pro"}:
            return self.agent_pro_model
        if model_id == "local":
            return self.agent_local_model
        if model_id in self.available_agent_models:
            return model_id
        return self.agent_model

    def is_conversation_model_allowed(self, model_id: str) -> bool:
        if self.workbench_agent_enabled and self.workbench_agent_runtime == "codex_app_server":
            from casepilot_api.codex_models import model_options

            return model_id == "auto" or any(o["id"] == model_id for o in model_options(self))
        return self.is_agent_model_allowed(model_id)

    def is_agent_model_allowed(self, model_id: str) -> bool:
        if self.ai_mode == "mock" or self.agent_provider == "mock":
            return model_id == "auto"
        return model_id in {
            "auto",
            "test-design-pro",
            "pro",
            "local",
            *self.available_agent_models,
        }


@lru_cache
def get_settings() -> Settings:
    return Settings()

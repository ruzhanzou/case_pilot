"""Responses transport contract shared by API stages and worker generation."""

from urllib.parse import urlsplit, urlunsplit

from agents.exceptions import ModelBehaviorError


def is_ark_turbo_responses(api_type: str, base_url: str, model: str) -> bool:
    """Only the configured native Responses endpoint supports this fast profile."""
    host = urlsplit(base_url).hostname or ""
    return (
        api_type == "responses"
        and host.startswith("ark.")
        and host.endswith(".volces.com")
        and model == "doubao-seed-2.1-turbo"
    )


class IncompleteResponseError(ModelBehaviorError, ValueError):
    """Use the worker's bounded schema retries while preserving the API ValueError contract."""


def responses_base_url(value: str) -> str:
    parts = urlsplit(value.strip())
    if (parts.scheme not in {"http", "https"} or not parts.netloc or parts.username
            or parts.password or parts.query or parts.fragment):
        raise ValueError("agent_endpoint_invalid")
    path = parts.path.rstrip("/")
    if path.endswith("/chat/completions"):
        raise ValueError("agent_api_type_mismatch")
    if path.endswith("/responses"):
        path = path[:-len("/responses")]
    return urlunsplit((parts.scheme, parts.netloc, path + "/", "", ""))


def responses_model(*, model, openai_client):
    from agents import OpenAIResponsesModel

    class CompletedResponsesModel(OpenAIResponsesModel):
        async def _fetch_response(self, *args, **kwargs):
            response = await super()._fetch_response(*args, **kwargs)
            # These domain stages are non-streaming. A valid-looking partial
            # JSON document is still not a completed model result.
            status = getattr(response, "status", None)
            if status == "incomplete":
                details = getattr(response, "incomplete_details", None)
                # Some compatible services omit the reason. Never retry a filtered response.
                reason = (
                    details.get("reason") if isinstance(details, dict)
                    else getattr(details, "reason", None)
                )
                if reason in (None, "max_output_tokens"):
                    raise IncompleteResponseError("provider_incomplete_response")
            if status is not None and status != "completed":
                raise ValueError("provider_incomplete_response")
            return response

    return CompletedResponsesModel(model=model, openai_client=openai_client)

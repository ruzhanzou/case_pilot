"""Check the actual downstream entry and the published HTTP route."""

from uuid import uuid4

import pytest
from casepilot_api.extensions import installed_extensions
from casepilot_api.main import app
from httpx import ASGITransport, AsyncClient


def test_task_tool_is_bound_to_the_active_collection():
    _, tools = installed_extensions()
    tool, = [item for item in tools if item.name == "enterprise_recent_tasks"]
    assert tool.scope == "collection"
    assert tool.args_schema.model_validate({}).limit == 5


@pytest.mark.asyncio
async def test_task_endpoint_requires_login():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(f"/api/v1/spaces/{uuid4()}/extensions/execution-tasks")
        assert response.status_code == 401

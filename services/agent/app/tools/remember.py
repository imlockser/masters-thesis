import hashlib
import hmac
from typing import Any

import httpx
from dbos import DBOS
from fastmcp.client.client import CallToolResult
from mcp.types import TextContent
from openai.types.responses import FunctionTool
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from ..settings import agent_settings


class RememberArguments(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    summary: str = Field(
        min_length=1,
        description="The complete updated user summary, preserving relevant prior facts.",
    )


REMEMBER = FunctionTool(
    type="function",
    name="remember",
    description="Save the complete long-term user summary, preserving relevant prior facts.",
    parameters=RememberArguments.model_json_schema(),
    strict=True,
)


async def remember(arguments: dict[str, Any]) -> CallToolResult:
    run_id, step_id = DBOS.workflow_id, DBOS.step_id
    if run_id is None or step_id is None:
        return CallToolResult(
            content=[
                TextContent(type="text", text="Memory requires a backend agent run.")
            ],
            structured_content=None,
            meta=None,
            is_error=True,
        )

    try:
        summary = RememberArguments.model_validate(arguments).summary
    except ValidationError as error:
        return CallToolResult(
            content=[TextContent(type="text", text=str(error))],
            structured_content=None,
            meta=None,
            is_error=True,
        )

    key = bytes.fromhex(agent_settings.worker_callback_key.get_secret_value())
    token = hmac.new(key, f"{run_id}:{step_id}".encode(), hashlib.sha256).hexdigest()
    url = httpx.URL(agent_settings.backend_rpc_url).copy_with(
        path="/internal/agent/memory", query=None, fragment=None
    )
    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.post(
            url,
            headers={"Authorization": f"Bearer {token}"},
            json={"run_id": run_id, "step_id": step_id, "summary": summary},
        )
    if response.status_code == 409:
        return CallToolResult(
            content=[
                TextContent(
                    type="text", text="User memory was changed by another request."
                )
            ],
            structured_content=None,
            meta=None,
            is_error=True,
        )
    response.raise_for_status()
    return CallToolResult(
        content=[TextContent(type="text", text="User summary saved.")],
        structured_content=None,
        meta=None,
    )

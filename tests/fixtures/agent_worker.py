"""Run the copied DBOS workflow with a deterministic model for the Go integration test."""

import asyncio
import json
import os
import signal
from collections.abc import AsyncIterator
from unittest.mock import patch
from uuid import uuid4

from dbos import DBOS
from fastmcp.client.client import CallToolResult
from mcp.types import TextContent, Tool
from mlflow.tracing import disable
from openai.types.responses import FunctionTool
from pydantic import SecretStr

from services.agent.app import workflows
from services.agent.app.event import (
    LLMEvent,
    RoundDone,
    StreamError,
    TextDelta,
    ToolCall,
)
from services.agent.app.providers.artifact_store import artifact_store
from services.agent.app.settings import agent_settings


async def main() -> None:
    released = asyncio.Event()
    stopped = asyncio.Event()
    loop = asyncio.get_running_loop()
    loop.add_signal_handler(signal.SIGUSR1, released.set)
    loop.add_signal_handler(signal.SIGUSR2, released.clear)
    loop.add_signal_handler(signal.SIGTERM, stopped.set)

    async def stream(
        messages: list[dict], tools: list[FunctionTool], max_output_tokens: int
    ) -> AsyncIterator[LLMEvent]:
        last = messages[-1]
        if last.get("type") == "function_call_output":
            answer = (
                "The forecast solar energy is **42 MWh**."
                if last["output"].startswith("Total forecast energy:")
                else "Done."
            )
            yield TextDelta(kind="answer", text=answer)
            yield RoundDone(
                output=[
                    {
                        "type": "message",
                        "role": "assistant",
                        "content": [{"type": "output_text", "text": answer}],
                    }
                ],
                usage=None,
            )
            return

        yield TextDelta(kind="thinking", text="Working ")
        await released.wait()
        if last["content"] == "fail":
            yield StreamError(message="Simulated provider failure")
            return

        remember = last["content"] == "remember"
        name = "remember" if remember else "forecast_solar_generation"
        arguments = (
            {"summary": "Prefers solar forecasts and UTC times."} if remember else {}
        )
        call_id = f"call_{uuid4().hex}"
        yield ToolCall(name=name, arguments=arguments, call_id=call_id, result=None)
        yield RoundDone(
            output=[
                {
                    "type": "function_call",
                    "name": name,
                    "arguments": json.dumps(arguments),
                    "call_id": call_id,
                }
            ],
            usage=None,
        )

    async def list_tools() -> list[Tool]:
        return [
            Tool(
                name="forecast_solar_generation",
                input_schema={"type": "object", "properties": {}},
            )
        ]

    async def call_tool(name: str, arguments: dict) -> CallToolResult:
        return CallToolResult(
            content=[TextContent(type="text", text="Total forecast energy: 42 MWh.")],
            structured_content={"total_energy_mwh": 42},
            meta=None,
        )

    async def put_artifact(key: str, payload: dict) -> None:
        pass

    disable()
    DBOS(
        config={
            "name": "energy-agent",
            "system_database_url": os.environ["TEST_DBOS_DATABASE_URL"],
            "use_listen_notify": True,
            "enable_otlp": False,
        }
    )
    with (
        patch.object(
            agent_settings, "backend_rpc_url", os.environ["TEST_BACKEND_RPC_URL"]
        ),
        patch.object(agent_settings, "worker_callback_key", SecretStr("11" * 32)),
        patch.object(
            workflows,
            "build_system_prompt",
            return_value="You are a forecast assistant.",
        ),
        patch.object(workflows.mcp_client, "list_tools", list_tools),
        patch.object(workflows.mcp_client, "call_tool", call_tool),
        patch.object(workflows.llm_provider, "stream", stream),
        patch.object(artifact_store, "put", put_artifact),
    ):
        try:
            DBOS.listen_queues(["agent"])
            DBOS.launch()
            await DBOS.register_queue_async("agent", global_concurrency=10)
            print("READY", flush=True)
            await stopped.wait()
        finally:
            released.set()
            await asyncio.to_thread(DBOS.destroy, workflow_completion_timeout_sec=5)


if __name__ == "__main__":
    asyncio.run(main())

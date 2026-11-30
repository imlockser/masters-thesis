from time import perf_counter
from typing import Any
from uuid import uuid4

import mlflow
from dbos import DBOS, WorkflowSerializationFormat
from mlflow.entities import SpanType
from openai.types.responses import FunctionTool
from openai.types.responses.response_input_param import FunctionCallOutput

from .event import RoundDone, RunDone, RunFailed, StreamError, TokenUsage, ToolCall
from .providers.llm import LLMProvider, llm_provider
from .providers.mcp_client import mcp_client
from .runtime.artifacts import Artifacts, ArtifactState
from .runtime.capabilities import Capabilities
from .runtime.prompts import build_system_prompt
from .settings import agent_settings


@DBOS.step()
async def run_tool_call(
    call: ToolCall[None], capabilities: Capabilities, artifacts: Artifacts
) -> tuple[str, ArtifactState]:
    result = await capabilities.call_tool(call.name, call.arguments, artifacts)
    return result, artifacts.snapshot()


@DBOS.step()
async def run_llm_round(
    messages: list[dict[str, Any]],
    tools: list[FunctionTool],
    round_number: int,
    chart_refs: list[str],
    max_output_tokens: int,
    final_round: bool,
    llm: LLMProvider = llm_provider,
) -> tuple[RoundDone | StreamError, list[ToolCall[None]], dict[str, Any]]:
    pending_calls = []
    system_message = {
        "role": "system",
        "content": build_system_prompt(chart_refs, final_round),
    }

    attempt = {"round": round_number, "attempt_id": uuid4().hex}
    await DBOS.write_stream_async("agent_events", {"kind": "round_started", **attempt})

    async for event in llm.stream(
        [system_message, *messages], tools, max_output_tokens
    ):
        match event:
            case ToolCall():
                pending_calls.append(event)
                continue

            case RoundDone():
                return event, pending_calls, attempt

            case StreamError():
                return event, [], attempt

        await DBOS.write_stream_async(
            "agent_events", {**event.model_dump(mode="json"), **attempt}
        )

    return (
        StreamError(message="Model stream ended before response.completed"),
        [],
        attempt,
    )


@DBOS.workflow(serialization_type=WorkflowSerializationFormat.PORTABLE)
@mlflow.trace(name="agent_turn", span_type=SpanType.AGENT)
async def agent_workflow(
    query: str,
    history: list[dict[str, Any]],
    conversation_id: str,
    run_number: int,
    max_rounds: int = agent_settings.max_rounds,
    max_output_tokens: int = agent_settings.llm_max_output_tokens,
) -> dict[str, Any]:
    mlflow.update_current_trace(session_id=conversation_id)

    if max_rounds < 1:
        raise ValueError("max_rounds must be at least 1")
    if max_output_tokens < 16:
        raise ValueError("max_output_tokens must be at least 16")

    capabilities = Capabilities(await mcp_client.list_tools())
    artifacts = Artifacts(conversation_id, run_number)

    output: list[dict[str, Any]] = [{"role": "user", "content": query}]
    usage: TokenUsage | None = None
    usage_complete = True
    start = perf_counter()

    for rounds in range(1, max_rounds + 1):
        final_round = rounds == max_rounds
        round_event, pending_calls, attempt = await run_llm_round(
            history + output,
            [] if final_round else capabilities.tools,
            rounds,
            artifacts.chart_refs,
            max_output_tokens,
            final_round,
        )

        if round_event.usage is None:
            usage_complete = False
        else:
            usage = usage or TokenUsage()
            usage.add(round_event.usage)

        if round_event.kind == "error" or (final_round and pending_calls):
            message = (
                round_event.message
                if round_event.kind == "error"
                else "Model requested tools in the final round"
            )
            failure = RunFailed(
                message=message,
                rounds=rounds,
                usage=usage,
                usage_complete=usage_complete,
            )
            event = failure.model_dump(mode="json")
            await DBOS.write_stream_async("agent_events", {**event, **attempt})
            span = mlflow.get_current_active_span()
            if span is not None:
                span.set_outputs({"error": message, **event})
            raise RuntimeError(message)

        tool_calls = []
        for call in pending_calls:
            result, artifact_state = await run_tool_call(call, capabilities, artifacts)
            artifacts.restore(artifact_state)

            tool_call_event = ToolCall(
                name=call.name,
                arguments=call.arguments,
                call_id=call.call_id,
                result=result,
            )

            await DBOS.write_stream_async(
                "agent_events",
                {**tool_call_event.model_dump(mode="json"), **attempt},
            )

            tool_calls.append(
                FunctionCallOutput(
                    type="function_call_output",
                    output=result,
                    call_id=call.call_id,
                )
            )

        output.extend(round_event.output)
        output.extend(dict(call) for call in tool_calls)

        if not tool_calls:
            run_done_event = RunDone(
                output=output,
                usage=usage if usage_complete else None,
                rounds=rounds,
                duration_sec=perf_counter() - start,
            )

            span = mlflow.get_current_active_span()
            if span is not None:
                span.set_outputs(
                    {
                        "answer": run_done_event.answer,
                        "rounds": rounds,
                        "duration_sec": run_done_event.duration_sec,
                        "usage": run_done_event.usage,
                    }
                )

            return run_done_event.model_dump(mode="json")

    raise RuntimeError("Agent finished without RunDone")

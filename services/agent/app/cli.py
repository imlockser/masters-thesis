import asyncio
from collections.abc import AsyncIterator
from contextlib import ExitStack
from time import perf_counter
from typing import Any
from uuid import uuid4

import mlflow
from mlflow.entities import SpanStatusCode, SpanType
from openai.types.responses.response_input_param import FunctionCallOutput

from .event import (
    AgentEvent,
    RoundDone,
    RunDone,
    RunFailed,
    StreamError,
    TextDelta,
    TokenUsage,
    ToolCall,
)
from .providers.artifact_store import artifact_store
from .providers.llm import LLMProvider, llm_provider
from .providers.mcp_client import mcp_client
from .runtime.artifacts import Artifacts
from .runtime.capabilities import Capabilities
from .runtime.prompts import build_system_prompt
from .settings import agent_settings
from .telemetry import setup_mlflow


async def run_agent(
    query: str,
    history: list[dict[str, Any]],
    capabilities: Capabilities,
    artifacts: Artifacts,
    llm: LLMProvider = llm_provider,
) -> AsyncIterator[AgentEvent]:
    output = [{"role": "user", "content": query}]
    usage: TokenUsage | None = None
    usage_complete = True
    rounds = 0

    start = perf_counter()

    max_rounds = agent_settings.max_rounds
    for rounds in range(1, max_rounds + 1):
        final_round = rounds == max_rounds
        pending_calls: list[ToolCall[None]] = []
        round_event: RoundDone | StreamError | None = None

        system_message = {
            "role": "system",
            "content": build_system_prompt(artifacts.chart_refs, final_round),
        }
        stream = llm.stream(
            [system_message] + history + output,
            [] if final_round else capabilities.tools,
            agent_settings.llm_max_output_tokens,
        )

        async for event in stream:
            match event:
                case ToolCall():
                    pending_calls.append(event)
                    continue

                case RoundDone() | StreamError():
                    round_event = event
                    break

            yield event

        if round_event is None:
            round_event = StreamError(
                message="Model stream ended before response.completed"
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
            yield RunFailed(
                message=message,
                rounds=rounds,
                usage=usage,
                usage_complete=usage_complete,
            )
            return

        tool_calls = []
        for call in pending_calls:
            result = await capabilities.call_tool(call.name, call.arguments, artifacts)
            tool_calls.append(
                FunctionCallOutput(
                    type="function_call_output", output=result, call_id=call.call_id
                )
            )
            yield ToolCall(
                name=call.name,
                arguments=call.arguments,
                call_id=call.call_id,
                result=result,
            )

        output.extend(round_event.output)
        output.extend(tool_calls)

        if not tool_calls:
            break

    yield RunDone(
        output=output,
        usage=usage if usage_complete else None,
        rounds=rounds,
        duration_sec=perf_counter() - start,
    )


def _print_token_usage(usage: TokenUsage | None, usage_complete: bool = True) -> None:
    if usage is None:
        if not usage_complete:
            print("Token usage unavailable.")
        return

    cached = f" ({usage.cached_tokens} cached)" if usage.cached_tokens else ""
    partial = " (partial)" if not usage_complete else ""
    print(f"input_tokens={usage.input_tokens}{cached}")
    print(f"output_tokens={usage.output_tokens}")
    print(f"total_tokens={usage.total_tokens}{partial}")


@mlflow.trace(name="agent_turn", span_type=SpanType.AGENT)
async def run_turn(
    query: str,
    history: list[dict[str, Any]],
    conversation_id: str,
    run_number: int,
) -> None:
    mlflow.update_current_trace(session_id=conversation_id)

    capabilities = Capabilities(await mcp_client.list_tools())
    artifacts = Artifacts(conversation_id, run_number)

    kind = None

    async for event in run_agent(query, history, capabilities, artifacts):
        if kind != event.kind:
            print()
            if kind is not None and kind != "tool_call":
                print()

            kind = event.kind
            print("<" * 5, kind.capitalize(), ">" * 5)

        match event:
            case TextDelta(text=text):
                print(text, end="", flush=True)

            case ToolCall(name=tool_name, arguments=arguments, result=result):
                print(tool_name)
                print(arguments)
                print(result)

            case RunFailed():
                print(event.message)
                _print_token_usage(event.usage, event.usage_complete)
                print(f"rounds={event.rounds}")
                span = mlflow.get_current_active_span()
                if span is not None:
                    span.set_status(SpanStatusCode.ERROR)
                    span.set_outputs(
                        {"error": event.message, **event.model_dump(mode="json")}
                    )

            case RunDone(
                output=output, usage=usage, rounds=rounds, duration_sec=duration_sec
            ):
                history.extend(output)

                _print_token_usage(usage)
                print(f"rounds={rounds}")

                minutes, seconds = divmod(duration_sec, 60)
                print(
                    f"duration={f'{int(minutes)}min ' if minutes > 0.0 else ''}{seconds:.2f}sec"
                )

                span = mlflow.get_current_active_span()
                if span is not None:
                    span.set_outputs(
                        {
                            "answer": event.answer,
                            "rounds": rounds,
                            "duration_sec": duration_sec,
                            "usage": usage,
                        }
                    )


def main() -> None:
    history = []
    conversation_id = uuid4().hex
    run_number = 0

    try:
        with asyncio.Runner() as runner, ExitStack() as clients:
            clients.callback(lambda: runner.run(llm_provider.close()))
            clients.callback(lambda: runner.run(mcp_client.close()))

            llm_provider.setup()
            print(f"LLM: {llm_provider.model}")

            mcp_client.setup()
            artifact_store.setup()
            setup_mlflow(
                tracking_uri=agent_settings.mlflow_tracking_uri,
                experiment_name=agent_settings.mlflow_cli_experiment,
            )

            while True:
                query = input("\n> ")
                if query.strip():
                    run_number += 1
                    runner.run(
                        run_turn(
                            query,
                            history,
                            conversation_id=conversation_id,
                            run_number=run_number,
                        )
                    )
    finally:
        artifact_store.close()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        raise SystemExit(130)

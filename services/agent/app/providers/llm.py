import json
from collections.abc import AsyncIterator
from typing import Any, cast

from openai import AsyncOpenAI, omit
from openai.types.responses import FunctionTool, FunctionToolParam, ResponseInputParam

from ..event import LLMEvent, RoundDone, StreamError, TextDelta, ToolCall
from ..settings import agent_settings


class LLMProvider:
    def __init__(self) -> None:
        self._client: AsyncOpenAI | None = None
        self._model: str = ""

    def setup(
        self,
        base_url: str = agent_settings.litellm_base_url,
        api_key: str = agent_settings.litellm_api_key.get_secret_value(),
        model: str = agent_settings.llm_model,
    ) -> None:
        self._client = AsyncOpenAI(base_url=base_url, api_key=api_key)
        self._model = model

    async def close(self) -> None:
        if self._client is not None:
            await self._client.close()
            self._client = None
            self._model = ""

    @property
    def client(self) -> AsyncOpenAI:
        if self._client is None:
            raise RuntimeError("LLMProvider is not initialized. Call setup() first.")
        return self._client

    @property
    def model(self) -> str:
        if not self._model:
            raise RuntimeError("LLMProvider is not initialized. Call setup() first.")
        return self._model

    async def stream(
        self,
        input: list[dict[str, Any]],
        tools: list[FunctionTool],
        max_output_tokens: int = agent_settings.llm_max_output_tokens,
    ) -> AsyncIterator[LLMEvent]:
        tool_definitions = [
            tool.model_dump(mode="json", exclude_unset=True) for tool in tools
        ]
        # MLflow expects a properties object even for tools without arguments.
        for tool in tool_definitions:
            if (parameters := tool.get("parameters")) is not None:
                parameters.setdefault("properties", {})

        stream = await self.client.responses.create(
            model=self.model,
            input=cast(ResponseInputParam, input),
            tools=cast(list[FunctionToolParam], tool_definitions),
            tool_choice=omit if tool_definitions else "none",
            max_output_tokens=max_output_tokens,
            stream=True,
        )

        terminal_event: RoundDone | StreamError | None = None
        async for event in stream:
            match event.type:
                case (
                    "response.reasoning_summary_text.delta"
                    | "response.reasoning_text.delta"
                ):
                    yield TextDelta(kind="thinking", text=event.delta)

                case "response.output_text.delta":
                    yield TextDelta(kind="answer", text=event.delta)

                case "response.completed":
                    for item in event.response.output:
                        if item.type == "function_call":
                            yield ToolCall(
                                name=item.name,
                                arguments=json.loads(item.arguments or "{}"),
                                call_id=item.call_id,
                                result=None,
                            )
                    terminal_event = RoundDone(
                        output=[
                            item.model_dump(exclude_unset=True)
                            for item in event.response.output
                        ],
                        usage=event.response.usage,
                    )

                case "response.incomplete":
                    details = event.response.incomplete_details
                    reason = details.reason if details and details.reason else "unknown"
                    message = f"Model response incomplete: {reason}"
                    if reason == "max_output_tokens":
                        message = f"Model reached the output token limit ({max_output_tokens})"
                    terminal_event = StreamError(
                        message=message, usage=event.response.usage
                    )

                case "response.failed":
                    error = event.response.error
                    terminal_event = StreamError(
                        message=error.message if error else "Model response failed",
                        usage=event.response.usage,
                    )

                case "error":
                    terminal_event = StreamError(message=event.message)

        # MLflow closes the LLM span when the SDK stream reaches EOF.
        if terminal_event is not None:
            yield terminal_event


llm_provider = LLMProvider()

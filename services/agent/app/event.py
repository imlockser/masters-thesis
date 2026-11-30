from typing import Any, Literal

from openai.types.responses import ResponseUsage
from pydantic import BaseModel


class TextDelta(BaseModel):
    kind: Literal["thinking", "answer"]
    text: str


class ToolCall[Result: str | None](BaseModel):
    kind: Literal["tool_call"] = "tool_call"
    name: str
    arguments: dict[str, Any]
    call_id: str
    result: Result


class RoundDone(BaseModel):
    kind: Literal["round_done"] = "round_done"
    output: list[dict[str, Any]]
    usage: ResponseUsage | None


class TokenUsage(BaseModel):
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    cached_tokens: int | None = 0

    def add(self, usage: ResponseUsage) -> None:
        self.input_tokens += usage.input_tokens
        self.output_tokens += usage.output_tokens
        self.total_tokens += usage.total_tokens

        details = usage.input_tokens_details
        if details is None or details.cached_tokens is None:
            self.cached_tokens = None
        elif self.cached_tokens is not None:
            self.cached_tokens += details.cached_tokens


class RunDone(BaseModel):
    kind: Literal["done"] = "done"
    output: list[dict[str, Any]]
    usage: TokenUsage | None
    rounds: int
    duration_sec: float

    @property
    def answer(self) -> str:
        messages: list[str] = []
        for item in reversed(self.output):
            # Tool results mark the end of earlier rounds in the flattened output.
            if item.get("type") == "function_call_output":
                break
            if item.get("type") != "message" or item.get("role") != "assistant":
                continue

            content = item.get("content")
            if not isinstance(content, list):
                continue
            text = "".join(
                part["text"]
                for part in content
                if isinstance(part, dict)
                and part.get("type") == "output_text"
                and isinstance(part.get("text"), str)
            )
            if text:
                messages.append(text)
        return "\n".join(reversed(messages))


class StreamError(BaseModel):
    kind: Literal["error"] = "error"
    message: str
    usage: ResponseUsage | None = None


class RunFailed(BaseModel):
    kind: Literal["failed"] = "failed"
    message: str
    rounds: int
    usage: TokenUsage | None
    usage_complete: bool


type LLMEvent = TextDelta | ToolCall[None] | RoundDone | StreamError
type AgentEvent = TextDelta | ToolCall[str] | RunDone | RunFailed

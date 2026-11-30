from collections.abc import Awaitable, Callable
from typing import Any, Literal

from fastmcp.client.client import CallToolResult
from openai.types.responses import FunctionTool
from pydantic import BaseModel, ConfigDict, Field

type ToolHandler = Callable[[dict[str, Any]], Awaitable[CallToolResult]]
type ArtifactKind = Literal["table", "chart", "unknown"]


class ArtifactInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["table"]


class ArtifactOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: ArtifactKind
    path: str | None = None


class ToolMeta(BaseModel):
    artifact_inputs: dict[str, ArtifactInput] = Field(default_factory=dict)
    artifact_output: ArtifactOutput | None = None


class ToolEntry(BaseModel):
    spec: FunctionTool
    callback: ToolHandler
    meta: ToolMeta | None = None

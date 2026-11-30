import json
from typing import Any, Literal, Self

from fastmcp.client.client import CallToolResult
from mcp.types import TextContent
from openai.types.responses import FunctionTool
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

type MarkType = Literal[
    "arc", "area", "bar", "boxplot", "line", "point", "rect", "rule", "tick"
]


class MarkOptions(BaseModel):
    model_config = ConfigDict(extra="allow")

    type: MarkType


class FieldEncoding(BaseModel):
    model_config = ConfigDict(extra="allow")

    field: str = Field(min_length=1)
    type: Literal["quantitative", "temporal", "ordinal", "nominal"] | None = None


class PlotEncoding(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra={"minProperties": 1})

    x: FieldEncoding | None = None
    x2: FieldEncoding | None = None
    xOffset: FieldEncoding | None = None
    y: FieldEncoding | None = None
    y2: FieldEncoding | None = None
    yOffset: FieldEncoding | None = None
    color: FieldEncoding | None = None
    opacity: FieldEncoding | None = None
    size: FieldEncoding | None = None
    shape: FieldEncoding | None = None
    detail: FieldEncoding | list[FieldEncoding] | None = None
    order: FieldEncoding | list[FieldEncoding] | None = None
    tooltip: FieldEncoding | list[FieldEncoding] | None = None
    theta: FieldEncoding | None = None
    radius: FieldEncoding | None = None
    text: FieldEncoding | None = None

    @model_validator(mode="after")
    def require_channel(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("encoding must define at least one channel")
        return self


class PlotSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mark: MarkType | MarkOptions
    encoding: PlotEncoding
    title: str | None = None


class PlotTableArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    artifact_ref: str = Field(pattern=r"^r[0-9]+_a[0-9]+$")
    spec: PlotSpec

    @model_validator(mode="before")
    @classmethod
    def normalize_spec(cls, arguments: Any) -> Any:
        if not isinstance(arguments, dict):
            return arguments

        spec = arguments.get("spec")
        if isinstance(spec, str):
            try:
                spec = json.loads(spec)
            except json.JSONDecodeError as error:
                raise ValueError("spec must contain a valid JSON object") from error

        if not isinstance(spec, dict):
            return arguments

        normalized = arguments.copy()
        if "title" in normalized and "title" not in spec:
            spec = spec.copy()
            spec["title"] = normalized.pop("title")
        normalized["spec"] = spec
        return normalized


PLOT_TABLE = FunctionTool(
    type="function",
    name="plot_table",
    description=(
        "Prepare a Vega-Lite chart from an artifact labeled Artifact type: table. "
        "Use its exact Artifact reference and listed columns. Pass spec as a JSON "
        "object containing mark, encoding, and an optional title. Use one field "
        "definition per axis. To chart multiple columns as separate measures, "
        "call this tool once per measure. "
        "The result is a saved chart specification that references the source table."
    ),
    parameters=PlotTableArgs.model_json_schema(),
)


async def plot_table(arguments: dict[str, Any]) -> CallToolResult:
    try:
        args = PlotTableArgs.model_validate(arguments)
    except ValidationError as error:
        return CallToolResult(
            content=[
                TextContent(type="text", text=f"Invalid plot_table arguments: {error}")
            ],
            structured_content=None,
            meta=None,
            is_error=True,
        )

    return CallToolResult(
        content=[TextContent(type="text", text="Chart specification prepared.")],
        structured_content=args.model_dump(mode="json", exclude_unset=True),
        meta=None,
    )

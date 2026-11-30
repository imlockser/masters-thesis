import json
import re
from copy import deepcopy
from typing import Any

import mlflow
from mcp.types import Tool
from mlflow.entities import LiveSpan, SpanStatusCode, SpanType
from openai.types.responses import FunctionTool
from pydantic import BaseModel, ValidationError

from ..providers.mcp_client import MCPClient, mcp_client
from ..tools import LOCAL_TOOLS
from ..tools.types import ArtifactKind, ToolEntry, ToolMeta
from .artifacts import Artifacts

ARTIFACT_REF_PATTERN = r"^r[0-9]+_a[0-9]+$"
SPAN_TEXT_LIMIT = 512


class _ArtifactBinding(BaseModel):
    parameter: str
    kind: ArtifactKind
    required: bool


def _tool_error(message: str, span: LiveSpan) -> str:
    span.set_status(SpanStatusCode.ERROR)
    span.set_outputs({"error": message[:SPAN_TEXT_LIMIT]})
    return f"Tool error: {message}"


def _is_artifact_copy(text: str, payloads: list[Any]) -> bool:
    try:
        value = json.loads(text)
    except json.JSONDecodeError:
        return False
    return any(payload is not None and value == payload for payload in payloads)


def _table_metadata(artifact: dict[str, Any]) -> tuple[list[str], int] | None:
    schema = artifact.get("schema")
    if not isinstance(schema, dict):
        return None

    fields = schema.get("fields")
    rows = artifact.get("data")
    if not isinstance(fields, list) or not fields or not isinstance(rows, list):
        return None

    columns = []
    names: set[str] = set()
    for field in fields:
        if not isinstance(field, dict):
            return None
        name = field.get("name")
        column_type = field.get("type")
        if (
            not isinstance(name, str)
            or not name
            or name in names
            or not isinstance(column_type, str)
            or not column_type
        ):
            return None
        names.add(name)
        columns.append(f"{name} ({column_type})")
    if any(not isinstance(row, dict) or row.keys() != names for row in rows):
        return None
    return columns, len(rows)


def _tool_span_inputs(
    arguments: dict[str, Any], bindings: dict[str, _ArtifactBinding]
) -> dict[str, Any]:
    inputs = arguments.copy()
    for binding in bindings.values():
        parameter = binding.parameter
        if binding.kind != "table" or parameter not in arguments:
            continue

        inline = arguments[parameter]
        if isinstance(inline, str):
            try:
                inline = json.loads(inline)
            except ValueError:
                inline = None

        summary: dict[str, Any] = {"kind": "table"}
        if (
            isinstance(inline, dict)
            and (metadata := _table_metadata(inline)) is not None
        ):
            columns, row_count = metadata
            summary.update(columns=columns, row_count=row_count)
        inputs[parameter] = summary

    return inputs


def _mcp_meta(tool: Tool) -> ToolMeta | None:
    if tool.meta is None or not {"artifact_inputs", "artifact_output"}.intersection(
        tool.meta
    ):
        return None
    try:
        return ToolMeta.model_validate(tool.meta)
    except ValidationError as error:
        raise ValueError(
            f"Invalid artifact metadata for MCP tool {tool.name!r}: {error}"
        ) from error


def _prepare_bindings(
    entry: ToolEntry,
) -> tuple[FunctionTool, dict[str, _ArtifactBinding]]:
    if entry.meta is None or not entry.meta.artifact_inputs:
        return entry.spec, {}

    inputs = entry.meta.artifact_inputs
    parameters: dict[str, Any] = deepcopy(entry.spec.parameters or {})
    properties = parameters.get("properties", {})
    required = parameters.get("required", [])
    existing_rules = parameters.get("allOf", [])
    if (
        not isinstance(properties, dict)
        or not isinstance(required, list)
        or not isinstance(existing_rules, list)
    ):
        raise TypeError(f"Tool {entry.spec.name!r} has an invalid parameter schema.")

    used_names = set(properties)
    preferred_names = {f"{name}_ref" for name in inputs}
    bindings: dict[str, _ArtifactBinding] = {}
    rules: list[dict[str, Any]] = []

    for name, binding in sorted(inputs.items()):
        if name not in properties:
            raise ValueError(
                f"Tool {entry.spec.name!r} has no parameter {name!r} to bind."
            )

        ref_name = f"{name}_ref"
        if ref_name in used_names:
            suffix = 2
            ref_name = f"{name}_{suffix}_ref"
            while ref_name in used_names or ref_name in preferred_names:
                suffix += 1
                ref_name = f"{name}_{suffix}_ref"
        used_names.add(ref_name)
        is_required = name in required
        bindings[ref_name] = _ArtifactBinding(
            parameter=name, kind=binding.kind, required=is_required
        )
        properties[ref_name] = {
            "type": "string",
            "pattern": ARTIFACT_REF_PATTERN,
            "description": f"Reference to a saved {binding.kind} artifact to use as '{name}'.",
        }
        choices: list[dict[str, Any]] = [{"required": [name]}, {"required": [ref_name]}]
        if not is_required:
            choices.append({"not": {"anyOf": choices.copy()}})
        rules.append({"oneOf": choices})

    parameters["required"] = [name for name in required if name not in inputs]
    parameters["allOf"] = [*existing_rules, *rules]
    return entry.spec.model_copy(update={"parameters": parameters}), bindings


async def _bind_arguments(
    arguments: dict[str, Any],
    bindings: dict[str, _ArtifactBinding],
    artifacts: Artifacts,
) -> dict[str, Any]:
    if not bindings:
        return arguments

    resolved = arguments.copy()
    for ref_name, binding in bindings.items():
        parameter = binding.parameter
        has_value = parameter in arguments
        has_ref = ref_name in arguments
        if (has_value and has_ref) or (binding.required and not (has_value or has_ref)):
            raise ValueError(f"Pass exactly one of {parameter!r} and {ref_name!r}.")
        if not has_ref:
            continue

        ref = resolved.pop(ref_name)
        if not isinstance(ref, str) or not re.fullmatch(ARTIFACT_REF_PATTERN, ref):
            raise ValueError(f"{ref_name!r} must be a valid artifact reference.")
        try:
            artifact = await artifacts.get(ref)
        except KeyError as error:
            raise ValueError(f"Artifact {ref!r} was not found.") from error
        except (OSError, ValidationError) as error:
            raise ValueError(f"Could not read artifact {ref!r}.") from error
        if artifact.kind != binding.kind:
            raise ValueError(
                f"Artifact {ref!r} has kind {artifact.kind!r}, expected {binding.kind!r}."
            )
        value = artifact.get_data()
        if binding.kind == "table" and _table_metadata(value) is None:
            raise ValueError(f"Artifact {ref!r} contains invalid table data.")
        resolved[parameter] = value

    return resolved


class Capabilities:
    def __init__(self, mcp_tools: list[Tool], mcp: MCPClient = mcp_client) -> None:
        self._tools = LOCAL_TOOLS.copy()
        for tool in mcp_tools:
            if tool.name in self._tools:
                raise ValueError(f"Duplicate tool name: {tool.name!r}")
            self._tools[tool.name] = ToolEntry(
                spec=FunctionTool(
                    type="function",
                    name=tool.name,
                    description=tool.description or "",
                    parameters=tool.input_schema,
                ),
                callback=lambda arguments, tool_name=tool.name: mcp.call_tool(
                    tool_name, arguments
                ),
                meta=_mcp_meta(tool),
            )
        self._specs: list[FunctionTool] = []
        self._bindings: dict[str, dict[str, _ArtifactBinding]] = {}
        for name, entry in self._tools.items():
            spec, bindings = _prepare_bindings(entry)
            self._specs.append(spec)
            self._bindings[name] = bindings

    @property
    def tools(self) -> list[FunctionTool]:
        return self._specs.copy()

    async def call_tool(
        self, tool_name: str, arguments: dict[str, Any], artifacts: Artifacts
    ) -> str:
        with mlflow.start_span(name=tool_name, span_type=SpanType.TOOL) as span:
            entry = self._tools.get(tool_name)
            if entry is None:
                span.set_inputs({"argument_names": list(arguments)})
                return _tool_error(
                    f"Unknown tool: {tool_name!r}. Use an available tool name.", span
                )

            bindings = self._bindings[tool_name]
            span.set_inputs(_tool_span_inputs(arguments, bindings))
            try:
                bound_arguments = await _bind_arguments(arguments, bindings, artifacts)
            except (TypeError, ValueError) as error:
                return _tool_error(str(error), span)

            result = await entry.callback(bound_arguments)
            text_blocks = [
                block.text for block in result.content if block.type == "text"
            ]
            text = "\n".join(text_blocks)

            if result.is_error:
                return _tool_error(
                    text.strip() or "The tool failed without an error message.", span
                )

            payload = result.structured_content
            if payload is None:
                span.set_outputs({"result": text[:SPAN_TEXT_LIMIT]})
                return text

            output = entry.meta.artifact_output if entry.meta is not None else None
            kind = output.kind if output is not None else "unknown"
            path = output.path if output is not None else None
            try:
                artifact_ref, artifact = await artifacts.publish(
                    payload, kind=kind, path=path
                )
                data = artifact.get_data()
            except OSError:
                return _tool_error("Could not store the tool artifact.", span)
            except TypeError, ValueError:
                return _tool_error(f"The tool returned invalid {kind} data.", span)

            preview = "\n".join(
                block
                for block in text_blocks
                if not _is_artifact_copy(block, [payload, data, result.data])
            )
            span_output: dict[str, Any] = {
                "artifact_ref": artifact_ref,
                "artifact_kind": artifact.kind,
            }
            if artifact.kind == "chart" and isinstance(
                source_ref := data.get("artifact_ref"), str
            ):
                span_output["source_ref"] = source_ref
            if artifact.kind != "table":
                if preview.strip():
                    span_output["result"] = preview[:SPAN_TEXT_LIMIT]
                span.set_outputs(span_output)
                return preview

            metadata = _table_metadata(data)
            if metadata is None:
                return _tool_error("The tool returned invalid table data.", span)

            columns, row_count = metadata
            span_output.update(row_count=row_count, column_count=len(columns))
            if preview.strip() and len(preview) <= SPAN_TEXT_LIMIT:
                span_output["result"] = preview
            span.set_outputs(span_output)
            lines = [
                f"Artifact reference: {artifact_ref}",
                "Artifact type: table",
                f"Row count: {row_count}",
                "Columns: " + ", ".join(columns),
            ]
            if preview.strip():
                lines.extend(("", preview))

            return "\n".join(lines)

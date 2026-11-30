from typing import Any

from pydantic import BaseModel

TABLE_ARTIFACT_META = {"artifact_output": {"kind": "table", "path": "/table"}}


def table_output_schema(model: type[BaseModel]) -> dict[str, Any]:
    schema = model.model_json_schema(mode="serialization")
    schema["properties"]["table"] = {
        "type": "object",
        "required": ["schema", "data"],
        "properties": {
            "schema": {"type": "object"},
            "data": {"type": "array", "items": {"type": "object"}},
        },
    }
    schema["required"].append("table")
    return schema


def with_table(
    result: BaseModel, columns: list[tuple[str, str]], rows: list[dict[str, Any]]
) -> dict[str, Any]:
    fields = []
    for name, kind in columns:
        field = {"name": name, "type": kind}
        if kind == "datetime":
            field["tz"] = "UTC"
        fields.append(field)
    return {
        **result.model_dump(mode="json"),
        "table": {"schema": {"fields": fields}, "data": rows},
    }

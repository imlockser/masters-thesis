import json
from io import StringIO
from operator import eq, ge, gt, le, lt
from typing import Annotated, Any, Literal, NotRequired, Self, TypedDict, cast

import pandas as pd
from fastmcp.client.client import CallToolResult
from mcp.types import TextContent
from openai.types.responses import FunctionTool
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
    with_config,
)

PREVIEW_BYTES = 16 * 1024
ERROR_BYTES = 2048
COMPARISONS = {"eq": eq, "gt": gt, "gte": ge, "lt": lt, "lte": le}
NULLABLE_DTYPES = {"integer": "Int64", "boolean": "boolean"}

type ColumnName = Annotated[str, Field(min_length=1)]
type Scalar = str | bool | int | float | None


@with_config(ConfigDict(extra="allow"))
class TableField(TypedDict):
    name: ColumnName
    type: Literal["string", "integer", "number", "boolean", "datetime", "any"]
    extDtype: NotRequired[str]
    tz: NotRequired[
        Annotated[
            str, Field(description="Timezone for aware datetime values, e.g. UTC.")
        ]
    ]


@with_config(ConfigDict(extra="allow"))
class TableSchema(TypedDict):
    fields: Annotated[list[TableField], Field(min_length=1)]
    primaryKey: NotRequired[list[str]]


class TableInput(TypedDict):
    schema: TableSchema
    data: list[dict[str, Any]]


class TableFilter(BaseModel):
    model_config = ConfigDict(extra="forbid")

    column: ColumnName
    op: Literal["eq", "gt", "gte", "lt", "lte", "in"]
    value: Scalar | list[Scalar] = Field(
        description=(
            "Use an array for in and a single value for other operators. "
            "Use ISO 8601 strings for datetime columns. Use null with eq or in "
            "to match missing values."
        )
    )

    @model_validator(mode="after")
    def validate_value(self) -> Self:
        if (self.op == "in") != isinstance(self.value, list):
            raise ValueError("Use an array with in and a scalar with other operators.")
        if self.value is None and self.op != "eq":
            raise ValueError("Use eq or in to match missing values.")
        return self


class TableAggregation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    column: ColumnName
    op: Literal["sum", "mean", "median", "min", "max", "count"] = Field(
        description="count counts non-missing values in the selected column."
    )
    alias: ColumnName = Field(description="Name of the result column.")


class TableSort(BaseModel):
    model_config = ConfigDict(extra="forbid")

    column: ColumnName
    direction: Literal["asc", "desc"] = "asc"


class QueryTableArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    table: TableInput = Field(
        description=(
            "Pass a complete pandas table as a JSON object. Put column names and types "
            "in schema.fields and rows in data. Each row is an object keyed by "
            "the column names. Omit primaryKey. Use ISO 8601 strings for datetime "
            'values. For UTC timestamps, set "type": "datetime" and "tz": "UTC" '
            "in the field definition."
        )
    )
    filters: list[TableFilter] = Field(
        default_factory=list, description="Apply all filters before aggregation."
    )
    group_by: list[ColumnName] = Field(
        default_factory=list, description="Columns to group by when aggregating."
    )
    aggregations: list[TableAggregation] = Field(
        default_factory=list,
        description="Summarize each group or the entire table as one row.",
    )
    sort: list[TableSort] = Field(
        default_factory=list, description="Sort by result columns in the given order."
    )
    columns: Annotated[list[ColumnName], Field(min_length=1)] | None = Field(
        default=None, description="Select and order the columns in the result."
    )
    offset: int = Field(
        default=0, strict=True, ge=0, description="Skip this many rows after sorting."
    )
    limit: int = Field(
        default=1000,
        strict=True,
        ge=1,
        le=1000,
        description="Keep at most this many result rows after the offset.",
    )
    preview_rows: int = Field(
        default=10,
        strict=True,
        ge=1,
        le=50,
        description="Preview up to this many result rows within 16 KiB.",
    )
    save_artifact: bool = Field(
        default=False,
        strict=True,
        description="Save the result as a table artifact for plotting or further queries.",
    )

    @field_validator("table", mode="before")
    @classmethod
    def parse_table(cls, value: Any) -> Any:
        if isinstance(value, str):
            try:
                return json.loads(value)
            except json.JSONDecodeError as error:
                raise ValueError("table must be a valid JSON object.") from error
        return value

    @model_validator(mode="after")
    def validate_operations(self) -> Self:
        if self.group_by and not self.aggregations:
            raise ValueError("group_by requires at least one aggregation.")

        aliases = [aggregation.alias for aggregation in self.aggregations]
        output_columns = [*self.group_by, *aliases]
        if len(output_columns) != len(set(output_columns)):
            raise ValueError("Group columns and aggregation aliases must be unique.")
        if self.columns is not None and len(self.columns) != len(set(self.columns)):
            raise ValueError("Selected columns must be unique.")
        return self


QUERY_TABLE = FunctionTool(
    type="function",
    name="query_table",
    description=(
        "Filter, aggregate, sort, or select columns from a table.\n"
        "Provide exactly one of table_ref for a saved table or table for an inline table.\n"
        "Use aggregations to compute statistics such as totals and averages, "
        "and the TSV preview to inspect individual rows.\n"
        "Set save_artifact to true to reuse the result in plot_table or a later "
        "query_table call."
    ),
    parameters=QueryTableArgs.model_json_schema(),
)


def _read_table(table: TableInput) -> pd.DataFrame:
    names = [field["name"] for field in table["schema"]["fields"]]
    columns = set(names)
    if len(columns) != len(names):
        raise ValueError("Table column names must be unique.")
    nullable_columns: set[str] = set()
    for index, row in enumerate(table["data"], start=1):
        if row.keys() != columns:
            raise ValueError(f"Table row {index} must match the declared columns.")
        nullable_columns.update(name for name, value in row.items() if value is None)

    # Keep primary-key fields available as query columns.
    schema = table["schema"].copy()
    schema.pop("primaryKey", None)
    schema["fields"] = [
        {**field, "extDtype": NULLABLE_DTYPES[field["type"]]}
        if field["type"] in NULLABLE_DTYPES
        and field["name"] in nullable_columns
        and "extDtype" not in field
        else field
        for field in schema["fields"]
    ]
    payload = {"schema": schema, "data": table["data"]}
    try:
        return pd.read_json(
            StringIO(json.dumps(payload, allow_nan=False)), orient="table"
        )
    except (ValueError, TypeError, KeyError, OverflowError) as error:
        raise ValueError(
            "Table data does not match its declared column types."
        ) from error


def _require_columns(frame: pd.DataFrame, columns: list[str]) -> None:
    missing = dict.fromkeys(column for column in columns if column not in frame.columns)
    if missing:
        raise ValueError(f"Unknown columns: {', '.join(missing)}.")


def _filter_operand(series: pd.Series, value: Scalar) -> Scalar | pd.Timestamp:
    if value is None or not pd.api.types.is_datetime64_any_dtype(series.dtype):
        return value
    if not isinstance(value, str):
        raise TypeError("Datetime filters require ISO 8601 strings.")

    timestamp = pd.Timestamp(value)
    if not isinstance(timestamp, pd.Timestamp):
        raise TypeError("Datetime filters require ISO 8601 strings.")
    if isinstance(series.dtype, pd.DatetimeTZDtype) and timestamp.tzinfo is None:
        return cast(pd.Timestamp, timestamp.tz_localize(series.dtype.tz))
    return timestamp


def _filter_mask(series: pd.Series, clause: TableFilter) -> pd.Series:
    if isinstance(clause.value, list):
        values = [_filter_operand(series, value) for value in clause.value]
        matches = series.isin(values)
        return matches | series.isna() if None in values else matches
    if clause.value is None:
        return series.isna()
    return COMPARISONS[clause.op](series, _filter_operand(series, clause.value))


def _aggregate(frame: pd.DataFrame, args: QueryTableArgs) -> pd.DataFrame:
    for aggregation in args.aggregations:
        if aggregation.op in {
            "sum",
            "mean",
            "median",
        } and not pd.api.types.is_numeric_dtype(frame[aggregation.column]):
            raise ValueError(f"{aggregation.op} requires a numeric column.")

    if args.group_by:
        # Some output names are also keyword parameters of pandas agg().
        named = {
            str(index): (aggregation.column, aggregation.op)
            for index, aggregation in enumerate(args.aggregations)
        }
        aliases = [aggregation.alias for aggregation in args.aggregations]
        grouped = frame.groupby(args.group_by, sort=False, dropna=False, observed=True)
        return grouped.agg(**named).set_axis(aliases, axis="columns").reset_index()

    return pd.DataFrame(
        [
            {
                aggregation.alias: frame[aggregation.column].agg(aggregation.op)
                for aggregation in args.aggregations
            }
        ]
    )


def _execute(args: QueryTableArgs) -> pd.DataFrame:
    frame = _read_table(args.table)
    _require_columns(
        frame,
        [
            *(clause.column for clause in args.filters),
            *args.group_by,
            *(aggregation.column for aggregation in args.aggregations),
        ],
    )
    for clause in args.filters:
        series = cast(pd.Series, frame[clause.column])
        frame = frame.loc[_filter_mask(series, clause).fillna(False)]

    if args.aggregations:
        frame = _aggregate(frame, args)

    sort_columns = [key.column for key in args.sort]
    _require_columns(frame, [*sort_columns, *(args.columns or [])])
    if sort_columns:
        frame = frame.sort_values(
            sort_columns, ascending=[key.direction == "asc" for key in args.sort]
        )
    if args.columns is not None:
        frame = frame.loc[:, args.columns]
    return frame.iloc[args.offset : args.offset + args.limit]


def _format_preview(frame: pd.DataFrame, preview_rows: int) -> str:
    row_count = len(frame)
    for count in range(min(preview_rows, row_count), 0, -1):
        table = frame.head(count).to_csv(sep="\t", index=False, na_rep="null")
        text = f"Preview of {count} of {row_count} result rows (TSV).\n{table}"
        if len(text.encode("utf-8")) <= PREVIEW_BYTES:
            return text

    text = f"Preview of 0 of {row_count} result rows."
    if row_count:
        text += " A complete row exceeds the preview budget. Select fewer columns."
    return text


async def query_table(arguments: dict[str, Any]) -> CallToolResult:
    try:
        args = QueryTableArgs.model_validate(arguments)
        frame = _execute(args)
        preview = _format_preview(frame, args.preview_rows)
        artifact = None
        if args.save_artifact:
            table_json = cast(
                str,
                frame.to_json(
                    orient="table", index=False, date_format="iso", double_precision=15
                ),
            )
            artifact = json.loads(table_json)
    except (ValueError, TypeError, OverflowError) as error:
        message = f"Invalid query_table arguments: {error}"
        return CallToolResult(
            content=[
                TextContent(
                    type="text",
                    text=message.encode()[:ERROR_BYTES].decode(errors="ignore"),
                )
            ],
            structured_content=None,
            meta=None,
            is_error=True,
        )

    return CallToolResult(
        content=[TextContent(type="text", text=preview)],
        structured_content=artifact,
        meta=None,
    )

from datetime import UTC, date, datetime, timedelta
from math import fsum
from typing import Annotated, Literal

import httpx
from fastmcp.tools import ToolResult
from pydantic import AwareDatetime, BaseModel, Field, ValidationError

from ..mcp import mcp
from ..providers.energy_charts import energy_charts_provider
from .table_artifact import TABLE_ARTIFACT_META, table_output_schema, with_table

type ReportingArea = Literal[
    "eu",
    "at",
    "ba",
    "be",
    "bg",
    "ch",
    "cy",
    "cz",
    "de",
    "dk",
    "ee",
    "es",
    "fi",
    "fr",
    "ge",
    "gr",
    "hr",
    "hu",
    "ie",
    "it",
    "lt",
    "lu",
    "lv",
    "md",
    "me",
    "mk",
    "nl",
    "no",
    "pl",
    "pt",
    "ro",
    "rs",
    "se",
    "si",
    "sk",
    "ua",
    "uk",
    "xk",
]


class SolarPeriod(BaseModel):
    area: str
    start: date
    unit: str


@mcp.tool(
    output_schema=table_output_schema(SolarPeriod),
    meta=TABLE_ARTIFACT_META,
    annotations={"readOnlyHint": True},
)
async def get_european_solar_generation(
    start_time: AwareDatetime, end_time: AwareDatetime, country: ReportingArea = "eu"
) -> ToolResult:
    """Read reported public grid solar generation for a European country or the EU aggregate.

    Choose ISO 8601 timestamps with offsets, start inclusive, end exclusive and at
    most seven days. Use full UTC hours for compatibility across reporting areas.
    Only use past periods. Reported data can lag. The EU aggregate excludes non-EU
    countries. Each table row contains interval-average MW and interval MWh.
    """
    try:
        result = await energy_charts_provider.solar_generation(
            country, start_time, end_time
        )
    except (ValidationError, ValueError) as error:
        return ToolResult(
            content=f"European generation unavailable: {error}", is_error=True
        )
    if not any(series.id == "solar" for series in result.series):
        return ToolResult(
            content="This area has no reported solar series for this period.",
            is_error=True,
        )

    rows = []
    interval_hours = result.interval_minutes / 60
    for row in result.data:
        power = row.values["solar"]
        rows.append(
            {
                "timestamp": row.timestamp.astimezone(UTC).isoformat(),
                "generation_mw": power,
                "energy_mwh": power * interval_hours if power is not None else None,
            }
        )
    energies = [row["energy_mwh"] for row in rows if row["energy_mwh"] is not None]
    summary = (
        f"Total interval energy: {fsum(energies):,.2f} MWh."
        if len(energies) == len(rows)
        else f"Data is incomplete ({len(energies)}/{len(rows)} intervals present)."
    )
    columns = [
        ("timestamp", "datetime"),
        ("generation_mw", "number"),
        ("energy_mwh", "number"),
    ]
    context = SolarPeriod(
        area=country, start=start_time.astimezone(UTC).date(), unit="MW"
    )
    return ToolResult(
        content=f"Fraunhofer ISE Energy-Charts · {country.upper()} · {result.interval_minutes}-minute intervals. {summary}",
        structured_content=with_table(context, columns, rows),
    )


class HourlyIrradiance(BaseModel):
    time: list[datetime]
    shortwave_radiation: list[float | None]


@mcp.tool(
    output_schema=table_output_schema(SolarPeriod),
    meta=TABLE_ARTIFACT_META,
    annotations={"readOnlyHint": True},
)
async def forecast_solar_irradiance(
    latitude: Annotated[float, Field(ge=34, le=72)],
    longitude: Annotated[float, Field(ge=-32, le=50)],
    utc_day: date,
) -> ToolResult:
    """Forecast hourly horizontal irradiance for European coordinates on one UTC day.

    Select today or up to six days ahead. Values are hourly averages in W/m².
    Irradiance describes sunshine on a horizontal surface, not electrical generation.
    """
    today = datetime.now(UTC).date()
    if not today <= utc_day <= today + timedelta(days=6):
        return ToolResult(
            content="Choose a UTC day between today and six days ahead.", is_error=True
        )

    params = {
        "latitude": latitude,
        "longitude": longitude,
        "hourly": "shortwave_radiation",
        "timezone": "GMT",
        "start_date": utc_day.isoformat(),
        "end_date": (utc_day + timedelta(days=1)).isoformat(),
    }
    try:
        async with httpx.AsyncClient(timeout=8) as client:
            response = await client.get(
                "https://api.open-meteo.com/v1/forecast", params=params
            )
            response.raise_for_status()
            hourly = HourlyIrradiance.model_validate(response.json()["hourly"])
        rows = [
            {
                "timestamp": start.replace(tzinfo=UTC).isoformat(),
                "irradiance_w_m2": value,
            }
            for end, value in zip(hourly.time, hourly.shortwave_radiation, strict=True)
            if (start := end - timedelta(hours=1)).date() == utc_day
        ]
        if len(rows) != 24:
            raise ValueError("Incomplete hourly forecast")
    except httpx.HTTPError, ValueError, KeyError, TypeError:
        return ToolResult(
            content="Open-Meteo irradiance forecast is temporarily unavailable.",
            is_error=True,
        )

    values = [
        row["irradiance_w_m2"] for row in rows if row["irradiance_w_m2"] is not None
    ]
    summary = (
        f"Daily irradiation: {fsum(values) / 1000:.2f} kWh/m²."
        if len(values) == 24
        else "Hourly coverage is incomplete."
    )
    context = SolarPeriod(
        area=f"{latitude:.2f}, {longitude:.2f}", start=utc_day, unit="W/m²"
    )
    return ToolResult(
        content=f"Open-Meteo · {utc_day} UTC · {context.area}. {summary}",
        structured_content=with_table(
            context, [("timestamp", "datetime"), ("irradiance_w_m2", "number")], rows
        ),
    )

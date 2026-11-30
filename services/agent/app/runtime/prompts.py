from datetime import UTC, datetime
from typing import Any

from mlflow.genai import load_prompt

from ..settings import agent_settings


def _render_prompt(name: str, **kwargs: Any) -> str:
    prompt = load_prompt(f"prompts:/{name}@{agent_settings.mlflow_prompt_alias}")
    rendered = prompt.format(**kwargs)
    if not isinstance(rendered, str):
        raise TypeError(f"Prompt {name!r} must render to text.")
    return rendered.strip()


def build_system_prompt(chart_refs: list[str], final_round: bool = False) -> str:
    general_rules = _render_prompt(
        "general-rules",
        current_datetime=datetime.now(UTC).isoformat(timespec="seconds"),
    )

    chart_rendering = (
        _render_prompt("chart-rendering", chart_refs=chart_refs) if chart_refs else ""
    )

    prompt = _render_prompt(
        "system-template",
        general_rules=general_rules,
        chart_rendering=chart_rendering,
    )

    if final_round:
        prompt += (
            "\n\nThis is the final round. Give your final answer using the information "
            "already available. Incorporate any relevant charts that were already "
            "created and state what you could not verify."
        )
    return prompt

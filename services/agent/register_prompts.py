import json
from pathlib import Path

import mlflow
from mlflow.exceptions import MlflowException
from mlflow.genai import load_prompt, register_prompt, set_prompt_alias

from .app.settings import agent_settings


def main() -> None:
    mlflow.set_tracking_uri(agent_settings.mlflow_tracking_uri)
    alias = agent_settings.mlflow_prompt_alias
    templates: dict[str, str] = json.loads(
        Path(__file__).with_name("prompts.json").read_text(encoding="utf-8")
    )
    for name, template in templates.items():
        try:
            current = load_prompt(f"prompts:/{name}@{alias}")
        except MlflowException as error:
            if error.error_code != "RESOURCE_DOES_NOT_EXIST":
                raise
        else:
            if current.template == template:
                continue
        prompt = register_prompt(name, template)
        set_prompt_alias(name, alias, prompt.version)


if __name__ == "__main__":
    main()

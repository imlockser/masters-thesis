from pathlib import Path
from typing import Annotated
from urllib.parse import quote

from pydantic import Field, PositiveInt, SecretStr
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
)

ENV_DIRECTORY = Path(__file__).resolve().parents[3] / "env"


class AgentSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=ENV_DIRECTORY / "agent.env", env_file_encoding="utf-8"
    )

    dbos_app_name: str
    queue_name: str
    queue_concurrency: PositiveInt

    postgres_db: str
    postgres_user: str
    postgres_password: SecretStr
    postgres_host: str
    postgres_port: PositiveInt

    aws_access_key_id: str
    aws_secret_access_key: SecretStr
    s3_bucket: str
    s3_endpoint_url: str

    litellm_base_url: str
    litellm_api_key: SecretStr
    llm_model: str
    max_rounds: PositiveInt
    llm_max_output_tokens: Annotated[int, Field(ge=16)]

    mcp_server_url: str
    backend_rpc_url: str
    worker_callback_key: SecretStr

    mlflow_tracking_uri: str
    mlflow_cli_experiment: str
    mlflow_dbos_experiment: str
    mlflow_prompt_alias: str

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        return init_settings, dotenv_settings

    @property
    def system_database_url(self) -> str:
        user = quote(self.postgres_user, safe="")
        password = quote(self.postgres_password.get_secret_value(), safe="")
        database = quote(self.postgres_db, safe="")
        return (
            f"postgresql://{user}:{password}"
            f"@{self.postgres_host}:{self.postgres_port}/{database}"
        )


agent_settings = AgentSettings.model_validate({})

import asyncio
import json
from typing import Any

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from ..settings import agent_settings


def artifact_key(conversation_id: str, artifact_ref: str) -> str:
    return f"conversations/{conversation_id}/artifacts/{artifact_ref}.json"


class ArtifactStore:
    def __init__(self) -> None:
        self._client: Any = None
        self._bucket = ""

    def setup(
        self,
        endpoint_url: str = agent_settings.s3_endpoint_url,
        aws_access_key_id: str = agent_settings.aws_access_key_id,
        aws_secret_access_key: str = agent_settings.aws_secret_access_key.get_secret_value(),
        bucket: str = agent_settings.s3_bucket,
    ) -> None:
        if self._client is None:
            self._client = boto3.client(
                "s3",
                endpoint_url=endpoint_url,
                aws_access_key_id=aws_access_key_id,
                aws_secret_access_key=aws_secret_access_key,
                region_name="us-east-1",
                config=Config(s3={"addressing_style": "path"}),
            )
            self._bucket = bucket

    def close(self) -> None:
        if self._client is not None:
            self._client.close()
            self._client = None

    @property
    def client(self) -> Any:
        if self._client is None:
            raise RuntimeError("ArtifactStore is not initialized. Call setup() first.")
        return self._client

    @property
    def bucket(self) -> str:
        if not self._bucket:
            raise RuntimeError("ArtifactStore is not initialized. Call setup() first.")
        return self._bucket

    async def put(self, key: str, artifact: dict[str, Any]) -> None:
        try:
            await asyncio.to_thread(
                self.client.put_object,
                Bucket=self.bucket,
                Key=key,
                Body=json.dumps(artifact, ensure_ascii=False).encode("utf-8"),
                ContentType="application/json",
                IfNoneMatch="*",
            )
        except ClientError as error:
            if error.response["Error"]["Code"] in ("PreconditionFailed", "412"):
                raise FileExistsError(key) from error
            raise

    async def get(self, key: str) -> dict[str, Any]:
        return await asyncio.to_thread(self._get, key)

    def _get(self, key: str) -> dict[str, Any]:
        try:
            response = self.client.get_object(Bucket=self._bucket, Key=key)
        except ClientError as error:
            if error.response["Error"]["Code"] in ("NoSuchKey", "NotFound", "404"):
                raise KeyError(key) from error
            raise
        body = response["Body"]
        try:
            return json.load(body)
        finally:
            body.close()


artifact_store = ArtifactStore()

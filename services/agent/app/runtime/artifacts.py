import json
import re
from typing import Any

from pydantic import BaseModel

from ..providers.artifact_store import ArtifactStore, artifact_key, artifact_store
from ..tools.types import ArtifactKind

type ArtifactState = tuple[int, list[str]]


class Artifact(BaseModel):
    kind: ArtifactKind
    data: dict[str, Any]
    path: str | None = None

    def get_data(self) -> dict[str, Any]:
        if not self.path:
            return self.data
        if not self.path.startswith("/") or re.search(r"~(?![01])", self.path):
            raise ValueError("Artifact path must be a valid JSON Pointer.")

        value: Any = self.data
        for token in self.path[1:].split("/"):
            key = token.replace("~1", "/").replace("~0", "~")
            try:
                if isinstance(value, dict):
                    value = value[key]
                elif isinstance(value, list) and re.fullmatch(r"0|[1-9][0-9]*", key):
                    value = value[int(key)]
                else:
                    raise ValueError("Artifact path was not found in the data.")
            except (KeyError, IndexError) as error:
                raise ValueError("Artifact path was not found in the data.") from error

        if not isinstance(value, dict):
            raise TypeError("Artifact path must select a JSON object.")
        return value


class Artifacts:
    def __init__(
        self,
        conversation_id: str,
        run_number: int,
        store: ArtifactStore = artifact_store,
    ) -> None:
        self._store = store
        self._conversation_id = conversation_id
        self._run_number = run_number
        self._next_artifact_number = 1
        self.items: dict[str, Artifact] = {}
        self.chart_refs: list[str] = []

    def _key(self, artifact_ref: str) -> str:
        return artifact_key(self._conversation_id, artifact_ref)

    async def publish(
        self,
        data: dict[str, Any],
        kind: ArtifactKind = "unknown",
        path: str | None = None,
    ) -> tuple[str, Artifact]:
        entry = Artifact(kind=kind, data=data, path=path)

        artifact_ref = f"r{self._run_number}_a{self._next_artifact_number}"
        self._next_artifact_number += 1
        key = self._key(artifact_ref)

        payload = entry.model_dump(mode="json")
        try:
            await self._store.put(key, payload)
        except FileExistsError as conflict:
            try:
                existing = Artifact.model_validate(await self._store.get(key))
            except KeyError as error:
                raise conflict from error

            existing_json = json.dumps(existing.model_dump(mode="json"), sort_keys=True)
            if existing_json != json.dumps(payload, sort_keys=True):
                raise

            entry = existing

        self.items[artifact_ref] = entry
        if entry.kind == "chart":
            entry.get_data()
            self.chart_refs.append(artifact_ref)

        return artifact_ref, entry

    async def get(self, artifact_ref: str) -> Artifact:
        if artifact_ref not in self.items:
            payload = await self._store.get(self._key(artifact_ref))
            self.items[artifact_ref] = Artifact.model_validate(payload)
        return self.items[artifact_ref]

    def snapshot(self) -> ArtifactState:
        return self._next_artifact_number, self.chart_refs

    def restore(self, state: ArtifactState) -> None:
        self._next_artifact_number, self.chart_refs = state

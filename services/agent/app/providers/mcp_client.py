from typing import Any

from dbos import DBOS
from fastmcp import Client
from fastmcp.client.client import CallToolResult
from fastmcp.client.transports import StreamableHttpTransport
from mcp.types import Tool

from ..settings import agent_settings


class MCPClient:
    def __init__(self) -> None:
        self._client: Client | None = None

    def setup(
        self,
        url: str = agent_settings.mcp_server_url,
        api_key: str = agent_settings.litellm_api_key.get_secret_value(),
    ) -> None:
        transport = StreamableHttpTransport(
            url, {"x-litellm-api-key": f"Bearer {api_key}"}
        )
        self._client = Client(transport)

    async def close(self) -> None:
        if self._client is not None:
            await self._client.close()
            self._client = None

    @property
    def client(self) -> Client:
        if self._client is None:
            raise RuntimeError("MCPClient is not initialized. Call setup() first.")
        return self._client

    @DBOS.step()
    async def list_tools(self) -> list[Tool]:
        async with self.client as client:
            return await client.list_tools()

    async def call_tool(
        self, tool_name: str, arguments: dict[str, Any]
    ) -> CallToolResult:
        async with self.client as client:
            return await client.call_tool(tool_name, arguments, raise_on_error=False)


mcp_client = MCPClient()

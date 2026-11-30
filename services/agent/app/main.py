import asyncio
from contextlib import AsyncExitStack

from dbos import DBOS

from . import workflows  # noqa: F401
from .providers.artifact_store import artifact_store
from .providers.llm import llm_provider
from .providers.mcp_client import mcp_client
from .settings import agent_settings
from .telemetry import setup_mlflow


async def run_worker() -> None:
    async with AsyncExitStack() as clients:
        clients.push_async_callback(llm_provider.close)
        clients.push_async_callback(mcp_client.close)

        llm_provider.setup()
        artifact_store.setup()
        mcp_client.setup()
        setup_mlflow(
            tracking_uri=agent_settings.mlflow_tracking_uri,
            experiment_name=agent_settings.mlflow_dbos_experiment,
        )

        DBOS(
            config={
                "name": agent_settings.dbos_app_name,
                "system_database_url": agent_settings.system_database_url,
                "use_listen_notify": True,
            }
        )

        try:
            DBOS.listen_queues([agent_settings.queue_name])
            DBOS.launch()
            await DBOS.register_queue_async(
                agent_settings.queue_name,
                global_concurrency=agent_settings.queue_concurrency,
            )
            await asyncio.Event().wait()
        finally:
            try:
                await asyncio.to_thread(DBOS.destroy)
            finally:
                current = asyncio.current_task()
                pending = [task for task in asyncio.all_tasks() if task is not current]
                for task in pending:
                    task.cancel()
                await asyncio.gather(*pending, return_exceptions=True)


def main() -> None:
    try:
        asyncio.run(run_worker())
    finally:
        artifact_store.close()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        raise SystemExit(130)

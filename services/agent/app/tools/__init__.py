from .plot_table import PLOT_TABLE, plot_table
from .query_table import QUERY_TABLE, query_table
from .remember import REMEMBER, remember
from .types import ArtifactInput, ArtifactOutput, ToolEntry, ToolMeta

LOCAL_TOOLS: dict[str, ToolEntry] = {
    PLOT_TABLE.name: ToolEntry(
        spec=PLOT_TABLE,
        callback=plot_table,
        meta=ToolMeta(artifact_output=ArtifactOutput(kind="chart")),
    ),
    QUERY_TABLE.name: ToolEntry(
        spec=QUERY_TABLE,
        callback=query_table,
        meta=ToolMeta(
            artifact_inputs={"table": ArtifactInput(kind="table")},
            artifact_output=ArtifactOutput(kind="table"),
        ),
    ),
    REMEMBER.name: ToolEntry(spec=REMEMBER, callback=remember),
}

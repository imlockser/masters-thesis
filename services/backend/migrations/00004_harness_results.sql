-- +goose Up
ALTER TABLE agent_runs
    ADD COLUMN result jsonb CHECK (jsonb_typeof(result) = 'object');

ALTER TABLE run_memory_callbacks
    ADD COLUMN step_id bigint CHECK (step_id > 0);

CREATE UNIQUE INDEX run_memory_callbacks_step_idx
    ON run_memory_callbacks (run_id, step_id) WHERE step_id IS NOT NULL;

-- +goose Down
DROP INDEX run_memory_callbacks_step_idx;
ALTER TABLE run_memory_callbacks DROP COLUMN step_id;
ALTER TABLE agent_runs DROP COLUMN result;

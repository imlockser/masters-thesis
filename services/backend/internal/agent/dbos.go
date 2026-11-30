package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/dbos-inc/dbos-transact-golang/dbos"
)

var ErrWorkflowFailed = errors.New("agent workflow failed")

type Request struct {
	Query          string
	History        []json.RawMessage
	ConversationID string
	RunNumber      int64
}

type Result struct {
	Kind        string            `json:"kind"`
	Output      []json.RawMessage `json:"output"`
	Usage       json.RawMessage   `json:"usage"`
	Rounds      int               `json:"rounds"`
	DurationSec float64           `json:"duration_sec"`
}

type Queue interface {
	Enqueue(context.Context, string, Request) error
	Events(context.Context, string) (<-chan dbos.StreamValue[json.RawMessage], error)
	Result(context.Context, string) (Result, error)
}

type DBOSQueue struct {
	client dbos.Context
}

func NewDBOSQueue(ctx context.Context, databaseURL string) (*DBOSQueue, error) {
	if databaseURL == "" {
		return nil, errors.New("DBOS_SYSTEM_DATABASE_URL is required")
	}
	client, err := dbos.NewClient(ctx, dbos.ClientConfig{DatabaseURL: databaseURL, AppName: "energy-agent"})
	if err != nil {
		return nil, err
	}
	// The standalone SDK client implements Context for deriving cancellation without launching a worker.
	return &DBOSQueue{client: client.(dbos.Context)}, nil
}

func (q *DBOSQueue) Close() error {
	return dbos.Shutdown(q.client, 5*time.Second)
}

func (q *DBOSQueue) Enqueue(ctx context.Context, runID string, request Request) error {
	_, err := dbos.Enqueue[Result](dbos.From(q.client, ctx), "agent", "agent_workflow",
		dbos.PortableWorkflowArgs{PositionalArgs: []any{request.Query, request.History, request.ConversationID, request.RunNumber}},
		dbos.WithEnqueueWorkflowID(runID),
	)
	return err
}

func (q *DBOSQueue) Events(ctx context.Context, runID string) (<-chan dbos.StreamValue[json.RawMessage], error) {
	return dbos.ReadStreamAsync[json.RawMessage](dbos.From(q.client, ctx), runID, "agent_events")
}

func (q *DBOSQueue) Result(ctx context.Context, runID string) (Result, error) {
	handle, err := dbos.RetrieveWorkflow[Result](dbos.From(q.client, ctx), runID)
	if err != nil {
		return Result{}, err
	}
	result, err := handle.GetResult()
	if err != nil && ctx.Err() == nil {
		status, statusErr := handle.GetStatus()
		if statusErr == nil && status.Status != dbos.WorkflowStatusPending && status.Status != dbos.WorkflowStatusEnqueued && status.Status != dbos.WorkflowStatusSuccess {
			return Result{}, fmt.Errorf("%w: %s", ErrWorkflowFailed, status.Status)
		}
	}
	return result, err
}

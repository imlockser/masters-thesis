package storage

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/google/uuid"
)

func TestAgentMemoryIsIdempotentPerWorkflowStep(t *testing.T) {
	store := testStore(t)
	ctx := context.Background()
	chat := createChat(t, store, "memory-user")
	run, err := store.PrepareRun(ctx, uuid.NewString(), chat.ID, chat.UserID, "Remember this")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveAgentMemory(ctx, uuid.NewString(), 1, "Unknown"); !errors.Is(err, ErrRunMemoryGrant) {
		t.Fatalf("Unknown run should fail: %v", err)
	}

	var writers sync.WaitGroup
	for range 2 {
		writers.Go(func() {
			memory, err := store.SaveAgentMemory(ctx, run.ID, 3, "Summary")
			if err != nil || memory.UserID != chat.UserID || memory.Version != 1 {
				t.Errorf("First step should be idempotent: %+v, %v", memory, err)
			}
		})
	}
	writers.Wait()

	if _, err := store.SaveAgentMemory(ctx, run.ID, 3, "Different"); !errors.Is(err, ErrMemoryConflict) {
		t.Fatalf("Reused step with different data should fail: %v", err)
	}
	if memory, err := store.SaveAgentMemory(ctx, run.ID, 6, "Next"); err != nil || memory.Version != 2 {
		t.Fatalf("Second step should update memory: %+v, %v", memory, err)
	}
	if memory, err := store.SaveAgentMemory(ctx, run.ID, 3, "Summary"); err != nil || memory.Version != 1 {
		t.Fatalf("Older step should replay its receipt: %+v, %v", memory, err)
	}
	if err := store.FinishRun(ctx, run.ID, nil, nil, "failed"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveAgentMemory(ctx, run.ID, 9, "Finished"); !errors.Is(err, ErrRunMemoryGrant) {
		t.Fatalf("Finished run should not write memory: %v", err)
	}
}

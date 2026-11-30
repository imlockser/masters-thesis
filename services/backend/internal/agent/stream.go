package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"masters-thesis/backend/internal/auth"
	"masters-thesis/backend/internal/storage"
)

func (s *Service) Stream(w http.ResponseWriter, r *http.Request) {
	userID := auth.UserID(r.Context())
	if userID == "" {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	run, err := s.store.GetRun(r.Context(), r.PathValue("run_id"), userID)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, storage.ErrRunNotFound) {
			status = http.StatusNotFound
		} else if errors.Is(err, storage.ErrInvalidInput) {
			status = http.StatusBadRequest
		}
		http.Error(w, http.StatusText(status), status)
		return
	}
	lastID := -1
	if value := r.Header.Get("Last-Event-ID"); value != "" {
		lastID, err = strconv.Atoi(value)
		if err != nil || lastID < 0 {
			http.Error(w, "Invalid Last-Event-ID", http.StatusBadRequest)
			return
		}
	}

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	events, err := s.queue.Events(ctx, run.ID)
	if err != nil {
		http.Error(w, "Agent stream unavailable", http.StatusServiceUnavailable)
		return
	}
	if run.State == "pending" {
		s.watch(run)
	}
	controller := http.NewResponseController(w)
	if err := controller.SetWriteDeadline(time.Time{}); err != nil && !errors.Is(err, http.ErrNotSupported) {
		http.Error(w, "Agent stream unavailable", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	if _, err := fmt.Fprint(w, ": connected\n\n"); err != nil || controller.Flush() != nil {
		return
	}

	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	offset := 0
	var failure json.RawMessage
	streamError := func() {
		fmt.Fprint(w, "event: stream_error\ndata: {\"kind\":\"stream_error\",\"message\":\"Agent stream unavailable; reconnect to resume.\"}\n\n")
		controller.Flush()
	}
	emit := func(kind string, data json.RawMessage) error {
		id := offset
		offset++
		if id <= lastID {
			return nil
		}
		compact, err := json.Marshal(data)
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", id, kind, compact); err != nil {
			return err
		}
		return controller.Flush()
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.ctx.Done():
			return
		case <-heartbeat.C:
			if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil || controller.Flush() != nil {
				return
			}
		case value, open := <-events:
			if value.Err != nil {
				streamError()
				return
			}
			if !open || value.Closed {
				if run.State == "pending" {
					if err := s.finalize(ctx, run); err != nil {
						streamError()
						return
					}
					run, err = s.store.GetRun(ctx, run.ID, userID)
					if err != nil {
						streamError()
						return
					}
				}
				if run.State == "completed" && len(run.Result) > 0 {
					_ = emit("done", run.Result)
				} else if len(failure) > 0 {
					_ = emit("failed", failure)
				} else {
					message := run.Error
					if message == "" {
						message = "MissingAgentResult"
					}
					data, _ := json.Marshal(map[string]string{"kind": "failed", "message": message})
					_ = emit("failed", data)
				}
				return
			}

			var event struct {
				Kind string `json:"kind"`
			}
			if json.Unmarshal(value.Value, &event) != nil {
				streamError()
				return
			}
			switch event.Kind {
			case "round_started", "thinking", "answer", "tool_call":
			case "failed":
				// Wait for persistence before the client reloads the chat.
				failure = value.Value
				continue
			default:
				streamError()
				return
			}
			if err := emit(event.Kind, value.Value); err != nil {
				return
			}
		}
	}
}

package agent

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/google/uuid"

	"masters-thesis/backend/internal/storage"
)

func (s *Service) SaveRunMemory(w http.ResponseWriter, r *http.Request) {
	headers := r.Header.Values("Authorization")
	if len(headers) != 1 || !strings.HasPrefix(headers[0], "Bearer ") {
		w.Header().Set("WWW-Authenticate", "Bearer")
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	var request struct {
		RunID   string `json:"run_id"`
		StepID  int64  `json:"step_id"`
		Summary string `json:"summary"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil || uuid.Validate(request.RunID) != nil || request.StepID < 1 {
		http.Error(w, "Invalid memory callback", http.StatusBadRequest)
		return
	}
	if decoder.Decode(new(any)) != io.EOF {
		http.Error(w, "Invalid memory callback", http.StatusBadRequest)
		return
	}
	token, decodeErr := hex.DecodeString(strings.TrimPrefix(headers[0], "Bearer "))
	mac := hmac.New(sha256.New, s.workerKey)
	fmt.Fprintf(mac, "%s:%d", request.RunID, request.StepID)
	if decodeErr != nil || len(s.workerKey) != 32 || !hmac.Equal(token, mac.Sum(nil)) {
		w.Header().Set("WWW-Authenticate", "Bearer")
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	memory, err := s.store.SaveAgentMemory(r.Context(), request.RunID, request.StepID, request.Summary)
	switch {
	case errors.Is(err, storage.ErrRunMemoryGrant):
		w.Header().Set("WWW-Authenticate", "Bearer")
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
	case errors.Is(err, storage.ErrMemoryConflict):
		http.Error(w, "User memory version conflict", http.StatusConflict)
	case errors.Is(err, storage.ErrInvalidInput):
		http.Error(w, "Invalid memory callback", http.StatusBadRequest)
	case err != nil:
		http.Error(w, "Memory callback unavailable", http.StatusServiceUnavailable)
	default:
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"user_id": memory.UserID, "version": memory.Version})
	}
}

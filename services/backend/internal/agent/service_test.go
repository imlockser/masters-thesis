package agent

import (
	"encoding/json"
	"strings"
	"testing"

	"masters-thesis/backend/internal/storage"
)

func TestRequestUsesResponsesHistoryAndConversationIdentity(t *testing.T) {
	prior := json.RawMessage(`{"type":"function_call_output","call_id":"call-1","output":"42"}`)
	run := storage.AgentRun{
		ChatID: "chat", UserMessageID: 17,
		Payload: storage.RunPayload{
			MemorySummary: "Prefers solar.", History: []json.RawMessage{prior},
			Messages: []storage.LLMMessage{{Role: "user", MessageContent: storage.MessageContent{Content: json.RawMessage(`"Forecast"`)}}},
		},
	}
	request, err := prepareRequest(run)
	if err != nil || request.Query != "Forecast" || request.ConversationID != "chat" || request.RunNumber != 17 ||
		len(request.History) != 2 || !strings.Contains(string(request.History[0]), "Prefers solar.") ||
		string(request.History[1]) != string(prior) {
		t.Fatalf("Incorrect queued request: %+v (%v)", request, err)
	}
}

func TestResultAnswerUsesOnlyFinalRound(t *testing.T) {
	result := Result{Output: []json.RawMessage{
		json.RawMessage(`{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Working"}]}`),
		json.RawMessage(`{"type":"function_call_output","call_id":"call-1","output":"42"}`),
		json.RawMessage(`{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Forecast: "},{"type":"output_text","text":"42"}]}`),
	}}
	if result.answer() != "Forecast: 42" {
		t.Fatalf("Incorrect final answer: %q", result.answer())
	}
}

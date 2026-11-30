package solar

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestGenerationKeepsMissingIntervalsAndCachesByArea(t *testing.T) {
	var requests atomic.Int32
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		country := r.URL.Query().Get("country")
		start, err := time.Parse(time.RFC3339, r.URL.Query().Get("start"))
		if err != nil {
			t.Error(err)
		}
		json.NewEncoder(w).Encode(map[string]any{
			"country": country, "unit": "MW", "interval_minutes": 60,
			"data": []any{
				map[string]any{"timestamp": start, "values": map[string]any{"solar": 0}},
				map[string]any{"timestamp": start.Add(time.Hour), "values": map[string]any{"solar": nil}},
				map[string]any{"timestamp": start.Add(-time.Hour), "values": map[string]any{"solar": 99}},
			},
		})
	}))
	defer source.Close()

	handler := New()
	handler.endpoint = source.URL
	for _, country := range []string{"eu", "eu", "es"} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/solar/generation?country="+country, nil))
		var data generation
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &data) != nil {
			t.Fatalf("unexpected HTTP %d: %s", w.Code, w.Body.String())
		}
		if len(data.Points) != 2 || data.Points[0].MW == nil || *data.Points[0].MW != 0 || data.Points[1].MW != nil {
			t.Fatalf("unexpected response: %+v", data)
		}
	}
	if requests.Load() != 2 {
		t.Fatalf("got %d upstream requests, want two", requests.Load())
	}
}

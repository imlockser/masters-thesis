package solar

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"
)

var countries = strings.Fields("eu at ba be bg ch cy cz de dk ee es fi fr ge gr hr hu ie it lt lu lv md me mk nl no pl pt ro rs se si sk ua uk xk")

type point struct {
	Timestamp time.Time `json:"timestamp"`
	MW        *float64  `json:"mw"`
}

type generation struct {
	IntervalMinutes int     `json:"interval_minutes"`
	Points          []point `json:"points"`
}

type cached struct {
	data    generation
	expires time.Time
}

type Handler struct {
	client     *http.Client
	endpoint   string
	mu         sync.Mutex
	cache      map[string]cached
	retryAfter time.Time
	requests   singleflight.Group
}

func New() *Handler {
	return &Handler{
		client:   &http.Client{Timeout: 9 * time.Second},
		endpoint: "https://api.energy-charts.info/v2/public_power",
		cache:    make(map[string]cached),
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	country := r.URL.Query().Get("country")
	if !slices.Contains(countries, country) {
		http.Error(w, "Unsupported reporting area", http.StatusBadRequest)
		return
	}

	result := h.requests.DoChan(country, func() (any, error) { return h.read(country) })
	select {
	case <-r.Context().Done():
		return
	case response := <-result:
		if response.Err != nil {
			http.Error(w, "Solar generation is temporarily unavailable for this area", http.StatusBadGateway)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "private, max-age=60")
		json.NewEncoder(w).Encode(response.Val)
	}
}

func (h *Handler) read(country string) (generation, error) {
	now := time.Now().UTC()
	h.mu.Lock()
	entry := h.cache[country]
	retry := h.retryAfter
	h.mu.Unlock()
	if now.Before(entry.expires) || (now.Before(retry) && len(entry.data.Points) > 0) {
		return entry.data, nil
	}
	if now.Before(retry) {
		return generation{}, errors.New("upstream rate limit")
	}

	end := now.Truncate(24 * time.Hour)
	start := end.AddDate(0, 0, -7)
	params := url.Values{
		"country": {country},
		"start":   {start.Format(time.RFC3339)},
		"end":     {end.Add(-time.Second).Format(time.RFC3339)},
	}
	ctx, cancel := context.WithTimeout(context.Background(), 9*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.endpoint+"?"+params.Encode(), nil)
	if err != nil {
		return generation{}, err
	}
	res, err := h.client.Do(req)
	if err != nil {
		return generation{}, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusTooManyRequests {
		delay, err := strconv.Atoi(res.Header.Get("Retry-After"))
		if err != nil || delay < 1 {
			delay = 60
		}
		h.mu.Lock()
		h.retryAfter = now.Add(time.Duration(delay) * time.Second)
		h.mu.Unlock()
		if len(entry.data.Points) > 0 {
			return entry.data, nil
		}
	}
	if res.StatusCode != http.StatusOK {
		return generation{}, fmt.Errorf("Energy-Charts returned HTTP %d", res.StatusCode)
	}

	var payload struct {
		Country         string `json:"country"`
		Unit            string `json:"unit"`
		IntervalMinutes int    `json:"interval_minutes"`
		Data            []struct {
			Timestamp time.Time           `json:"timestamp"`
			Values    map[string]*float64 `json:"values"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 8<<20)).Decode(&payload); err != nil {
		return generation{}, err
	}
	if payload.Country != country || payload.Unit != "MW" || payload.IntervalMinutes < 1 || payload.IntervalMinutes > 60 {
		return generation{}, errors.New("unexpected Energy-Charts response")
	}

	points := make([]point, 0, len(payload.Data))
	for _, row := range payload.Data {
		value, ok := row.Values["solar"]
		if ok && !row.Timestamp.Before(start) && row.Timestamp.Before(end) {
			points = append(points, point{row.Timestamp.UTC(), value})
		}
	}
	if len(points) == 0 {
		return generation{}, errors.New("no solar data for reporting area")
	}
	data := generation{payload.IntervalMinutes, points}
	h.mu.Lock()
	h.cache[country] = cached{data, now.Add(12 * time.Minute)}
	h.mu.Unlock()
	return data, nil
}

package main

import (
	"context"
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	polandBaseURL = "https://granica.gov.pl"
	// The Polish Border Guard's page of estimated waiting times for vehicles leaving Poland for Belarus.
	polandWaitsPath = "/index.php/en/waiting-time/belarus"
	polandTimeout   = 10 * time.Second
	// The page is updated eight times a day; a short cache keeps requests to it gentle.
	polandTTL = 10 * time.Minute
	// After a failed refresh, keep serving what we have and wait this long before asking again.
	polandRetryAfter = 30 * time.Second
	// A sanity limit on the page size; the real page is well under 100 KiB.
	polandMaxPageSize = 1 << 20
)

var polandSource = Source{ID: "granica", Name: "Polish Border Guard"}

// The Polish crossings facing the Belarusian points the app shows, and the column each has on the
// page (Kuźnica, Bobrowniki, Połowce, Koroszczyn, Terespol, Sławatycze). Połowce and Sławatycze
// have no matching point in the app.
var polandCrossings = []struct {
	point string
	col   int
}{
	{"bruzgi", 0},       // Kuźnica
	{"berestovitsa", 1}, // Bobrowniki
	{"kozlovichi", 3},   // Koroszczyn (Kukuryki)
	{"brest", 4},        // Terespol
}

// polandWait is the estimated time to leave Poland toward Belarus at one crossing. The times are in
// hours; a category is null when the Polish page has no data for it.
type polandWait struct {
	// The crossing point's key in this app, e.g. "brest".
	Point  string   `json:"point"`
	Trucks *float64 `json:"trucks"`
	Cars   *float64 `json:"cars"`
	Buses  *float64 `json:"buses"`
	// When the Polish page last updated the crossing, as HH:MM Polish time; empty when unknown.
	UpdatedTime string `json:"updatedTime"`
}

// polandSnapshot is the Polish page as of one fetch.
type polandSnapshot struct {
	// The day the page's data is for, as YYYY-MM-DD; empty when the page did not say.
	Date      string       `json:"date"`
	Points    []polandWait `json:"points"`
	FetchedAt time.Time
}

// polandClient reads granica.gov.pl's waiting-time page for the border with Belarus.
type polandClient struct {
	baseURL string
	http    *http.Client
}

func newPolandClient(baseURL string) *polandClient {
	return &polandClient{baseURL: baseURL, http: &http.Client{Timeout: polandTimeout}}
}

// waits fetches the estimated waiting times for the Belarus border.
func (c *polandClient) waits(ctx context.Context) (polandSnapshot, error) {
	target := c.baseURL + polandWaitsPath
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return polandSnapshot{}, err
	}
	req.Header.Set("User-Agent", borderUserAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml")

	resp, err := c.http.Do(req)
	if err != nil {
		return polandSnapshot{}, fmt.Errorf("granica %s: %w", target, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return polandSnapshot{}, fmt.Errorf("granica %s: status %d", target, resp.StatusCode)
	}
	page, err := io.ReadAll(io.LimitReader(resp.Body, polandMaxPageSize))
	if err != nil {
		return polandSnapshot{}, fmt.Errorf("granica %s: read: %w", target, err)
	}

	points, date, err := parsePolandWaits(string(page))
	if err != nil {
		return polandSnapshot{}, fmt.Errorf("granica %s: %w", target, err)
	}
	return polandSnapshot{Date: date, Points: points}, nil
}

var (
	polandRowPattern  = regexp.MustCompile(`(?is)<tr\b[^>]*>(.*?)</tr>`)
	polandCellPattern = regexp.MustCompile(`(?is)<td\b[^>]*class="(?:dane[^"]*|niebieski)"[^>]*>(.*?)</td>`)
	polandTagPattern  = regexp.MustCompile(`(?s)<[^>]*>`)
	polandDatePattern = regexp.MustCompile(`(?is)<td>\s*(\d{4}-\d{2}-\d{2})\b[^<]*</td>`)
)

// parsePolandWaits reads the three vehicle rows (trucks, buses, cars) and the update-time row of
// the Belarus waiting-time table. Each data row has one cell per crossing in page column order.
func parsePolandWaits(page string) ([]polandWait, string, error) {
	var trucks, buses, cars, updates []string
	for _, match := range polandRowPattern.FindAllStringSubmatch(page, -1) {
		row := match[1]
		switch {
		case strings.Contains(row, "/images/ciezarowka.png"):
			trucks = polandRowCells(row)
		case strings.Contains(row, "/images/autokar.png"):
			buses = polandRowCells(row)
		case strings.Contains(row, "/images/osobowy.png"):
			cars = polandRowCells(row)
		case strings.Contains(row, "Time of the update:"):
			updates = polandRowCells(row)
		}
	}
	if len(trucks) < 5 || len(buses) < 5 || len(cars) < 5 {
		return nil, "", errors.New("waiting-time table not found")
	}

	waits := make([]polandWait, 0, len(polandCrossings))
	for _, crossing := range polandCrossings {
		col := crossing.col
		wait := polandWait{
			Point:  crossing.point,
			Trucks: parsePolandHours(trucks[col]),
			Cars:   parsePolandHours(cars[col]),
			Buses:  parsePolandHours(buses[col]),
		}
		if col < len(updates) {
			wait.UpdatedTime = updates[col]
		}
		waits = append(waits, wait)
	}

	date := ""
	if match := polandDatePattern.FindStringSubmatch(page); match != nil {
		date = match[1]
	}
	return waits, date, nil
}

// polandRowCells extracts the data cells of a table row, stripped of markup and collapsed.
func polandRowCells(row string) []string {
	matches := polandCellPattern.FindAllStringSubmatch(row, -1)
	cells := make([]string, len(matches))
	for i, match := range matches {
		text := html.UnescapeString(polandTagPattern.ReplaceAllString(match[1], " "))
		text = strings.ReplaceAll(text, "\u00a0", " ")
		cells[i] = strings.Join(strings.Fields(text), " ")
	}
	return cells
}

// parsePolandHours reads a waiting time such as "3:00" or "0:30" as hours. Empty cells and "-"
// mean there is no data and stay null.
func parsePolandHours(raw string) *float64 {
	raw = strings.TrimSpace(strings.ReplaceAll(raw, "\u00a0", " "))
	if raw == "" || raw == "-" {
		return nil
	}
	if hoursText, minutesText, ok := strings.Cut(raw, ":"); ok {
		hours, errHours := strconv.Atoi(hoursText)
		minutes, errMinutes := strconv.Atoi(minutesText)
		if errHours != nil || errMinutes != nil || hours < 0 || minutes < 0 || minutes >= 60 {
			return nil
		}
		value := float64(hours) + float64(minutes)/60
		return &value
	}
	value, err := strconv.ParseFloat(strings.ReplaceAll(raw, ",", "."), 64)
	if err != nil {
		return nil
	}
	return &value
}

// polandService caches the waiting-time page for ten minutes, serving the previous snapshot when a
// refresh fails.
type polandService struct {
	client *polandClient
	now    func() time.Time

	mu        sync.Mutex
	snapshot  *polandSnapshot
	lastError time.Time
}

func newPolandService(client *polandClient) *polandService {
	return &polandService{client: client, now: time.Now}
}

func (s *polandService) source() Source { return polandSource }

// waits returns the cached waiting times, refreshing them when they are ten minutes old. When a
// refresh fails, the previous snapshot is served if there is one.
func (s *polandService) waits(ctx context.Context) (polandSnapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now().UTC()
	fresh := s.snapshot != nil && now.Sub(s.snapshot.FetchedAt) < polandTTL
	backingOff := now.Sub(s.lastError) < polandRetryAfter
	if fresh || (backingOff && s.snapshot != nil) {
		return *s.snapshot, nil
	}
	if backingOff {
		return polandSnapshot{}, errors.New("granica failed recently; waiting before trying again")
	}

	// The refresh serves every visitor, so one closing their tab must not cancel it.
	snapshot, err := s.client.waits(context.WithoutCancel(ctx))
	if err != nil {
		s.lastError = now
		if s.snapshot != nil {
			log.Printf("refresh Polish border waits, serving the cached ones: %v", err)
			return *s.snapshot, nil
		}
		return polandSnapshot{}, err
	}
	snapshot.FetchedAt = now
	s.snapshot = &snapshot
	return snapshot, nil
}

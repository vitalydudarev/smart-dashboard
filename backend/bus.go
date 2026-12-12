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
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	busBaseURL = "https://minsktrans.by"
	// The timetable is a plain HTML table, regenerated upstream about once a minute.
	busSchedulePath = "/tablo/minsktrans.html"
	busTimeout      = 10 * time.Second
	// The dashboard refreshes the board every 30 minutes, so that is how long it is cached.
	busTTL = 30 * time.Minute
	// Routes that drop off the board are kept for this long after their departure.
	busPastWindow = time.Hour
	// After a failed refresh, keep serving what we have and wait this long before asking again.
	busRetryAfter = 30 * time.Second
	// A sanity limit on the page size; the real timetable is well under 100 KiB.
	busMaxPageSize = 1 << 20
)

// Minsk has been on UTC+3 all year round since 2011. A fixed zone resolves the board's HH:MM times
// without depending on the host's time zone database.
var minskZone = time.FixedZone("Minsk", 3*60*60)

var busSource = Source{ID: "minsktrans", Name: "Minsktrans"}

// busDeparture is one row of the board: a bus leaving the Minsk bus station.
type busDeparture struct {
	// The route number, e.g. "300Э"; empty when the route has none.
	Number string `json:"number"`
	// The route itself, from and to, e.g. "МИНСК АВ-НАЦ АЭРОПОРТ МИНС".
	Route string `json:"route"`
	// The departure time in Minsk, as HH:MM.
	Time string `json:"time"`
	// The departure as an instant, resolved against the Minsk date the board was fetched on.
	DepartsAt time.Time `json:"departsAt"`
	// Whether the departure time has passed. Routes that leave the board stay for an hour after
	// their departure and are marked past.
	Past bool `json:"past"`
	// Tickets left; null when the board does not say.
	Tickets *int `json:"tickets"`
	// The departure platform.
	Platform string `json:"platform"`
}

// busDepartureKey identifies a departure across board refreshes: time, route number and route.
func busDepartureKey(departure busDeparture) string {
	return departure.Time + "\x00" + departure.Number + "\x00" + departure.Route
}

// busClient reads the Minsktrans timetable.
type busClient struct {
	baseURL string
	http    *http.Client
}

func newBusClient(baseURL string) *busClient {
	return &busClient{baseURL: baseURL, http: &http.Client{Timeout: busTimeout}}
}

// departures fetches and parses the timetable.
func (c *busClient) departures(ctx context.Context) ([]busDeparture, error) {
	target := c.baseURL + busSchedulePath
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "text/html")

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("minsktrans %s: %w", target, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("minsktrans %s: status %d", target, resp.StatusCode)
	}
	page, err := io.ReadAll(io.LimitReader(resp.Body, busMaxPageSize))
	if err != nil {
		return nil, fmt.Errorf("minsktrans %s: read: %w", target, err)
	}

	departures := parseBusDepartures(string(page))
	if len(departures) == 0 {
		// An empty board almost certainly means the page's markup changed, not that no buses run.
		return nil, fmt.Errorf("minsktrans %s: no departures found in the table", target)
	}
	return departures, nil
}

var (
	busRowPattern  = regexp.MustCompile(`(?is)<tr\b[^>]*>(.*?)</tr>`)
	busCellPattern = regexp.MustCompile(`(?is)<td\b[^>]*>(.*?)</td>`)
	busTagPattern  = regexp.MustCompile(`(?s)<[^>]*>`)
	busTimePattern = regexp.MustCompile(`^(?:[01]\d|2[0-3]):[0-5]\d$`)
)

// parseBusDepartures reads the rows of the timetable table. Each row has five cells: route number,
// route, departure time, tickets left and platform. The header uses th cells and is skipped.
func parseBusDepartures(page string) []busDeparture {
	departures := []busDeparture{}
	for _, row := range busRowPattern.FindAllStringSubmatch(page, -1) {
		cellMatches := busCellPattern.FindAllStringSubmatch(row[1], -1)
		if len(cellMatches) != 5 {
			continue
		}

		cells := make([]string, len(cellMatches))
		for i, cell := range cellMatches {
			cells[i] = busCellText(cell[1])
		}

		departure := busDeparture{
			Number:   cells[0],
			Route:    cells[1],
			Time:     cells[2],
			Platform: cells[4],
		}
		if !busTimePattern.MatchString(departure.Time) {
			continue
		}
		if tickets, err := strconv.Atoi(cells[3]); err == nil {
			departure.Tickets = &tickets
		}
		departures = append(departures, departure)
	}

	// The source lists the day in departure order; sorting keeps that true if a row moves.
	slices.SortStableFunc(departures, func(a, b busDeparture) int { return strings.Compare(a.Time, b.Time) })
	return departures
}

// busCellText strips any markup from a table cell and collapses its whitespace.
func busCellText(cell string) string {
	return strings.Join(strings.Fields(html.UnescapeString(busTagPattern.ReplaceAllString(cell, " "))), " ")
}

// busSchedule is the whole board as of one refresh.
type busSchedule struct {
	FetchedAt  time.Time      `json:"fetchedAt"`
	Departures []busDeparture `json:"departures"`
}

// busService caches the board for 30 minutes, serving the previous one when a refresh fails. A
// departure that drops off the board is kept for an hour after its departure time.
type busService struct {
	client *busClient
	now    func() time.Time

	mu        sync.Mutex
	board     *busSchedule
	lastError time.Time
}

func newBusService(client *busClient) *busService {
	return &busService{client: client, now: time.Now}
}

func (s *busService) source() Source { return busSource }

// schedule returns the cached board, refreshing it when it is 30 minutes old. When a refresh fails,
// the previous board is served if there is one.
func (s *busService) schedule(ctx context.Context) (busSchedule, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now().UTC()
	fresh := s.board != nil && now.Sub(s.board.FetchedAt) < busTTL
	backingOff := now.Sub(s.lastError) < busRetryAfter
	if fresh || (backingOff && s.board != nil) {
		return s.snapshot(now), nil
	}
	if backingOff {
		return busSchedule{}, errors.New("minsktrans failed recently; waiting before trying again")
	}

	// The refresh serves every visitor, so one closing their tab must not cancel it.
	departures, err := s.client.departures(context.WithoutCancel(ctx))
	if err != nil {
		s.lastError = now
		if s.board != nil {
			log.Printf("refresh bus schedule, serving the cached one: %v", err)
			return s.snapshot(now), nil
		}
		return busSchedule{}, err
	}
	stampBusDepartures(departures, now)
	s.board = &busSchedule{
		FetchedAt:  now,
		Departures: mergeBusDepartures(s.board, departures, now),
	}
	return s.snapshot(now), nil
}

// snapshot returns the board as of now: retained departures older than an hour are dropped, and
// every departure is marked past once its time has passed.
func (s *busService) snapshot(now time.Time) busSchedule {
	departures := make([]busDeparture, 0, len(s.board.Departures))
	for _, departure := range s.board.Departures {
		if departure.DepartsAt.IsZero() || now.Sub(departure.DepartsAt) > busPastWindow {
			continue
		}
		departure.Past = !departure.DepartsAt.After(now)
		departures = append(departures, departure)
	}
	return busSchedule{FetchedAt: s.board.FetchedAt, Departures: departures}
}

// stampBusDepartures resolves the board's HH:MM times to instants on the Minsk date of the refresh.
func stampBusDepartures(departures []busDeparture, now time.Time) {
	day := now.In(minskZone)
	for i := range departures {
		hour, minute, ok := busClock(departures[i].Time)
		if !ok {
			continue
		}
		departures[i].DepartsAt = time.Date(day.Year(), day.Month(), day.Day(), hour, minute, 0, 0, minskZone)
	}
}

func busClock(clock string) (hour, minute int, ok bool) {
	rawHour, rawMinute, found := strings.Cut(clock, ":")
	if !found {
		return 0, 0, false
	}
	hour, errHour := strconv.Atoi(rawHour)
	minute, errMinute := strconv.Atoi(rawMinute)
	if errHour != nil || errMinute != nil || hour < 0 || hour > 23 || minute < 0 || minute > 59 {
		return 0, 0, false
	}
	return hour, minute, true
}

// mergeBusDepartures combines the board just fetched with departures that left it in the past hour.
// Rows are deduplicated by time, route number and route; a route that is back on the new board is
// taken from there, while one that dropped off is kept only while it departed less than an hour ago.
func mergeBusDepartures(previous *busSchedule, current []busDeparture, now time.Time) []busDeparture {
	size := len(current)
	if previous != nil {
		size += len(previous.Departures)
	}
	merged := make([]busDeparture, 0, size)
	seen := make(map[string]struct{}, len(current))
	for _, departure := range current {
		key := busDepartureKey(departure)
		if _, duplicate := seen[key]; duplicate {
			continue
		}
		seen[key] = struct{}{}
		merged = append(merged, departure)
	}

	if previous != nil {
		for _, departure := range previous.Departures {
			if _, exists := seen[busDepartureKey(departure)]; exists || departure.DepartsAt.IsZero() {
				continue
			}
			if age := now.Sub(departure.DepartsAt); age > 0 && age <= busPastWindow {
				merged = append(merged, departure)
			}
		}
	}

	slices.SortStableFunc(merged, func(a, b busDeparture) int { return a.DepartsAt.Compare(b.DepartsAt) })
	return merged
}

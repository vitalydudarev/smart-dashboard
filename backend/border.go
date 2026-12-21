package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	borderBaseURL = "https://gpk.gov.by"
	// The State Border Committee's archive of queues at border crossing points.
	borderArchivePath    = "/local/ajax/order-archive.php"
	borderArchiveReferer = "https://gpk.gov.by/situation-at-the-border/arkhiv-ocheredey/"
	// The archive expects a browser-like request; it rejects ones without these headers.
	borderUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36"
	borderTimeout   = 10 * time.Second
	// The archive adds a record every two hours; a short cache keeps the widget and page fresh
	// without hammering the site.
	borderTTL = 10 * time.Minute
	// After a failed refresh, keep serving what we have and wait this long before asking again.
	borderRetryAfter = 30 * time.Second
	// A sanity limit on the response size; the archive answers with a small JSON document.
	borderMaxPageSize = 1 << 20
)

var borderSource = Source{ID: "gpk", Name: "State Border Committee"}

// The ppr keys the archive knows. The frontend shows their names; the backend only validates them.
var borderPointKeys = []string{
	"stone_log",
	"benekainys",
	"grigorov",
	"bruzgi",
	"berestovitsa",
	"kozlovichi",
	"brest",
}

func isBorderPoint(key string) bool {
	return slices.Contains(borderPointKeys, key)
}

// borderQueueRecord is one time slot of the archive: how many vehicles were waiting to leave
// Belarus at a crossing point. A count is null when the archive shows "-" for that category.
type borderQueueRecord struct {
	// The record's time in Minsk, as HH:MM.
	Time   string `json:"time"`
	Trucks *int   `json:"trucks"`
	Cars   *int   `json:"cars"`
	Buses  *int   `json:"buses"`
}

// borderClient reads the State Border Committee's queue archive.
type borderClient struct {
	baseURL string
	http    *http.Client
}

func newBorderClient(baseURL string) *borderClient {
	return &borderClient{baseURL: baseURL, http: &http.Client{Timeout: borderTimeout}}
}

// queues fetches the archive records for one crossing point and day.
func (c *borderClient) queues(ctx context.Context, point string, date time.Time) ([]borderQueueRecord, error) {
	target := c.baseURL + borderArchivePath
	form := url.Values{
		"ppr":  {point},
		"date": {date.Format("02.01.2006")},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8")
	req.Header.Set("Origin", borderBaseURL)
	req.Header.Set("Referer", borderArchiveReferer)
	req.Header.Set("User-Agent", borderUserAgent)

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("gpk %s: %w", target, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("gpk %s: status %d", target, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, borderMaxPageSize))
	if err != nil {
		return nil, fmt.Errorf("gpk %s: read: %w", target, err)
	}
	return parseBorderQueues(body, point)
}

// gpkArchive is the archive's JSON envelope. Values inside ITEMS are strings keyed by point and
// channel, e.g. PROPERTY_BREST_OUT_G_VALUE, PROPERTY_BREST_OUT_L_VALUE, PROPERTY_BREST_OUT_A_VALUE
// for trucks, passenger cars and buses leaving Belarus.
type gpkArchive struct {
	Success bool              `json:"isSuccess"`
	Status  string            `json:"responseStatus"`
	Items   []json.RawMessage `json:"ITEMS"`
}

// parseBorderQueues reads the archive response for a point. The archive reports its own failures
// with status 200, and answers with an empty ITEMS list when there is no data for the day.
func parseBorderQueues(body []byte, point string) ([]borderQueueRecord, error) {
	var archive gpkArchive
	if err := json.Unmarshal(body, &archive); err != nil {
		return nil, fmt.Errorf("decode archive: %w", err)
	}
	if !archive.Success {
		if archive.Status == "NO_DATA" {
			return []borderQueueRecord{}, nil
		}
		return nil, fmt.Errorf("archive rejected the request: %q", archive.Status)
	}

	prefix := "PROPERTY_" + strings.ToUpper(point) + "_OUT_"
	records := make([]borderQueueRecord, 0, len(archive.Items))
	for _, raw := range archive.Items {
		var item map[string]json.RawMessage
		if err := json.Unmarshal(raw, &item); err != nil {
			continue
		}
		at, err := time.ParseInLocation("02.01.2006 15:04", archiveString(item, "NAME"), minskZone)
		if err != nil {
			continue
		}
		records = append(records, borderQueueRecord{
			Time:   at.Format("15:04"),
			Trucks: archiveCount(item[prefix+"G_VALUE"]),
			Cars:   archiveCount(item[prefix+"L_VALUE"]),
			Buses:  archiveCount(item[prefix+"A_VALUE"]),
		})
	}

	// The archive lists the day in time order; sorting keeps that true if a row moves.
	slices.SortStableFunc(records, func(a, b borderQueueRecord) int { return strings.Compare(a.Time, b.Time) })
	return records, nil
}

// archiveString decodes a string field of an archive item, or returns "" when it is missing.
func archiveString(item map[string]json.RawMessage, key string) string {
	var value string
	if err := json.Unmarshal(item[key], &value); err != nil {
		return ""
	}
	return strings.TrimSpace(value)
}

// archiveCount decodes a queue count. The archive writes "-" when the category does not apply at
// the point, which stays null rather than becoming 0.
func archiveCount(raw json.RawMessage) *int {
	if len(raw) == 0 {
		return nil
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		var number int
		if json.Unmarshal(raw, &number) != nil {
			return nil
		}
		return &number
	}
	value = strings.TrimSpace(value)
	if value == "" || value == "-" {
		return nil
	}
	count, err := strconv.Atoi(value)
	if err != nil {
		return nil
	}
	return &count
}

// borderDay is one crossing point's records for one day as of a refresh.
type borderDay struct {
	FetchedAt time.Time
	Records   []borderQueueRecord
}

// borderService caches each point and day for ten minutes, serving the previous records when a
// refresh fails.
type borderService struct {
	client *borderClient
	now    func() time.Time

	mu       sync.Mutex
	days     map[string]borderDay
	failures map[string]time.Time
}

func newBorderService(client *borderClient) *borderService {
	return &borderService{
		client:   client,
		now:      time.Now,
		days:     make(map[string]borderDay),
		failures: make(map[string]time.Time),
	}
}

func (s *borderService) source() Source { return borderSource }

// today returns the current date in Minsk, where the archive's days are counted.
func (s *borderService) today() time.Time {
	now := s.now().In(minskZone)
	return time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, minskZone)
}

// queues returns one point's records for a day, refreshing the cache when it is ten minutes old.
// When a refresh fails, the previous records are served if there are any.
func (s *borderService) queues(ctx context.Context, point string, date time.Time) (borderDay, error) {
	key := point + "|" + date.Format(dateLayout)

	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now().UTC()
	cached, hasCache := s.days[key]
	fresh := hasCache && now.Sub(cached.FetchedAt) < borderTTL
	backingOff := now.Sub(s.failures[key]) < borderRetryAfter
	if fresh || (backingOff && hasCache) {
		return cached, nil
	}
	if backingOff {
		return borderDay{}, errors.New("gpk failed recently; waiting before trying again")
	}

	// The refresh serves every visitor, so one closing their tab must not cancel it.
	records, err := s.client.queues(context.WithoutCancel(ctx), point, date)
	if err != nil {
		s.failures[key] = now
		if hasCache {
			log.Printf("refresh border queues for %s on %s, serving the cached ones: %v", point, date.Format(dateLayout), err)
			return cached, nil
		}
		return borderDay{}, err
	}
	delete(s.failures, key)
	day := borderDay{FetchedAt: now, Records: records}
	s.days[key] = day
	return day, nil
}

package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const fakeBrestArchive = `{"isSuccess":true,"responseStatus":"","ITEMS":[
  {"NAME":"21.12.2026 04:00","PROPERTY_BREST_OUT_G_VALUE":"120","PROPERTY_BREST_OUT_L_VALUE":"90","PROPERTY_BREST_OUT_A_VALUE":"8"},
  {"NAME":"21.12.2026 00:00","PROPERTY_BREST_OUT_G_VALUE":"-","PROPERTY_BREST_OUT_L_VALUE":"0","PROPERTY_BREST_OUT_A_VALUE":"7"},
  {"NAME":"21.12.2026 02:00","PROPERTY_BREST_OUT_G_VALUE":"0","PROPERTY_BREST_OUT_L_VALUE":"-","PROPERTY_BREST_OUT_A_VALUE":"6"}
]}`

type fakeGPK struct {
	requests atomic.Int32
	failing  atomic.Bool

	mu      sync.Mutex
	method  string
	point   string
	date    string
	headers http.Header
	body    func(point, date string) string
}

func (f *fakeGPK) respond(body func(point, date string) string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.body = body
}

func (f *fakeGPK) lastRequest() (method, point, date string, headers http.Header) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.method, f.point, f.date, f.headers
}

func (f *fakeGPK) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.requests.Add(1)
	point, date := r.PostFormValue("ppr"), r.PostFormValue("date")

	f.mu.Lock()
	f.method = r.Method
	f.point = point
	f.date = date
	f.headers = r.Header.Clone()
	body := f.body
	f.mu.Unlock()

	if f.failing.Load() {
		http.Error(w, "down", http.StatusInternalServerError)
		return
	}
	if body != nil {
		fmt.Fprint(w, body(point, date))
		return
	}
	fmt.Fprint(w, fakeBrestArchive)
}

func newBorderTestServer(t *testing.T, fake *fakeGPK) (http.Handler, *borderService) {
	t.Helper()
	upstream := httptest.NewServer(fake)
	t.Cleanup(upstream.Close)

	service := newBorderService(newBorderClient(upstream.URL))
	service.now = func() time.Time { return time.Date(2026, time.December, 21, 10, 0, 0, 0, time.UTC) }
	srv := newServer()
	srv.border = service
	return srv.routes(), service
}

func wantCount(t *testing.T, name string, got *int, want int) {
	t.Helper()
	if got == nil {
		t.Errorf("%s = nil, want %d", name, want)
		return
	}
	if *got != want {
		t.Errorf("%s = %d, want %d", name, *got, want)
	}
}

func TestParseBorderQueues(t *testing.T) {
	records, err := parseBorderQueues([]byte(fakeBrestArchive), "brest")
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(records) != 3 {
		t.Fatalf("parsed %d records, want 3: %+v", len(records), records)
	}

	// Sorted by time even though the archive listed 04:00 first.
	first := records[0]
	if first.Time != "00:00" {
		t.Errorf("first time = %q, want 00:00", first.Time)
	}
	if first.Trucks != nil {
		t.Errorf("first trucks = %d, want nil for -", *first.Trucks)
	}
	wantCount(t, "first cars", first.Cars, 0)
	wantCount(t, "first buses", first.Buses, 7)

	wantCount(t, "second trucks", records[1].Trucks, 0)
	if records[1].Cars != nil {
		t.Errorf("second cars = %d, want nil for -", *records[1].Cars)
	}
	wantCount(t, "third trucks", records[2].Trucks, 120)
	wantCount(t, "third cars", records[2].Cars, 90)
	wantCount(t, "third buses", records[2].Buses, 8)
}

func TestParseBorderQueuesEnvelope(t *testing.T) {
	records, err := parseBorderQueues([]byte(`{"isSuccess":true,"responseStatus":"","ITEMS":[]}`), "brest")
	if err != nil {
		t.Fatalf("empty archive: %v", err)
	}
	if len(records) != 0 {
		t.Errorf("empty archive parsed %d records, want 0", len(records))
	}

	records, err = parseBorderQueues([]byte(`{"isSuccess":false,"responseStatus":"NO_DATA","ITEMS":[]}`), "brest")
	if err != nil {
		t.Fatalf("NO_DATA archive: %v", err)
	}
	if len(records) != 0 {
		t.Errorf("NO_DATA archive parsed %d records, want 0", len(records))
	}

	if _, err := parseBorderQueues([]byte(`{"isSuccess":false,"responseStatus":"BAD_PARAMS","ITEMS":[]}`), "brest"); err == nil {
		t.Error("BAD_PARAMS archive: want an error")
	}
	if _, err := parseBorderQueues([]byte(`not json`), "brest"); err == nil {
		t.Error("invalid JSON: want an error")
	}
}

func TestBorderQueues(t *testing.T) {
	fake := &fakeGPK{}
	handler, _ := newBorderTestServer(t, fake)

	var got borderQueuesResponse
	if code := get(t, handler, "/api/border/queues?point=brest", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if got.Point != "brest" || got.Date != "2026-12-21" {
		t.Errorf("got point %q date %q", got.Point, got.Date)
	}
	if len(got.Records) != 3 || got.Records[0].Time != "00:00" {
		t.Errorf("records = %+v", got.Records)
	}
	if got.UpdatedAt.IsZero() {
		t.Error("updatedAt is zero")
	}
	if got.Source != borderSource {
		t.Errorf("source = %+v", got.Source)
	}

	method, point, date, headers := fake.lastRequest()
	if method != http.MethodPost || point != "brest" || date != "21.12.2026" {
		t.Errorf("upstream request = %s ppr=%q date=%q, want POST brest 21.12.2026", method, point, date)
	}
	if !strings.HasPrefix(headers.Get("Content-Type"), "application/x-www-form-urlencoded") {
		t.Errorf("Content-Type = %q", headers.Get("Content-Type"))
	}
	if headers.Get("Origin") != borderBaseURL || !strings.Contains(headers.Get("Referer"), "/arkhiv-ocheredey/") ||
		headers.Get("User-Agent") == "" {
		t.Errorf("request headers = %v", headers)
	}
}

func TestBorderQueuesUsesMinskTodayAndExplicitDate(t *testing.T) {
	fake := &fakeGPK{}
	handler, service := newBorderTestServer(t, fake)
	// 22:30 UTC is already the next day in Minsk.
	service.now = func() time.Time { return time.Date(2026, time.December, 21, 22, 30, 0, 0, time.UTC) }

	var got borderQueuesResponse
	if code := get(t, handler, "/api/border/queues?point=brest", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if got.Date != "2026-12-22" {
		t.Errorf("date = %q, want 2026-12-22", got.Date)
	}
	_, _, date, _ := fake.lastRequest()
	if date != "22.12.2026" {
		t.Errorf("upstream date = %q, want 22.12.2026", date)
	}

	if code := get(t, handler, "/api/border/queues?point=brest&date=2026-12-20", &got); code != http.StatusOK {
		t.Fatalf("explicit date: status = %d, want 200", code)
	}
	if got.Date != "2026-12-20" {
		t.Errorf("explicit date = %q, want 2026-12-20", got.Date)
	}
	_, _, date, _ = fake.lastRequest()
	if date != "20.12.2026" {
		t.Errorf("upstream date = %q, want 20.12.2026", date)
	}
}

func TestBorderQueuesIsCached(t *testing.T) {
	fake := &fakeGPK{}
	handler, service := newBorderTestServer(t, fake)
	now := service.now()

	for range 3 {
		if code := get(t, handler, "/api/border/queues?point=brest", nil); code != http.StatusOK {
			t.Fatalf("status = %d, want 200", code)
		}
	}
	if n := fake.requests.Load(); n != 1 {
		t.Errorf("upstream requested %d times, want 1", n)
	}

	now = now.Add(borderTTL)
	service.now = func() time.Time { return now }
	if code := get(t, handler, "/api/border/queues?point=brest", nil); code != http.StatusOK {
		t.Fatalf("after TTL: status = %d, want 200", code)
	}
	if n := fake.requests.Load(); n != 2 {
		t.Errorf("upstream requested %d times, want 2", n)
	}
}

func TestBorderQueuesServesCacheAfterFailure(t *testing.T) {
	fake := &fakeGPK{}
	handler, service := newBorderTestServer(t, fake)
	now := service.now()

	var first borderQueuesResponse
	if code := get(t, handler, "/api/border/queues?point=brest", &first); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}

	fake.failing.Store(true)
	now = now.Add(borderTTL + time.Second)
	service.now = func() time.Time { return now }
	var stale borderQueuesResponse
	if code := get(t, handler, "/api/border/queues?point=brest", &stale); code != http.StatusOK {
		t.Fatalf("refresh failed: status = %d, want the cached records with 200", code)
	}
	if len(stale.Records) != len(first.Records) || stale.UpdatedAt != first.UpdatedAt {
		t.Errorf("cached response = %+v, want records and updatedAt from %+v", stale, first)
	}

	// While backing off, the cached records are served without asking again.
	before := fake.requests.Load()
	if code := get(t, handler, "/api/border/queues?point=brest", nil); code != http.StatusOK {
		t.Fatalf("during back-off: status = %d, want 200", code)
	}
	if n := fake.requests.Load(); n != before {
		t.Errorf("upstream requested %d times during back-off, want %d", n, before)
	}
}

func TestBorderQueuesEmptyAndUnavailable(t *testing.T) {
	fake := &fakeGPK{}
	fake.respond(func(_, _ string) string {
		return `{"isSuccess":true,"responseStatus":"","ITEMS":[]}`
	})
	handler, _ := newBorderTestServer(t, fake)

	var empty borderQueuesResponse
	if code := get(t, handler, "/api/border/queues?point=brest", &empty); code != http.StatusOK {
		t.Fatalf("empty: status = %d, want 200", code)
	}
	if empty.Records == nil || len(empty.Records) != 0 {
		t.Errorf("empty records = %#v, want []", empty.Records)
	}

	// The JSON needs an empty array, not null.
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/border/queues?point=brest&date=2026-12-22", nil))
	if !strings.Contains(rec.Body.String(), `"records":[]`) {
		t.Errorf("empty response body = %s, want records:[]", rec.Body.String())
	}

	failing := &fakeGPK{}
	failing.failing.Store(true)
	failingHandler, _ := newBorderTestServer(t, failing)
	if code := get(t, failingHandler, "/api/border/queues?point=brest", nil); code != http.StatusBadGateway {
		t.Errorf("upstream failure: status = %d, want 502", code)
	}

	if code := get(t, newTestServer(), "/api/border/queues?point=brest", nil); code != http.StatusServiceUnavailable {
		t.Errorf("unconfigured: status = %d, want 503", code)
	}
}

func TestBorderQueuesBadRequests(t *testing.T) {
	handler, _ := newBorderTestServer(t, &fakeGPK{})
	for _, target := range []string{
		"/api/border/queues",
		"/api/border/queues?point=unknown",
		"/api/border/queues?point=brest&date=21.12.2026",
	} {
		if code := get(t, handler, target, nil); code != http.StatusBadRequest {
			t.Errorf("%s: status = %d, want 400", target, code)
		}
	}
}

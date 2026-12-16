package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// fakeFrankfurterRate is the rate the fake API reports for a pair on a day.
func fakeFrankfurterRate(base, quote string, day time.Time) float64 {
	return 1 + float64(len(base)+len(quote))/100 + float64(day.YearDay())/1000
}

type fakeFrankfurter struct {
	requests atomic.Int32
	down     atomic.Bool
	// unpublished is a YYYY-MM-DD day the fake has no rate for yet.
	unpublished atomic.Value
}

func (f *fakeFrankfurter) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.requests.Add(1)
	if f.down.Load() {
		http.Error(w, "down", http.StatusServiceUnavailable)
		return
	}
	query := r.URL.Query()

	switch {
	case strings.HasPrefix(r.URL.Path, "/rate/"):
		parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/rate/"), "/")
		if len(parts) != 2 {
			http.NotFound(w, r)
			return
		}
		base, quote := parts[0], parts[1]
		day, err := time.Parse(dateLayout, query.Get("date"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		if f.unpublished.Load() == query.Get("date") {
			http.NotFound(w, r)
			return
		}
		fmt.Fprintf(w, `{"date":%q,"base":%q,"quote":%q,"rate":%v}`,
			query.Get("date"), base, quote, fakeFrankfurterRate(base, quote, day))

	case r.URL.Path == "/rates":
		from, errFrom := time.Parse(dateLayout, query.Get("from"))
		to, errTo := time.Parse(dateLayout, query.Get("to"))
		base, quote := query.Get("base"), query.Get("quotes")
		if errFrom != nil || errTo != nil || base == "" || quote == "" {
			http.Error(w, "bad request", http.StatusUnprocessableEntity)
			return
		}
		var rows []string
		for day := from; !day.After(to); day = day.AddDate(0, 0, 1) {
			rows = append(rows, fmt.Sprintf(`{"date":"%s","base":%q,"quote":%q,"rate":%v}`,
				day.Format(dateLayout), base, quote, fakeFrankfurterRate(base, quote, day)))
		}
		fmt.Fprintf(w, "[%s]", strings.Join(rows, ","))

	default:
		http.NotFound(w, r)
	}
}

func newFrankfurterTestServer(t *testing.T) (http.Handler, *fakeFrankfurter) {
	t.Helper()
	fake := &fakeFrankfurter{}
	upstream := httptest.NewServer(fake)
	t.Cleanup(upstream.Close)

	frankfurter := newFrankfurterProvider(newFrankfurterClient(upstream.URL))
	frankfurter.now = func() time.Time { return time.Date(2026, time.November, 5, 12, 0, 0, 0, time.UTC) }

	return newServer(frankfurter, &mockProvider{store: newRateStore(historyStart, testLatest)}).routes(), fake
}

func TestFrankfurterRateOnDate(t *testing.T) {
	handler, _ := newFrankfurterTestServer(t)
	day := time.Date(2025, time.October, 10, 0, 0, 0, 0, time.UTC)

	var got latestRateResponse
	if code := get(t, handler, "/api/rates/latest?base=EUR&quote=USD&date=2025-10-10", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if want := roundSignificant(fakeFrankfurterRate("EUR", "USD", day), 6); got.Rate != want {
		t.Errorf("rate = %v, want %v", got.Rate, want)
	}
	if got.Base != "EUR" || got.Quote != "USD" || got.Date != "2025-10-10" || got.Source != frankfurterSource {
		t.Errorf("got %+v", got)
	}
}

func TestFrankfurterLatestIsTodayInUTC(t *testing.T) {
	handler, _ := newFrankfurterTestServer(t)
	var got latestRateResponse
	if code := get(t, handler, "/api/rates/latest?base=EUR&quote=USD", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if got.Date != "2026-11-05" {
		t.Errorf("date = %s, want 2026-11-05", got.Date)
	}
}

func TestFrankfurterLatestFallsBackToYesterday(t *testing.T) {
	handler, fake := newFrankfurterTestServer(t)
	fake.unpublished.Store("2026-11-05")

	var got latestRateResponse
	if code := get(t, handler, "/api/rates/latest?base=EUR&quote=USD", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	yesterday := time.Date(2026, time.November, 4, 0, 0, 0, 0, time.UTC)
	if got.Date != "2026-11-04" || got.Rate != roundSignificant(fakeFrankfurterRate("EUR", "USD", yesterday), 6) {
		t.Errorf("got %+v, want the rate for 2026-11-04", got)
	}

	// An explicit date gets no fallback.
	if code := get(t, handler, "/api/rates/latest?base=EUR&quote=USD&date=2026-11-05", nil); code != http.StatusNotFound {
		t.Errorf("status = %d, want 404", code)
	}
}

func TestFrankfurterHistory(t *testing.T) {
	handler, _ := newFrankfurterTestServer(t)

	var got rateHistoryResponse
	code := get(t, handler, "/api/rates/history?base=EUR&quote=USD&from=2026-01-01&to=2026-01-10", &got)
	if code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if len(got.Points) != 10 {
		t.Fatalf("got %d points, want 10", len(got.Points))
	}
	firstDay := time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC)
	if got.Points[0].Date != "2026-01-01" || got.Points[0].Rate != roundSignificant(fakeFrankfurterRate("EUR", "USD", firstDay), 6) {
		t.Errorf("first point = %+v", got.Points[0])
	}
	if got.Source != frankfurterSource || got.From != "2026-01-01" || got.To != "2026-01-10" {
		t.Errorf("got %+v", got)
	}
}

func TestFrankfurterUnavailable(t *testing.T) {
	handler, fake := newFrankfurterTestServer(t)
	fake.down.Store(true)

	for _, target := range []string{
		"/api/rates/latest?base=EUR&quote=USD",
		"/api/rates/history?base=EUR&quote=USD&range=30d",
	} {
		if code := get(t, handler, target, nil); code != http.StatusBadGateway {
			t.Errorf("%s: status = %d, want 502", target, code)
		}
	}
}

func TestFrankfurterRejectsDaysBeforeCoverage(t *testing.T) {
	handler, _ := newFrankfurterTestServer(t)
	if code := get(t, handler, "/api/rates/latest?base=EUR&quote=USD&date=1998-12-31", nil); code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", code)
	}
}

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

// Rows out of time order, with the header's th cells, an empty route number and tickets, tickets that
// are not a number, an invalid time and a row with the wrong number of cells.
const fakeBusPage = `<html>
<body>
  <div id="page">
    <table>
      <tr>
        <th colspan="2">Сегодня 13 декабря 2026 воскресенье 00:22</th>
        <th>ВРЕМЯ<br/>ОТПРАВ-Я</th>
        <th>СВОБ<br/>МЕСТ</th>
        <th>ПЛАТ<br/>ФОРМА</th>
      </tr>
      <tr><td> </td><td>МИНСК АВ-КАУНАС АВ</td><td>00:30</td><td> </td><td>7</td></tr>
      <tr><td>300Э</td><td>МИНСК АВ-НАЦ АЭРОПОРТ МИНС</td><td>01:00</td><td>40</td><td>2</td></tr>
      <tr><td>4705ЭК(ТК)</td><td>МИНСК АВ-ВОРОНОВО АС</td><td>03:00</td><td> </td><td>11</td></tr>
      <tr><td>1</td><td>МИНСК АВ&#8212;ТЕСТ &amp; КО</td><td>02:15</td><td>abc</td><td> </td></tr>
      <tr><td>9</td><td>МИНСК АВ-НИКУДА</td><td>25:00</td><td>1</td><td>1</td></tr>
      <tr><td>1</td><td>МИНСК АВ-НЕПОЛНАЯ</td><td>04:00</td></tr>
    </table>
  </div>
</body>
</html>`

type fakeMinsktrans struct {
	requests atomic.Int32
	failing  atomic.Bool
	mu       sync.Mutex
	page     string
}

func (f *fakeMinsktrans) setPage(page string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.page = page
}

func (f *fakeMinsktrans) ServeHTTP(w http.ResponseWriter, _ *http.Request) {
	f.requests.Add(1)
	if f.failing.Load() {
		http.Error(w, "down", http.StatusInternalServerError)
		return
	}
	f.mu.Lock()
	page := f.page
	f.mu.Unlock()
	if page == "" {
		page = fakeBusPage
	}
	fmt.Fprint(w, page)
}

// busPage builds a timetable page from table rows.
func busPage(rows ...string) string {
	return `<html><body><table>
<tr><th colspan="2">Сегодня 13 декабря 2026 воскресенье 09:00</th><th>ВРЕМЯ</th><th>МЕСТ</th><th>ФОРМА</th></tr>` +
		strings.Join(rows, "") + `</table></body></html>`
}

func busRow(number, route, clock string) string {
	return fmt.Sprintf(`<tr><td>%s</td><td>%s</td><td>%s</td><td>1</td><td>1</td></tr>`, number, route, clock)
}

// newBusTestServer wires a bus service to a fake Minsktrans and returns it with the handler.
func newBusTestServer(t *testing.T, fake *fakeMinsktrans) (http.Handler, *busService) {
	t.Helper()
	upstream := httptest.NewServer(fake)
	t.Cleanup(upstream.Close)

	service := newBusService(newBusClient(upstream.URL))
	srv := newServer()
	srv.bus = service
	return srv.routes(), service
}

func TestParseBusDepartures(t *testing.T) {
	departures := parseBusDepartures(fakeBusPage)
	if len(departures) != 4 {
		t.Fatalf("parsed %d departures, want 4: %+v", len(departures), departures)
	}

	first := departures[0]
	if first.Number != "" || first.Route != "МИНСК АВ-КАУНАС АВ" || first.Time != "00:30" ||
		first.Tickets != nil || first.Platform != "7" {
		t.Errorf("first departure = %+v", first)
	}

	second := departures[1]
	if second.Number != "300Э" || second.Time != "01:00" || second.Tickets == nil || *second.Tickets != 40 {
		t.Errorf("second departure = %+v", second)
	}
	if second.Platform != "2" {
		t.Errorf("second platform = %q, want 2", second.Platform)
	}

	third := departures[2]
	if third.Route != "МИНСК АВ—ТЕСТ & КО" || third.Tickets != nil || third.Platform != "" {
		t.Errorf("third departure = %+v", third)
	}

	// Sorted by departure time even though the table was not.
	if departures[3].Time != "03:00" {
		t.Errorf("last departure = %+v, want the 03:00 one", departures[3])
	}
}

func TestBusSchedule(t *testing.T) {
	fake := &fakeMinsktrans{}
	handler, service := newBusTestServer(t, fake)
	// The fake page is for 13 December; a fixed clock keeps its departures from ageing out.
	now := time.Date(2026, time.December, 13, 0, 0, 0, 0, minskZone)
	service.now = func() time.Time { return now }

	var got busScheduleResponse
	if code := get(t, handler, "/api/bus/schedule", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if len(got.Departures) != 4 {
		t.Fatalf("got %d departures, want 4", len(got.Departures))
	}
	if got.Departures[1].Number != "300Э" || got.Departures[1].Route != "МИНСК АВ-НАЦ АЭРОПОРТ МИНС" {
		t.Errorf("departure = %+v", got.Departures[1])
	}
	if got.UpdatedAt.IsZero() {
		t.Error("updatedAt is zero")
	}
	if got.Source != busSource {
		t.Errorf("source = %+v", got.Source)
	}
}

func TestBusScheduleIsCached(t *testing.T) {
	fake := &fakeMinsktrans{}
	handler, service := newBusTestServer(t, fake)
	now := time.Date(2026, time.December, 13, 0, 0, 0, 0, minskZone)
	service.now = func() time.Time { return now }

	for range 3 {
		if code := get(t, handler, "/api/bus/schedule", nil); code != http.StatusOK {
			t.Fatalf("status = %d, want 200", code)
		}
	}
	if n := fake.requests.Load(); n != 1 {
		t.Errorf("upstream requested %d times, want 1", n)
	}

	now = now.Add(busTTL)
	if code := get(t, handler, "/api/bus/schedule", nil); code != http.StatusOK {
		t.Fatalf("after a minute: status = %d, want 200", code)
	}
	if n := fake.requests.Load(); n != 2 {
		t.Errorf("upstream requested %d times, want 2", n)
	}
}

func TestBusScheduleServesCacheAfterFailure(t *testing.T) {
	fake := &fakeMinsktrans{}
	handler, service := newBusTestServer(t, fake)
	now := time.Date(2026, time.December, 13, 0, 0, 0, 0, minskZone)
	service.now = func() time.Time { return now }

	var first busScheduleResponse
	if code := get(t, handler, "/api/bus/schedule", &first); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}

	fake.failing.Store(true)
	now = now.Add(busTTL + time.Second)
	var stale busScheduleResponse
	if code := get(t, handler, "/api/bus/schedule", &stale); code != http.StatusOK {
		t.Fatalf("refresh failed: status = %d, want the cached board with 200", code)
	}
	if len(stale.Departures) != len(first.Departures) {
		t.Errorf("cached departures = %d, want %d", len(stale.Departures), len(first.Departures))
	}

	// While backing off, the cached board is served without asking again.
	before := fake.requests.Load()
	if code := get(t, handler, "/api/bus/schedule", nil); code != http.StatusOK {
		t.Fatalf("during back-off: status = %d, want 200", code)
	}
	if n := fake.requests.Load(); n != before {
		t.Errorf("upstream requested %d times during back-off, want %d", n, before)
	}
}

func TestBusScheduleKeepsRecentlyDeparted(t *testing.T) {
	fake := &fakeMinsktrans{}
	handler, service := newBusTestServer(t, fake)
	now := time.Date(2026, time.December, 13, 9, 0, 0, 0, minskZone)
	service.now = func() time.Time { return now }

	fake.setPage(busPage(
		busRow("", "МИНСК АВ-КАУНАС АВ", "08:30"),
		busRow("", "МИНСК АВ-ВИЛЬНЮС АВ", "08:50"),
		busRow("300Э", "МИНСК АВ-НАЦ АЭРОПОРТ МИНС", "09:10"),
		busRow("", "МИНСК АВ-ВАРШАВА АВ", "09:40"),
	))

	var first busScheduleResponse
	if code := get(t, handler, "/api/bus/schedule", &first); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if len(first.Departures) != 4 {
		t.Fatalf("first board has %d departures, want 4", len(first.Departures))
	}
	if !first.Departures[0].Past || !first.Departures[1].Past || first.Departures[2].Past {
		t.Errorf("first board past flags = %+v", first.Departures)
	}

	// The next refresh at 09:30 no longer has the 08:30 or 08:50 buses. The 08:30 one has now been
	// gone for over an hour and must be dropped; 08:50 and 09:10 stay as past routes; 09:10 is taken
	// from the new board, not duplicated from the cache.
	now = now.Add(busTTL + time.Second)
	fake.setPage(busPage(
		busRow("300Э", "МИНСК АВ-НАЦ АЭРОПОРТ МИНС", "09:10"),
		busRow("", "МИНСК АВ-ВАРШАВА АВ", "09:40"),
	))

	var second busScheduleResponse
	if code := get(t, handler, "/api/bus/schedule", &second); code != http.StatusOK {
		t.Fatalf("refresh: status = %d, want 200", code)
	}
	wantTimes := []string{"08:50", "09:10", "09:40"}
	if len(second.Departures) != len(wantTimes) {
		t.Fatalf("second board has %d departures, want %d: %+v",
			len(second.Departures), len(wantTimes), second.Departures)
	}
	for i, want := range wantTimes {
		got := second.Departures[i]
		if got.Time != want {
			t.Errorf("departure %d = %s, want %s", i, got.Time, want)
		}
	}
	if !second.Departures[0].Past || !second.Departures[1].Past || second.Departures[2].Past {
		t.Errorf("second board past flags = %+v", second.Departures)
	}
	if second.Departures[0].DepartsAt.IsZero() {
		t.Error("departsAt is zero")
	}
}

func TestBusScheduleUnavailable(t *testing.T) {
	fake := &fakeMinsktrans{}
	fake.failing.Store(true)
	handler, _ := newBusTestServer(t, fake)
	if code := get(t, handler, "/api/bus/schedule", nil); code != http.StatusBadGateway {
		t.Errorf("status = %d, want 502", code)
	}

	if code := get(t, newTestServer(), "/api/bus/schedule", nil); code != http.StatusServiceUnavailable {
		t.Errorf("unconfigured: status = %d, want 503", code)
	}
}

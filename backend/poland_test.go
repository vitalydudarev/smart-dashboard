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

// Mirrors the rows of granica.gov.pl's Belarus waiting-time table: six crossings per row, with
// empty cells for crossings or categories the page has no data for.
const fakePolandPage = `<html><body><table>
<tr>
  <td align="center"><strong>&nbsp;Kuźnica&nbsp;</strong></td>
  <td align="center"><strong>&nbsp;Bobrowniki&nbsp;</strong></td>
  <td align="center"><strong>&nbsp;Połowce&nbsp;</strong></td>
  <td align="center"><strong>&nbsp;Koroszczyn&nbsp;<br/>&nbsp;(Kukuryki)&nbsp;</strong></td>
  <td align="center"><strong>&nbsp;Terespol&nbsp;</strong></td>
  <td align="center"><strong>&nbsp;Sławatycze&nbsp;</strong></td>
</tr>
<tr><td class="p-3" colspan="2"><img src="/images/ciezarowka.png" alt="image TRUCKS"/>Estimated waiting time [h]</td>
  <td align="center" class="dane" bgcolor="#CCCCCC">&nbsp;</td>
  <td align="center" class="dane">0:00&nbsp;</td>
  <td align="center" class="dane" bgcolor="#CCCCCC">&nbsp;</td>
  <td align="center" class="dane1">7:00&nbsp;</td>
  <td align="center" class="dane1" bgcolor="#CCCCCC">&nbsp;</td>
  <td align="center" class="dane1" bgcolor="#CCCCCC">&nbsp;</td>
</tr>
<tr><td class="p-3" colspan="2"><img src="/images/autokar.png" alt="image BUSES"/>Estimated waiting time [h]</td>
  <td align="center" class="dane" bgcolor="#CCCCCC">&nbsp;</td>
  <td align="center" class="dane">0:30&nbsp;</td>
  <td align="center" class="dane" bgcolor="#CCCCCC">&nbsp;</td>
  <td align="center" class="dane" bgcolor="#CCCCCC">&nbsp;</td>
  <td align="center" class="dane">4:00&nbsp;</td>
  <td align="center" class="dane" bgcolor="#CCCCCC">&nbsp;</td>
</tr>
<tr><td class="p-3" colspan="2"><img src="/images/osobowy.png" alt="image CARS"/>Estimated waiting time [h]</td>
  <td align="center" class="dane">3:00&nbsp;</td>
  <td align="center" class="dane">0:00&nbsp;</td>
  <td align="center" class="dane" bgcolor="#CCCCCC">&nbsp;</td>
  <td align="center" class="dane1" bgcolor="#CCCCCC">&nbsp;</td>
  <td align="center" class="dane1">3:00&nbsp;</td>
  <td align="center" class="dane1" bgcolor="#CCCCCC">&nbsp;</td>
</tr>
<tr>
  <td>Time of the update:</td>
  <td align="center" class="niebieski"> 14:08</td>
  <td align="center" class="niebieski"> 13:02</td>
  <td align="center" class="niebieski"> </td>
  <td align="center" class="niebieski"> 13:06</td>
  <td align="center" class="niebieski"> 13:10</td>
  <td align="center" class="niebieski"> </td>
</tr>
</table>
<table><tr><td></td><td>2026-12-21 1/4 day shift</td><td></td></tr></table>
</body></html>`

type fakeGranica struct {
	requests atomic.Int32
	failing  atomic.Bool

	mu   sync.Mutex
	path string
	ua   string
	page func() string
}

func (f *fakeGranica) setPage(page func() string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.page = page
}

func (f *fakeGranica) lastRequest() (path, ua string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.path, f.ua
}

func (f *fakeGranica) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.requests.Add(1)
	f.mu.Lock()
	f.path = r.URL.Path
	f.ua = r.Header.Get("User-Agent")
	page := f.page
	f.mu.Unlock()

	if f.failing.Load() {
		http.Error(w, "down", http.StatusInternalServerError)
		return
	}
	if page != nil {
		fmt.Fprint(w, page())
		return
	}
	fmt.Fprint(w, fakePolandPage)
}

func newPolandTestServer(t *testing.T, fake *fakeGranica) (http.Handler, *polandService) {
	t.Helper()
	upstream := httptest.NewServer(fake)
	t.Cleanup(upstream.Close)

	service := newPolandService(newPolandClient(upstream.URL))
	service.now = func() time.Time { return time.Date(2026, time.December, 21, 12, 0, 0, 0, time.UTC) }
	srv := newServer()
	srv.poland = service
	return srv.routes(), service
}

func wantHours(t *testing.T, name string, got *float64, want float64) {
	t.Helper()
	if got == nil {
		t.Errorf("%s = nil, want %v", name, want)
		return
	}
	if *got != want {
		t.Errorf("%s = %v, want %v", name, *got, want)
	}
}

func TestParsePolandWaits(t *testing.T) {
	points, date, err := parsePolandWaits(fakePolandPage)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if date != "2026-12-21" {
		t.Errorf("date = %q, want 2026-12-21", date)
	}
	if len(points) != 4 {
		t.Fatalf("parsed %d points, want 4: %+v", len(points), points)
	}

	byPoint := map[string]polandWait{}
	for _, point := range points {
		byPoint[point.Point] = point
	}

	bruzgi := byPoint["bruzgi"]
	if bruzgi.Trucks != nil || bruzgi.Buses != nil {
		t.Errorf("bruzgi = %+v, want no truck or bus data", bruzgi)
	}
	wantHours(t, "bruzgi cars", bruzgi.Cars, 3)
	if bruzgi.UpdatedTime != "14:08" {
		t.Errorf("bruzgi update = %q, want 14:08", bruzgi.UpdatedTime)
	}

	berestovitsa := byPoint["berestovitsa"]
	wantHours(t, "berestovitsa trucks", berestovitsa.Trucks, 0)
	wantHours(t, "berestovitsa cars", berestovitsa.Cars, 0)
	wantHours(t, "berestovitsa buses", berestovitsa.Buses, 0.5)
	if berestovitsa.UpdatedTime != "13:02" {
		t.Errorf("berestovitsa update = %q, want 13:02", berestovitsa.UpdatedTime)
	}

	kozlovichi := byPoint["kozlovichi"]
	wantHours(t, "kozlovichi trucks", kozlovichi.Trucks, 7)
	if kozlovichi.Cars != nil || kozlovichi.Buses != nil {
		t.Errorf("kozlovichi = %+v, want no car or bus data", kozlovichi)
	}
	if kozlovichi.UpdatedTime != "13:06" {
		t.Errorf("kozlovichi update = %q, want 13:06", kozlovichi.UpdatedTime)
	}

	brest := byPoint["brest"]
	if brest.Trucks != nil {
		t.Errorf("brest trucks = %v, want nil", *brest.Trucks)
	}
	wantHours(t, "brest cars", brest.Cars, 3)
	wantHours(t, "brest buses", brest.Buses, 4)
	if brest.UpdatedTime != "13:10" {
		t.Errorf("brest update = %q, want 13:10", brest.UpdatedTime)
	}
}

func TestParsePolandWaitsErrors(t *testing.T) {
	if _, _, err := parsePolandWaits(`<html><body>no table here</body></html>`); err == nil {
		t.Error("page without the table: want an error")
	}
	if got := parsePolandHours(""); got != nil {
		t.Errorf("empty = %v, want nil", *got)
	}
	if got := parsePolandHours("-"); got != nil {
		t.Errorf("- = %v, want nil", *got)
	}
	wantHours(t, "decimal", parsePolandHours("1.5"), 1.5)
	wantHours(t, "hour and minutes", parsePolandHours("0:45"), 0.75)
	if got := parsePolandHours("bad"); got != nil {
		t.Errorf("bad = %v, want nil", *got)
	}
}

func TestPolandWaits(t *testing.T) {
	fake := &fakeGranica{}
	handler, _ := newPolandTestServer(t, fake)

	var got polandWaitsResponse
	if code := get(t, handler, "/api/border/poland", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if got.Date != "2026-12-21" || len(got.Points) != 4 {
		t.Errorf("got date %q with %d points: %+v", got.Date, len(got.Points), got.Points)
	}
	if got.UpdatedAt.IsZero() {
		t.Error("updatedAt is zero")
	}
	if got.Source != polandSource {
		t.Errorf("source = %+v", got.Source)
	}

	path, ua := fake.lastRequest()
	if path != polandWaitsPath {
		t.Errorf("upstream path = %q, want %q", path, polandWaitsPath)
	}
	if !strings.Contains(ua, "Mozilla/5.0") {
		t.Errorf("upstream User-Agent = %q", ua)
	}
}

func TestPolandWaitsIsCached(t *testing.T) {
	fake := &fakeGranica{}
	handler, service := newPolandTestServer(t, fake)
	now := service.now()

	for range 3 {
		if code := get(t, handler, "/api/border/poland", nil); code != http.StatusOK {
			t.Fatalf("status = %d, want 200", code)
		}
	}
	if n := fake.requests.Load(); n != 1 {
		t.Errorf("upstream requested %d times, want 1", n)
	}

	now = now.Add(polandTTL)
	service.now = func() time.Time { return now }
	if code := get(t, handler, "/api/border/poland", nil); code != http.StatusOK {
		t.Fatalf("after TTL: status = %d, want 200", code)
	}
	if n := fake.requests.Load(); n != 2 {
		t.Errorf("upstream requested %d times, want 2", n)
	}
}

func TestPolandWaitsServesCacheAfterFailure(t *testing.T) {
	fake := &fakeGranica{}
	handler, service := newPolandTestServer(t, fake)
	now := service.now()

	var first polandWaitsResponse
	if code := get(t, handler, "/api/border/poland", &first); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}

	fake.failing.Store(true)
	now = now.Add(polandTTL + time.Second)
	service.now = func() time.Time { return now }
	var stale polandWaitsResponse
	if code := get(t, handler, "/api/border/poland", &stale); code != http.StatusOK {
		t.Fatalf("refresh failed: status = %d, want the cached page with 200", code)
	}
	if len(stale.Points) != len(first.Points) || stale.UpdatedAt != first.UpdatedAt {
		t.Errorf("cached response = %+v, want points and updatedAt from %+v", stale, first)
	}

	before := fake.requests.Load()
	if code := get(t, handler, "/api/border/poland", nil); code != http.StatusOK {
		t.Fatalf("during back-off: status = %d, want 200", code)
	}
	if n := fake.requests.Load(); n != before {
		t.Errorf("upstream requested %d times during back-off, want %d", n, before)
	}
}

func TestPolandWaitsUnavailable(t *testing.T) {
	fake := &fakeGranica{}
	fake.failing.Store(true)
	handler, _ := newPolandTestServer(t, fake)
	if code := get(t, handler, "/api/border/poland", nil); code != http.StatusBadGateway {
		t.Errorf("upstream failure: status = %d, want 502", code)
	}

	bad := &fakeGranica{}
	bad.setPage(func() string { return `<html><body>no table</body></html>` })
	badHandler, _ := newPolandTestServer(t, bad)
	if code := get(t, badHandler, "/api/border/poland", nil); code != http.StatusBadGateway {
		t.Errorf("missing table: status = %d, want 502", code)
	}

	if code := get(t, newTestServer(), "/api/border/poland", nil); code != http.StatusServiceUnavailable {
		t.Errorf("unconfigured: status = %d, want 503", code)
	}
}

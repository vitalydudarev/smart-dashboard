package main

import (
	"cmp"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func sameFloat(a, b *float64) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

// Minsk and Barysaŭ are close to each other; Berlin is far from both. Uzda has no coordinates.
const fakeCities = `{
"BY":[
 {"country":"BY","id":26850,"name":"Минск","lat":53.93,"lng":27.63,"timezone":3,"icao":"UMMS"},
 {"country":"BY","id":26759,"name":"Борисов","lat":54.23,"lng":28.5,"timezone":3,"icao":null},
 {"country":"BY","id":1,"name":"Узда","lat":null,"lng":null,"timezone":3,"icao":null}
],
"DE":[{"country":"DE","id":10384,"name":"Берлин","lat":52.468,"lng":13.402,"timezone":2,"icao":"EDDB"}]
}`

// Two days, listed out of order, the second under the first day's key so the records' own times
// (ccc) rather than the keys order them.
const fakeForecast = `{
"Mon Nov 09 2026 00:00:00 GMT+0000 (Coordinated Universal Time)":{
 "12":{"ccc":"2026-11-09T12:00:00.000Z","DATES":"2026-11-09T00:00:00.000Z","ADVANCE_TIME":12,"TMP":1,"PRECIP":0.5,"TypeWeather":"Ясно"},
 "0":{"ccc":"2026-11-09T00:00:00.000Z","DATES":"2026-11-09T00:00:00.000Z","ADVANCE_TIME":0,"TMP":-2.5,"PRECIP":0,"TypeWeather":"Туман"}
},
"Sun Nov 08 2026 00:00:00 GMT+0000 (Coordinated Universal Time)":{
 "0":{"ccc":"2026-11-08T00:00:00.000Z","DATES":"2026-11-08T00:00:00.000Z","ADVANCE_TIME":0,"TMP":3,"PRECIP":1.2,"TypeWeather":"Облачно"},
 "12":{"ccc":"2026-11-08T12:00:00.000Z","DATES":"2026-11-08T00:00:00.000Z","ADVANCE_TIME":12,"TMP":4.5,"PRECIP":2.4,"TypeWeather":"Переменная облачность"}
}
}`

// Four 6-hourly records spanning two days, listed out of order. The endpoint stamps DATES with the
// Belarus offset written as "-03:00"; the wall-clock times are the UTC model times.
const fakeDetailedForecast = `{
"2026-11-08T12:00:00.000-03:00":{
 "30":{"DATES":"2026-11-08T12:00:00.000-03:00","ADVANCE_TIME":30,"TMP":-1,"PRECIP":1.1,"TypeWeather":"Дождь"},
 "12":{"DATES":"2026-11-08T12:00:00.000-03:00","ADVANCE_TIME":12,"TMP":2,"PRECIP":0,"TypeWeather":"Облачно"},
 "24":{"DATES":"2026-11-08T12:00:00.000-03:00","ADVANCE_TIME":24,"TMP":2.5,"PRECIP":0.6,"TypeWeather":"Ясно"},
 "18":{"DATES":"2026-11-08T12:00:00.000-03:00","ADVANCE_TIME":18,"TMP":1,"PRECIP":0.2,"TypeWeather":"Туман"}
}
}`

// Four hourly records, listed out of order; the first has no weather.
const fakeTwoDayForecast = `{
"Tue Dec 15 2026 00:00:00 GMT+0000 (Coordinated Universal Time)":{
 "2":{"DATES":"2026-12-15T00:00:00.000Z","ADVANCE_TIME":2,"TMP":-5,"PRECIP":0.4,"TypeWeather":"Облачно"},
 "0":{"DATES":"2026-12-15T00:00:00.000Z","ADVANCE_TIME":0,"TMP":-4,"PRECIP":0,"TypeWeather":null},
 "3":{"DATES":"2026-12-15T00:00:00.000Z","ADVANCE_TIME":3,"TMP":-6,"PRECIP":1.5,"TypeWeather":"Возможен снег"},
 "1":{"DATES":"2026-12-15T00:00:00.000Z","ADVANCE_TIME":1,"TMP":-4.5,"PRECIP":0.2,"TypeWeather":"Облачно"}
}
}`

// Out of name order. Глубокое has no reading; Нигде has no position.
const fakeMeteo10min = `[
 {"name":"Верхнедвинск","description":{"date":"2026-11-12T18:00:00.000+00:00","temperature":"-1.2°C","wind":"3 м/с, Ю-В","water":"97%","pressStation":"985 гПа [739 мм рт ст], падает ","pressSea":"1001 гПа [751 мм рт ст], падает "},"coordinates":[27.94,55.821]},
 {"name":"Браслав","description":{"date":"2026-11-12T18:00:00.000+00:00","temperature":"+0.9°C","wind":"5 м/с, Ю-В","water":"80%","pressStation":"978 гПа [733 мм рт ст], падает ","pressSea":"1000 гПа [750 мм рт ст], падает "},"coordinates":[27.021,55.642]},
 {"name":"Глубокое","description":{"date":"","temperature":"","water":""},"coordinates":[27.69,55.14]},
 {"name":"Нигде","description":{"date":"2026-11-12T18:00:00.000+00:00","temperature":"+1.0°C","water":"50%"},"coordinates":[]}
]`

type fakePogoda struct {
	citiesRequests           atomic.Int32
	factRequests             atomic.Int32
	forecastRequests         atomic.Int32
	detailedForecastRequests atomic.Int32
	twoDayForecastRequests   atomic.Int32
	failCities               atomic.Bool
	// Replace the radar and satellite lists when set.
	radars, satellites string
	// Station ids whose weather-fact request fails, or which report no temperature.
	failing, empty map[string]bool
}

func (f *fakePogoda) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if station, ok := strings.CutPrefix(r.URL.Path, "/numeric-weather/12/"); ok {
		f.forecastRequests.Add(1)
		switch {
		case f.failing[station]:
			http.Error(w, "down", http.StatusInternalServerError)
		case f.empty[station]:
			fmt.Fprint(w, `{}`)
		default:
			fmt.Fprint(w, fakeForecast)
		}
		return
	}
	if rest, ok := strings.CutPrefix(r.URL.Path, "/numeric-weather/6/"); ok {
		station, ok := strings.CutSuffix(rest, "/3")
		if !ok {
			http.NotFound(w, r)
			return
		}
		f.detailedForecastRequests.Add(1)
		switch {
		case f.failing[station]:
			http.Error(w, "down", http.StatusInternalServerError)
		case f.empty[station]:
			fmt.Fprint(w, `{}`)
		default:
			fmt.Fprint(w, fakeDetailedForecast)
		}
		return
	}
	if station, ok := strings.CutPrefix(r.URL.Path, "/numeric-weather/2/"); ok {
		f.twoDayForecastRequests.Add(1)
		switch {
		case f.failing[station]:
			http.Error(w, "down", http.StatusInternalServerError)
		case f.empty[station]:
			fmt.Fprint(w, `{}`)
		default:
			fmt.Fprint(w, fakeTwoDayForecast)
		}
		return
	}

	switch r.URL.Path {
	case "/maps/meteo-10min":
		fmt.Fprint(w, fakeMeteo10min)
	case "/radar/last":
		fmt.Fprint(w, cmp.Or(f.radars, `{"UMII":"Radar_26666_MAP_PHEN_20261108_1120.png","UMMN":"Radar_26850_MAP_PHEN_20261108_1120.png"}`))
	case "/satellite":
		fmt.Fprint(w, cmp.Or(f.satellites, `{"009":["009-202611081100.jpg","small_009-20261108.gif",4.36],"012":["012-202611081100.jpg","small_012-20261108.gif",2.69]}`))
	case "/weather-fact/all-cities":
		f.citiesRequests.Add(1)
		if f.failCities.Load() {
			http.Error(w, "down", http.StatusInternalServerError)
			return
		}
		fmt.Fprint(w, fakeCities)
	case "/weather-fact":
		f.factRequests.Add(1)
		station := r.URL.Query().Get("station")
		switch {
		case f.failing[station]:
			http.Error(w, "down", http.StatusInternalServerError)
		case f.empty[station]:
			fmt.Fprint(w, `{"d":"2026-11-07T13:00:00.000Z","t":null,"w":null}`)
		default:
			fmt.Fprintf(w, `{"d":"2026-11-07T13:00:00.000Z","t":3.8,"w":71,"pStation":998.8,"pSea":1026.5,"tend":2,"code":{"CodeW":4,"CutTypeW":"Дождь"},"speedWind":2,"speedWindMax":4.4,"vis_m":20000,"dirWind":275,"station":%s}`, station)
		}
	default:
		http.NotFound(w, r)
	}
}

func newWeatherTestServer(t *testing.T, fake *fakePogoda) http.Handler {
	t.Helper()
	upstream := httptest.NewServer(fake)
	t.Cleanup(upstream.Close)

	srv := newServer()
	srv.weather = newWeatherService(newPogodaClient(upstream.URL))
	return srv.routes()
}

func TestWeatherFromNearestStation(t *testing.T) {
	handler := newWeatherTestServer(t, &fakePogoda{})

	var got weatherResponse
	if code := get(t, handler, "/api/weather?lat=53.9&lng=27.56", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if got.Location.ID != 26850 || got.Location.Name != "Минск" || got.Location.Country != "BY" || got.Location.Lat != 53.93 || got.Location.Lng != 27.63 {
		t.Errorf("location = %+v, want Minsk at 53.93, 27.63", got.Location)
	}
	if got.Temperature != 3.8 || got.Humidity == nil || *got.Humidity != 71 || got.Condition != "Дождь" {
		t.Errorf("temperature = %v, humidity = %v, condition = %q", got.Temperature, got.Humidity, got.Condition)
	}
	if want := time.Date(2026, time.November, 7, 13, 0, 0, 0, time.UTC); !got.MeasuredAt.Equal(want) {
		t.Errorf("measuredAt = %v, want %v", got.MeasuredAt, want)
	}
	if got.Source != pogodaSource {
		t.Errorf("source = %+v", got.Source)
	}
}

func TestWeatherDefaultsToMinsk(t *testing.T) {
	var got weatherResponse
	if code := get(t, newWeatherTestServer(t, &fakePogoda{}), "/api/weather", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if got.Location.ID != 26850 {
		t.Errorf("location = %+v, want Minsk", got.Location)
	}
}

func TestWeatherFallsBackToNextNearestStation(t *testing.T) {
	handler := newWeatherTestServer(t, &fakePogoda{
		failing: map[string]bool{"26850": true},
		empty:   map[string]bool{"26759": true},
	})

	var got weatherResponse
	if code := get(t, handler, "/api/weather?lat=53.9&lng=27.56", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if got.Location.ID != 10384 {
		t.Errorf("location = %+v, want Berlin after Minsk failed and Barysaŭ had no data", got.Location)
	}
}

func TestWeatherUnavailable(t *testing.T) {
	all := map[string]bool{"26850": true, "26759": true, "10384": true}
	if code := get(t, newWeatherTestServer(t, &fakePogoda{failing: all}), "/api/weather", nil); code != http.StatusBadGateway {
		t.Errorf("all stations failing: status = %d, want 502", code)
	}

	fake := &fakePogoda{}
	fake.failCities.Store(true)
	handler := newWeatherTestServer(t, fake)
	for range 2 {
		if code := get(t, handler, "/api/weather", nil); code != http.StatusBadGateway {
			t.Errorf("cities failing: status = %d, want 502", code)
		}
	}
	if n := fake.citiesRequests.Load(); n != 1 {
		t.Errorf("cities requested %d times, want 1 while backing off", n)
	}
}

func TestWeatherCachesStations(t *testing.T) {
	fake := &fakePogoda{}
	handler := newWeatherTestServer(t, fake)
	for range 3 {
		get(t, handler, "/api/weather", nil)
	}
	if n := fake.citiesRequests.Load(); n != 1 {
		t.Errorf("cities requested %d times, want 1", n)
	}
}

func TestWeatherBadCoordinates(t *testing.T) {
	handler := newWeatherTestServer(t, &fakePogoda{})
	for _, target := range []string{"/api/weather?lat=91&lng=0", "/api/weather?lat=abc&lng=1", "/api/weather?lat=50"} {
		if code := get(t, handler, target, nil); code != http.StatusBadRequest {
			t.Errorf("%s: status = %d, want 400", target, code)
		}
	}
}

func TestWeatherStationsByDistance(t *testing.T) {
	handler := newWeatherTestServer(t, &fakePogoda{})

	// From Berlin, Berlin comes first and Barysaŭ, east of Minsk, last; Uzda has no coordinates.
	var got weatherStationsResponse
	if code := get(t, handler, "/api/weather/stations?lat=52.52&lng=13.405", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	var ids []int
	for _, station := range got.Stations {
		ids = append(ids, station.ID)
	}
	if want := []int{10384, 26850, 26759}; !slices.Equal(ids, want) {
		t.Errorf("station ids = %v, want %v", ids, want)
	}
	if got.Stations[0].DistanceKm > 10 || got.Stations[1].DistanceKm < 900 {
		t.Errorf("distances = %+v", got.Stations)
	}
	if got.Source != pogodaSource {
		t.Errorf("source = %+v", got.Source)
	}

	if code := get(t, handler, "/api/weather/stations?lat=abc&lng=1", nil); code != http.StatusBadRequest {
		t.Errorf("bad coordinates: status = %d, want 400", code)
	}
}

func TestStationWeather(t *testing.T) {
	fake := &fakePogoda{
		failing: map[string]bool{"26759": true},
		empty:   map[string]bool{"10384": true},
	}
	handler := newWeatherTestServer(t, fake)

	var got weatherResponse
	if code := get(t, handler, "/api/weather/stations/26850?lat=52.52&lng=13.405", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if got.Location.ID != 26850 || got.Temperature != 3.8 || got.Location.DistanceKm < 900 || got.Condition != "Дождь" {
		t.Errorf("got %+v, want Minsk about 950 km from Berlin", got)
	}

	for target, want := range map[string]int{
		"/api/weather/stations/10384": http.StatusNotFound,   // reports no temperature
		"/api/weather/stations/1":     http.StatusNotFound,   // has no coordinates
		"/api/weather/stations/99":    http.StatusNotFound,   // does not exist
		"/api/weather/stations/abc":   http.StatusBadRequest, // not an id
		"/api/weather/stations/26759": http.StatusBadGateway, // upstream fails
	} {
		if code := get(t, handler, target, nil); code != want {
			t.Errorf("%s: status = %d, want %d", target, code, want)
		}
	}
}

func TestStationWeatherCachesObservations(t *testing.T) {
	fake := &fakePogoda{}
	handler := newWeatherTestServer(t, fake)
	for range 3 {
		get(t, handler, "/api/weather/stations/26850", nil)
	}
	get(t, handler, "/api/weather", nil)
	if n := fake.factRequests.Load(); n != 1 {
		t.Errorf("weather fact requested %d times, want 1", n)
	}
}

func TestStationForecast(t *testing.T) {
	fake := &fakePogoda{
		failing: map[string]bool{"26759": true},
		empty:   map[string]bool{"10384": true},
	}
	handler := newWeatherTestServer(t, fake)

	var got forecastResponse
	for range 2 {
		if code := get(t, handler, "/api/weather/stations/26850/forecast", &got); code != http.StatusOK {
			t.Fatalf("status = %d, want 200", code)
		}
	}
	if n := fake.forecastRequests.Load(); n != 2 {
		t.Errorf("forecast requested %d times, want 2 (no caching)", n)
	}

	f := func(v float64) *float64 { return &v }
	at := func(day, hour int) time.Time { return time.Date(2026, 11, day, hour, 0, 0, 0, time.UTC) }
	want := []forecastRecordJSON{
		{Date: at(8, 0), Temp: f(3), Precip: f(1.2), Description: "Облачно"},
		{Date: at(8, 12), Temp: f(4.5), Precip: f(2.4), Description: "Переменная облачность"},
		{Date: at(9, 0), Temp: f(-2.5), Precip: f(0), Description: "Туман"},
		{Date: at(9, 12), Temp: f(1), Precip: f(0.5), Description: "Ясно"},
	}
	if len(got.Records) != len(want) {
		t.Fatalf("got %d records, want %d: %+v", len(got.Records), len(want), got.Records)
	}
	for i, record := range got.Records {
		w := want[i]
		if !record.Date.Equal(w.Date) || !sameFloat(record.Temp, w.Temp) || !sameFloat(record.Precip, w.Precip) || record.Description != w.Description {
			t.Errorf("record %d = %s (%v, precip %v, %q), want %s (%v, precip %v, %q)",
				i, record.Date.Format(time.RFC3339), record.Temp, record.Precip, record.Description,
				w.Date.Format(time.RFC3339), w.Temp, w.Precip, w.Description)
		}
	}

	for target, want := range map[string]int{
		"/api/weather/stations/10384/forecast": http.StatusNotFound,   // empty forecast
		"/api/weather/stations/99/forecast":    http.StatusNotFound,   // does not exist
		"/api/weather/stations/abc/forecast":   http.StatusBadRequest, // not an id
		"/api/weather/stations/26759/forecast": http.StatusBadGateway, // upstream fails
	} {
		if code := get(t, handler, target, nil); code != want {
			t.Errorf("%s: status = %d, want %d", target, code, want)
		}
	}
}

func TestStationDetailedForecast(t *testing.T) {
	fake := &fakePogoda{
		failing: map[string]bool{"26759": true},
		empty:   map[string]bool{"10384": true},
	}
	handler := newWeatherTestServer(t, fake)

	var got forecastResponse
	for range 2 {
		if code := get(t, handler, "/api/weather/stations/26850/forecast/detailed", &got); code != http.StatusOK {
			t.Fatalf("status = %d, want 200", code)
		}
	}
	if n := fake.detailedForecastRequests.Load(); n != 2 {
		t.Errorf("detailed forecast requested %d times, want 2 (no caching)", n)
	}
	if n := fake.forecastRequests.Load(); n != 0 {
		t.Errorf("12-hour forecast requested %d times, want 0", n)
	}

	f := func(v float64) *float64 { return &v }
	at := func(day, hour int) time.Time { return time.Date(2026, 11, day, hour, 0, 0, 0, time.UTC) }
	want := []forecastRecordJSON{
		{Date: at(8, 12), Temp: f(2), Precip: f(0), Description: "Облачно"},
		{Date: at(8, 18), Temp: f(1), Precip: f(0.2), Description: "Туман"},
		{Date: at(9, 0), Temp: f(2.5), Precip: f(0.6), Description: "Ясно"},
		{Date: at(9, 6), Temp: f(-1), Precip: f(1.1), Description: "Дождь"},
	}
	if len(got.Records) != len(want) {
		t.Fatalf("got %d records, want %d: %+v", len(got.Records), len(want), got.Records)
	}
	for i, record := range got.Records {
		w := want[i]
		if !record.Date.Equal(w.Date) || !sameFloat(record.Temp, w.Temp) || !sameFloat(record.Precip, w.Precip) || record.Description != w.Description {
			t.Errorf("record %d = %s (%v, precip %v, %q), want %s (%v, precip %v, %q)",
				i, record.Date.Format(time.RFC3339), record.Temp, record.Precip, record.Description,
				w.Date.Format(time.RFC3339), w.Temp, w.Precip, w.Description)
		}
	}

	for target, want := range map[string]int{
		"/api/weather/stations/10384/forecast/detailed": http.StatusNotFound,   // empty forecast
		"/api/weather/stations/99/forecast/detailed":    http.StatusNotFound,   // does not exist
		"/api/weather/stations/abc/forecast/detailed":   http.StatusBadRequest, // not an id
		"/api/weather/stations/26759/forecast/detailed": http.StatusBadGateway, // upstream fails
	} {
		if code := get(t, handler, target, nil); code != want {
			t.Errorf("%s: status = %d, want %d", target, code, want)
		}
	}
}

func TestStationTwoDayForecast(t *testing.T) {
	fake := &fakePogoda{
		failing: map[string]bool{"26759": true},
		empty:   map[string]bool{"10384": true},
	}
	handler := newWeatherTestServer(t, fake)

	var got forecastResponse
	for range 2 {
		if code := get(t, handler, "/api/weather/stations/26850/forecast/2-days", &got); code != http.StatusOK {
			t.Fatalf("status = %d, want 200", code)
		}
	}
	if n := fake.twoDayForecastRequests.Load(); n != 2 {
		t.Errorf("2-day forecast requested %d times, want 2 (no caching)", n)
	}
	if n := fake.forecastRequests.Load(); n != 0 {
		t.Errorf("12-hour forecast requested %d times, want 0", n)
	}
	if n := fake.detailedForecastRequests.Load(); n != 0 {
		t.Errorf("6-hour forecast requested %d times, want 0", n)
	}

	f := func(v float64) *float64 { return &v }
	at := func(hour int) time.Time { return time.Date(2026, 12, 15, hour, 0, 0, 0, time.UTC) }
	want := []forecastRecordJSON{
		{Date: at(0), Temp: f(-4), Precip: f(0)},
		{Date: at(1), Temp: f(-4.5), Precip: f(0.2), Description: "Облачно"},
		{Date: at(2), Temp: f(-5), Precip: f(0.4), Description: "Облачно"},
		{Date: at(3), Temp: f(-6), Precip: f(1.5), Description: "Возможен снег"},
	}
	if len(got.Records) != len(want) {
		t.Fatalf("got %d records, want %d: %+v", len(got.Records), len(want), got.Records)
	}
	for i, record := range got.Records {
		w := want[i]
		if !record.Date.Equal(w.Date) || !sameFloat(record.Temp, w.Temp) || !sameFloat(record.Precip, w.Precip) || record.Description != w.Description {
			t.Errorf("record %d = %s (%v, precip %v, %q), want %s (%v, precip %v, %q)",
				i, record.Date.Format(time.RFC3339), record.Temp, record.Precip, record.Description,
				w.Date.Format(time.RFC3339), w.Temp, w.Precip, w.Description)
		}
	}

	for target, want := range map[string]int{
		"/api/weather/stations/10384/forecast/2-days": http.StatusNotFound,   // empty forecast
		"/api/weather/stations/99/forecast/2-days":    http.StatusNotFound,   // does not exist
		"/api/weather/stations/abc/forecast/2-days":   http.StatusBadRequest, // not an id
		"/api/weather/stations/26759/forecast/2-days": http.StatusBadGateway, // upstream fails
	} {
		if code := get(t, handler, target, nil); code != want {
			t.Errorf("%s: status = %d, want %d", target, code, want)
		}
	}
}

func TestWeatherImages(t *testing.T) {
	handler := newWeatherTestServer(t, &fakePogoda{})
	for target, want := range map[string]struct{ url, takenAt string }{
		"/api/weather/radar":     {"https://pogoda.by/files/radars/static/26850/Radar_26850_MAP_PHEN_20261108_1120.png", "2026-11-08T11:20:00Z"},
		"/api/weather/satellite": {"https://pogoda.by/files/satellite/012-202611081100.jpg", "2026-11-08T11:00:00Z"},
	} {
		var got weatherImageResponse
		if code := get(t, handler, target, &got); code != http.StatusOK {
			t.Fatalf("%s: status = %d, want 200", target, code)
		}
		if got.URL != want.url || got.Source != pogodaSource || got.TakenAt == nil || got.TakenAt.Format(time.RFC3339) != want.takenAt {
			t.Errorf("%s: got %+v, want %+v", target, got, want)
		}
	}
}

func TestWeatherImagesWithoutTime(t *testing.T) {
	handler := newWeatherTestServer(t, &fakePogoda{
		radars:     `{"UMMN":"Radar_26850_MAP_PHEN.png"}`,
		satellites: `{"012":["012-latest.jpg"]}`,
	})
	for _, target := range []string{"/api/weather/radar", "/api/weather/satellite"} {
		var got weatherImageResponse
		if code := get(t, handler, target, &got); code != http.StatusOK {
			t.Fatalf("%s: status = %d, want 200", target, code)
		}
		if got.TakenAt != nil {
			t.Errorf("%s: takenAt = %v, want null", target, got.TakenAt)
		}
	}
}

func TestWeatherImagesMissing(t *testing.T) {
	handler := newWeatherTestServer(t, &fakePogoda{
		radars:     `{"UMII":"Radar_26666_MAP_PHEN_20261108_1120.png","UMMN":"../../etc/passwd"}`,
		satellites: `{"009":["009-202611081100.jpg"],"012":["small_012-20261108.gif",2.69]}`,
	})
	for _, target := range []string{"/api/weather/radar", "/api/weather/satellite"} {
		if code := get(t, handler, target, nil); code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404", target, code)
		}
	}
}

func TestWeatherMap(t *testing.T) {
	handler := newWeatherTestServer(t, &fakePogoda{})
	var got weatherMapResponse
	if code := get(t, handler, "/api/weather/map", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if got.Country != "BY" || len(got.Stations) != 3 {
		t.Fatalf("got %+v, want the three stations with a position", got)
	}
	braslav, verkhnedvinsk, glubokoe := got.Stations[0], got.Stations[1], got.Stations[2]
	if braslav.Name != "Браслав" || braslav.Lat != 55.642 || braslav.Lng != 27.021 ||
		braslav.Temperature == nil || *braslav.Temperature != 0.9 ||
		braslav.Humidity == nil || *braslav.Humidity != 80 ||
		braslav.MeasuredAt == nil || braslav.MeasuredAt.Format(time.RFC3339) != "2026-11-12T18:00:00Z" {
		t.Errorf("Браслав = %+v, want +0.9 °C, 80%% at 55.642, 27.021", braslav)
	}
	if glubokoe.Name != "Глубокое" || glubokoe.Temperature != nil || glubokoe.Humidity != nil || glubokoe.MeasuredAt != nil {
		t.Errorf("Глубокое = %+v, want no reading", glubokoe)
	}
	if verkhnedvinsk.Name != "Верхнедвинск" || verkhnedvinsk.Temperature == nil || *verkhnedvinsk.Temperature != -1.2 {
		t.Errorf("Верхнедвинск = %+v, want -1.2 °C", verkhnedvinsk)
	}
}

func TestParseMeteoNumber(t *testing.T) {
	for text, want := range map[string]float64{"+0.9°C": 0.9, "-12.4°C": -12.4, "0.0°C": 0, " 80% ": 80, "+1,5°C": 1.5} {
		unit := "°C"
		if strings.Contains(text, "%") {
			unit = "%"
		}
		if got := parseMeteoNumber(text, unit); got == nil || *got != want {
			t.Errorf("parseMeteoNumber(%q) = %v, want %v", text, got, want)
		}
	}
	for _, text := range []string{"", "°C", "н/д", "NaN°C"} {
		if got := parseMeteoNumber(text, "°C"); got != nil {
			t.Errorf("parseMeteoNumber(%q) = %v, want nil", text, *got)
		}
	}
}

func TestDistanceKm(t *testing.T) {
	// Minsk to Berlin is about 950 km.
	if d := distanceKm(53.9, 27.56, 52.52, 13.405); d < 940 || d > 960 {
		t.Errorf("distance = %v km", d)
	}
}

func TestForecastRecords(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	parse := func(t *testing.T, value string) pogodaTime {
		t.Helper()
		var d pogodaTime
		if err := d.UnmarshalJSON([]byte(`"` + value + `"`)); err != nil {
			t.Fatal(err)
		}
		return d
	}
	parseWall := func(t *testing.T, value string) pogodaWallTime {
		t.Helper()
		var d pogodaWallTime
		if err := d.UnmarshalJSON([]byte(`"` + value + `"`)); err != nil {
			t.Fatal(err)
		}
		return d
	}
	step := func(t *testing.T, ccc, dates string, advance int, temp float64, precip *float64, weather *string) pogodaForecastStep {
		t.Helper()
		return pogodaForecastStep{
			ValidAt:     parse(t, ccc),
			Date:        parseWall(t, dates),
			AdvanceTime: advance,
			Temp:        f(temp),
			Precip:      precip,
			TypeWeather: weather,
		}
	}
	type record struct {
		at, description string
		temp            float64
		precip          *float64
	}
	check := func(t *testing.T, got []ForecastRecord, want []record) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatalf("got %d records, want %d: %+v", len(got), len(want), got)
		}
		for i, w := range want {
			g := got[i]
			if g.ValidAt.Format(time.RFC3339) != w.at || *g.Temp != w.temp || !sameFloat(g.Precip, w.precip) || g.Description != w.description {
				t.Errorf("record %d = %s %v (precip %v) %q, want %+v", i, g.ValidAt.Format(time.RFC3339), *g.Temp, g.Precip, g.Description, w)
			}
		}
	}

	t.Run("uses ccc and sorts", func(t *testing.T) {
		weather := "Ясно"
		got := forecastRecords(map[string]map[string]pogodaForecastStep{
			"Mon Nov 09 2026 00:00:00 GMT+0000 (Coordinated Universal Time)": {
				"12": step(t, "2026-11-09T12:00:00.000Z", "2026-11-09T00:00:00.000Z", 12, 1, f(0.7), &weather),
			},
			"Sun Nov 08 2026 00:00:00 GMT+0000 (Coordinated Universal Time)": {
				"0": step(t, "2026-11-08T00:00:00.000Z", "2026-11-08T00:00:00.000Z", 0, -2, nil, nil),
			},
		})
		check(t, got, []record{
			{"2026-11-08T00:00:00Z", "", -2, nil},
			{"2026-11-09T12:00:00Z", "Ясно", 1, f(0.7)},
		})
	})

	t.Run("falls back to DATES plus ADVANCE_TIME", func(t *testing.T) {
		const issued = "2026-11-08T00:00:00.000Z"
		got := forecastRecords(map[string]map[string]pogodaForecastStep{
			"Sun Nov 08 2026 00:00:00 GMT+0000 (Coordinated Universal Time)": {
				"12": step(t, "", issued, 12, 2, nil, nil),
				"24": step(t, "", issued, 24, -2, nil, nil),
			},
		})
		check(t, got, []record{
			{"2026-11-08T12:00:00Z", "", 2, nil},
			{"2026-11-09T00:00:00Z", "", -2, nil},
		})
	})

	t.Run("skips records without a time", func(t *testing.T) {
		got := forecastRecords(map[string]map[string]pogodaForecastStep{
			"Sun Nov 08 2026 00:00:00 GMT+0000 (Coordinated Universal Time)": {
				"0":  step(t, "", "", 12, 1, nil, nil),
				"12": step(t, "2026-11-08T12:00:00.000Z", "", 0, 2, nil, nil),
			},
		})
		check(t, got, []record{
			{"2026-11-08T12:00:00Z", "", 2, nil},
		})
	})

	t.Run("keeps the wall clock of detailed forecast dates", func(t *testing.T) {
		got := forecastRecords(map[string]map[string]pogodaForecastStep{
			"2026-11-08T12:00:00.000-03:00": {
				"18": step(t, "", "2026-11-08T12:00:00.000-03:00", 18, 0, nil, nil),
				"24": step(t, "", "2026-11-08T12:00:00.000-03:00", 24, 2, nil, nil),
				"12": step(t, "", "2026-11-08T12:00:00.000-03:00", 12, 1, nil, nil),
			},
		})
		check(t, got, []record{
			{"2026-11-08T12:00:00Z", "", 1, nil},
			{"2026-11-08T18:00:00Z", "", 0, nil},
			{"2026-11-09T00:00:00Z", "", 2, nil},
		})
	})
}

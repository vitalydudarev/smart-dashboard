package main

import (
	"net/http"
	"testing"
	"time"
)

func TestCalculateSunTimes(t *testing.T) {
	tests := []struct {
		name       string
		lat, lng   float64
		date       string
		wantRise   string
		wantSet    string
		tolerance  time.Duration
		wantStatus sunStatus
	}{
		{
			name: "Minsk summer solstice", lat: 53.9045, lng: 27.5615, date: "2026-06-21",
			wantRise: "2026-06-21T01:38:00Z", wantSet: "2026-06-21T18:44:00Z",
			tolerance: 3 * time.Minute, wantStatus: sunNormal,
		},
		{
			name: "Minsk winter solstice", lat: 53.9045, lng: 27.5615, date: "2026-12-21",
			wantRise: "2026-12-21T06:26:00Z", wantSet: "2026-12-21T13:50:00Z",
			tolerance: 3 * time.Minute, wantStatus: sunNormal,
		},
		{
			name: "Minsk equinox", lat: 53.9045, lng: 27.5615, date: "2026-03-20",
			wantRise: "2026-03-20T04:13:00Z", wantSet: "2026-03-20T16:21:00Z",
			tolerance: 3 * time.Minute, wantStatus: sunNormal,
		},
		{
			name: "New York midsummer", lat: 40.7128, lng: -74.0060, date: "2026-06-21",
			wantRise: "2026-06-21T09:25:00Z", wantSet: "2026-06-22T00:31:00Z",
			tolerance: 3 * time.Minute, wantStatus: sunNormal,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			day, err := time.Parse(dateLayout, tt.date)
			if err != nil {
				t.Fatal(err)
			}
			got := calculateSunTimes(tt.lat, tt.lng, day)
			if got.Status != tt.wantStatus {
				t.Fatalf("status = %q, want %q", got.Status, tt.wantStatus)
			}
			wantRise, _ := time.Parse(time.RFC3339, tt.wantRise)
			wantSet, _ := time.Parse(time.RFC3339, tt.wantSet)
			if diff := absDuration(got.Sunrise.Sub(wantRise)); diff > tt.tolerance {
				t.Errorf("sunrise = %s, want %s (±%s)", got.Sunrise.Format(time.RFC3339), tt.wantRise, tt.tolerance)
			}
			if diff := absDuration(got.Sunset.Sub(wantSet)); diff > tt.tolerance {
				t.Errorf("sunset = %s, want %s (±%s)", got.Sunset.Format(time.RFC3339), tt.wantSet, tt.tolerance)
			}
		})
	}
}

func absDuration(d time.Duration) time.Duration {
	if d < 0 {
		return -d
	}
	return d
}

func TestCalculateSunTimesPolar(t *testing.T) {
	tests := []struct {
		name string
		lat  float64
		date string
		want sunStatus
	}{
		{"Tromsø midnight sun", 69.6492, "2026-06-21", sunPolarDay},
		{"Tromsø polar night", 69.6492, "2026-12-21", sunPolarNight},
		{"North Pole summer", 90, "2026-06-21", sunPolarDay},
		{"North Pole winter", 90, "2026-12-21", sunPolarNight},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			day, _ := time.Parse(dateLayout, tt.date)
			got := calculateSunTimes(tt.lat, 18.9553, day)
			if got.Status != tt.want {
				t.Errorf("status = %q, want %q", got.Status, tt.want)
			}
			if !got.Sunrise.IsZero() || !got.Sunset.IsZero() {
				t.Errorf("sunrise = %v, sunset = %v, want zero times", got.Sunrise, got.Sunset)
			}
		})
	}
}

func TestSunTimesEndpoint(t *testing.T) {
	// The sun endpoint does not depend on the weather upstream, so it works on a bare server.
	handler := newServer().routes()

	var got sunTimesResponse
	if code := get(t, handler, "/api/weather/sun?lat=53.9045&lng=27.5615&date=2026-06-21", &got); code != http.StatusOK {
		t.Fatalf("status = %d, want 200", code)
	}
	if got.Date != "2026-06-21" || got.Status != string(sunNormal) {
		t.Errorf("date = %q, status = %q", got.Date, got.Status)
	}
	if got.Sunrise == nil || got.Sunset == nil || got.DaylightSeconds == nil {
		t.Fatalf("got %+v, want sunrise, sunset and daylight", got)
	}
	if got.Sunrise.Location() != time.UTC || got.Sunset.Location() != time.UTC {
		t.Errorf("times are not UTC: %v, %v", got.Sunrise, got.Sunset)
	}
	if want := int(got.Sunset.Sub(*got.Sunrise) / time.Second); *got.DaylightSeconds != want {
		t.Errorf("daylightSeconds = %d, want %d", *got.DaylightSeconds, want)
	}
	if got.Source != sunSource {
		t.Errorf("source = %+v", got.Source)
	}

	// Without coordinates the endpoint uses Minsk, and without a date it uses today.
	var defaulted sunTimesResponse
	if code := get(t, handler, "/api/weather/sun", &defaulted); code != http.StatusOK {
		t.Fatalf("defaulted: status = %d, want 200", code)
	}
	if defaulted.Date == "" || defaulted.Status == "" {
		t.Errorf("defaulted response = %+v", defaulted)
	}
	if defaulted.Date == "2026-06-21" && defaulted.Sunrise == nil {
		t.Errorf("defaulted Minsk response has no sunrise: %+v", defaulted)
	}

	// A polar day has no sunrise, sunset or daylight length.
	var polar sunTimesResponse
	if code := get(t, handler, "/api/weather/sun?lat=69.6492&lng=18.9553&date=2026-06-21", &polar); code != http.StatusOK {
		t.Fatalf("polar: status = %d, want 200", code)
	}
	if polar.Status != string(sunPolarDay) || polar.Sunrise != nil || polar.Sunset != nil || polar.DaylightSeconds != nil {
		t.Errorf("polar response = %+v, want polar day with null times", polar)
	}

	for _, target := range []string{
		"/api/weather/sun?lat=91&lng=0",
		"/api/weather/sun?lat=abc&lng=1",
		"/api/weather/sun?lat=50",
		"/api/weather/sun?date=23-12-2026",
	} {
		if code := get(t, handler, target, nil); code != http.StatusBadRequest {
			t.Errorf("%s: status = %d, want 400", target, code)
		}
	}
}

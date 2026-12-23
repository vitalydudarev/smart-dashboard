package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

type server struct {
	// The first provider that supports a pair serves it.
	providers []rateProvider
	// Serves /api/weather; nil leaves weather unavailable.
	weather *weatherService
	// Serves /api/football; nil leaves football unavailable.
	football *footballService
	// Serves /api/bus; nil leaves the bus schedule unavailable.
	bus *busService
	// Serves /api/border; nil leaves border queues unavailable.
	border *borderService
	// Serves /api/border/poland; nil leaves Polish waiting times unavailable.
	poland *polandService
}

func newServer(providers ...rateProvider) *server {
	return &server{providers: providers}
}

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/currencies", s.handleCurrencies)
	mux.HandleFunc("GET /api/rates/latest", s.handleRate)
	mux.HandleFunc("GET /api/rates/history", s.handleRateHistory)
	mux.HandleFunc("GET /api/weather", s.handleWeather)
	mux.HandleFunc("GET /api/weather/stations", s.handleWeatherStations)
	mux.HandleFunc("GET /api/weather/stations/{id}", s.handleStationWeather)
	mux.HandleFunc("GET /api/weather/stations/{id}/forecast", s.handleStationForecast)
	mux.HandleFunc("GET /api/weather/stations/{id}/forecast/detailed", s.handleStationDetailedForecast)
	mux.HandleFunc("GET /api/weather/stations/{id}/forecast/2-days", s.handleStationTwoDayForecast)
	mux.HandleFunc("GET /api/weather/map", s.handleWeatherMap)
	mux.HandleFunc("GET /api/weather/sun", s.handleSunTimes)
	mux.HandleFunc("GET /api/weather/radar", s.handleWeatherImage((*weatherService).radarImage))
	mux.HandleFunc("GET /api/weather/satellite", s.handleWeatherImage((*weatherService).satelliteImage))
	mux.HandleFunc("GET /api/weather/snow-cover", s.handleWeatherImage(staticMap("SNOW_UKR")))
	mux.HandleFunc("GET /api/weather/precipitation/belarus", s.handleWeatherImage(staticMap("RB_PRC_SYN")))
	mux.HandleFunc("GET /api/weather/precipitation/region", s.handleWeatherImage(staticMap("RB_PRC")))
	mux.HandleFunc("GET /api/football/matches", s.handleFootballMatches)
	mux.HandleFunc("GET /api/bus/schedule", s.handleBusSchedule)
	mux.HandleFunc("GET /api/border/queues", s.handleBorderQueues)
	mux.HandleFunc("GET /api/border/poland", s.handlePolandWaits)
	return mux
}

type latestRateResponse struct {
	Base  string  `json:"base"`
	Quote string  `json:"quote"`
	Rate  float64 `json:"rate"`
	// The day the rate is for, as YYYY-MM-DD.
	Date   string `json:"date"`
	Source Source `json:"source"`
}

type rateHistoryResponse struct {
	Base   string      `json:"base"`
	Quote  string      `json:"quote"`
	From   string      `json:"from"`
	To     string      `json:"to"`
	Points []RatePoint `json:"points"`
	Source Source      `json:"source"`
}

type weatherResponse struct {
	Location weatherLocation `json:"location"`
	// Degrees Celsius.
	Temperature float64 `json:"temperature"`
	// Relative humidity in percent; null when the station did not report it.
	Humidity *float64 `json:"humidity"`
	// The weather conditions as Belhydromet words them, e.g. "Дождь"; empty when unknown.
	Condition string `json:"condition"`
	// When the station took the measurement, in RFC 3339.
	MeasuredAt time.Time `json:"measuredAt"`
	Source     Source    `json:"source"`
}

type weatherLocation struct {
	ID         int     `json:"id"`
	Name       string  `json:"name"`
	Country    string  `json:"country"`
	Lat        float64 `json:"lat"`
	Lng        float64 `json:"lng"`
	DistanceKm float64 `json:"distanceKm"`
}

type weatherStationsResponse struct {
	// Every station, nearest to the requested coordinates first.
	Stations []weatherLocation `json:"stations"`
	Source   Source            `json:"source"`
}

type weatherMapResponse struct {
	Country string `json:"country"`
	// Every station, by name.
	Stations []weatherMapStation `json:"stations"`
	Source   Source              `json:"source"`
}

// weatherMapStation is a station's position and latest observation; the observation fields are null
// when it reported none.
type weatherMapStation struct {
	Name        string     `json:"name"`
	Lat         float64    `json:"lat"`
	Lng         float64    `json:"lng"`
	Temperature *float64   `json:"temperature"`
	Humidity    *float64   `json:"humidity"`
	MeasuredAt  *time.Time `json:"measuredAt"`
}

// The country whose stations the weather map shows: the 10-minute observations cover Belarus only.
const mapCountry = "BY"

type forecastResponse struct {
	StationID int                  `json:"stationId"`
	Records   []forecastRecordJSON `json:"records"`
	Source    Source               `json:"source"`
}

type forecastRecordJSON struct {
	// When the record applies, as an ISO 8601 timestamp.
	Date time.Time `json:"date"`
	// Degrees Celsius at that time; null when the forecast has none.
	Temp *float64 `json:"temp"`
	// Precipitation in millimetres; null when the forecast has none.
	Precip *float64 `json:"precip"`
	// The weather at that time, e.g. "Облачно"; empty when unknown.
	Description string `json:"description"`
}

type weatherImageResponse struct {
	// The image itself, on pogoda.by.
	URL string `json:"url"`
	// When the image was taken, from its file name; null when the name has no time.
	TakenAt *time.Time `json:"takenAt"`
	Source  Source     `json:"source"`
}

type sunTimesResponse struct {
	// The calendar date the times are for, as YYYY-MM-DD.
	Date string `json:"date"`
	// Sunrise and sunset in RFC 3339; null on a polar day or night.
	Sunrise *time.Time `json:"sunrise"`
	Sunset  *time.Time `json:"sunset"`
	// "normal", "polar-day" or "polar-night".
	Status string `json:"status"`
	// Length of daylight in seconds; null on a polar day or night.
	DaylightSeconds *int   `json:"daylightSeconds"`
	Source          Source `json:"source"`
}

// Used when the client does not send its location.
const defaultLat, defaultLng = 53.9045, 27.5615 // Minsk

func (s *server) handleCurrencies(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, currencies)
}

// GET /api/rates/latest?base=EUR&quote=USD (today, or yesterday when today has no rate yet)
// GET /api/rates/latest?base=USD&quote=BYN&date=2025-10-10
func (s *server) handleRate(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()

	base, quote, provider, err := s.pairParams(query)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	earliest, latest := provider.bounds()
	day := latest
	if raw := query.Get("date"); raw != "" {
		day, err = time.Parse(dateLayout, raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "date must be a date as YYYY-MM-DD")
			return
		}
		if day.Before(earliest) || day.After(latest) {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("rates are available from %s to %s",
				earliest.Format(dateLayout), latest.Format(dateLayout)))
			return
		}
	}

	rate, err := provider.rate(r.Context(), base, quote, day)
	// Without a date, today's rate may not be published yet; fall back to the day before.
	if errors.Is(err, errNoRate) && query.Get("date") == "" && day.After(earliest) {
		day = day.AddDate(0, 0, -1)
		rate, err = provider.rate(r.Context(), base, quote, day)
	}
	if err != nil {
		writeProviderError(w, provider, err)
		return
	}

	writeJSON(w, http.StatusOK, latestRateResponse{
		Base:   base,
		Quote:  quote,
		Rate:   rate,
		Date:   day.Format(dateLayout),
		Source: provider.source(),
	})
}

// GET /api/rates/history?base=EUR&quote=USD&range=30d
// GET /api/rates/history?base=EUR&quote=USD&from=2026-01-01&to=2026-03-31
func (s *server) handleRateHistory(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()

	base, quote, provider, err := s.pairParams(query)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	from, to, err := period(query, provider)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	points, err := provider.history(r.Context(), base, quote, from, to)
	if err != nil {
		writeProviderError(w, provider, err)
		return
	}

	writeJSON(w, http.StatusOK, rateHistoryResponse{
		Base:   base,
		Quote:  quote,
		From:   from.Format(dateLayout),
		To:     to.Format(dateLayout),
		Points: points,
		Source: provider.source(),
	})
}

// GET /api/weather?lat=53.9&lng=27.56 (Minsk when lat/lng are left out)
func (s *server) handleWeather(w http.ResponseWriter, r *http.Request) {
	lat, lng, ok := s.weatherParams(w, r)
	if !ok {
		return
	}

	weather, err := s.weather.weather(r.Context(), lat, lng)
	if err != nil {
		s.writeWeatherError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.weatherResponse(weather))
}

// GET /api/weather/stations?lat=53.9&lng=27.56 (distances from Minsk when lat/lng are left out)
func (s *server) handleWeatherStations(w http.ResponseWriter, r *http.Request) {
	lat, lng, ok := s.weatherParams(w, r)
	if !ok {
		return
	}

	ranked, err := s.weather.stationsByDistance(r.Context(), lat, lng)
	if err != nil {
		s.writeWeatherError(w, err)
		return
	}

	stations := make([]weatherLocation, len(ranked))
	for i, candidate := range ranked {
		stations[i] = newWeatherLocation(candidate.station, candidate.distanceKm)
	}
	writeJSON(w, http.StatusOK, weatherStationsResponse{Stations: stations, Source: s.weather.source()})
}

// GET /api/weather/map: every Belarusian station with its position and latest 10-minute
// observation, for a map.
func (s *server) handleWeatherMap(w http.ResponseWriter, r *http.Request) {
	if s.weather == nil {
		writeError(w, http.StatusServiceUnavailable, "weather is not configured")
		return
	}

	readings, err := s.weather.mapWeather(r.Context())
	if err != nil {
		s.writeWeatherError(w, err)
		return
	}
	stations := make([]weatherMapStation, len(readings))
	for i, reading := range readings {
		stations[i] = weatherMapStation{
			Name:        reading.Name,
			Lat:         reading.Lat,
			Lng:         reading.Lng,
			Temperature: reading.Temperature,
			Humidity:    reading.Humidity,
			MeasuredAt:  reading.MeasuredAt,
		}
	}
	writeJSON(w, http.StatusOK, weatherMapResponse{Country: mapCountry, Stations: stations, Source: s.weather.source()})
}

// GET /api/weather/sun?lat=53.9&lng=27.56&date=2026-12-23 (Minsk and today when left out): sunrise
// and sunset at the coordinates on the date, calculated from the NOAA solar equations.
func (s *server) handleSunTimes(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	lat, lng, err := parseCoordinates(query)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	day := time.Now().UTC()
	if raw := query.Get("date"); raw != "" {
		parsed, err := time.Parse(dateLayout, raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "date must be a date as YYYY-MM-DD")
			return
		}
		day = parsed
	}

	times := calculateSunTimes(lat, lng, day)
	body := sunTimesResponse{
		Date:   times.Date.Format(dateLayout),
		Status: string(times.Status),
		Source: sunSource,
	}
	if times.Status == sunNormal {
		body.Sunrise = &times.Sunrise
		body.Sunset = &times.Sunset
		seconds := int(times.Sunset.Sub(times.Sunrise) / time.Second)
		body.DaylightSeconds = &seconds
	}
	writeJSON(w, http.StatusOK, body)
}

// GET /api/weather/stations/26850?lat=53.9&lng=27.56 (distance from Minsk when lat/lng are left out)
func (s *server) handleStationWeather(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "station id must be a number")
		return
	}
	lat, lng, ok := s.weatherParams(w, r)
	if !ok {
		return
	}

	weather, err := s.weather.stationWeather(r.Context(), id, lat, lng)
	if err != nil {
		s.writeWeatherError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.weatherResponse(weather))
}

// GET /api/weather/stations/26850/forecast
func (s *server) handleStationForecast(w http.ResponseWriter, r *http.Request) {
	s.writeStationForecast(w, r, forecastTwelveHourly)
}

// GET /api/weather/stations/26850/forecast/detailed: the 6-day forecast in 6-hour steps.
func (s *server) handleStationDetailedForecast(w http.ResponseWriter, r *http.Request) {
	s.writeStationForecast(w, r, forecastSixHourly)
}

// GET /api/weather/stations/26850/forecast/2-days: the 2-day forecast in hourly steps.
func (s *server) handleStationTwoDayForecast(w http.ResponseWriter, r *http.Request) {
	s.writeStationForecast(w, r, forecastHourly)
}

func (s *server) writeStationForecast(w http.ResponseWriter, r *http.Request, kind forecastKind) {
	id, err := strconv.Atoi(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "station id must be a number")
		return
	}
	if _, _, ok := s.weatherParams(w, r); !ok {
		return
	}

	records, err := s.weather.stationForecast(r.Context(), id, kind)
	if err != nil {
		s.writeWeatherError(w, err)
		return
	}

	body := forecastResponse{StationID: id, Records: make([]forecastRecordJSON, len(records)), Source: s.weather.source()}
	for i, record := range records {
		body.Records[i] = forecastRecordJSON{
			Date:        record.ValidAt,
			Temp:        record.Temp,
			Precip:      record.Precip,
			Description: record.Description,
		}
	}
	// Forecasts are revised during the day; always ask again.
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, body)
}

// GET /api/weather/radar, /satellite, /snow-cover and /precipitation/{belarus,region}: the URL of
// the latest radar map, satellite image or static weather map, and when it was taken if known.
func (s *server) handleWeatherImage(latest func(*weatherService, context.Context) (weatherImage, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.weather == nil {
			writeError(w, http.StatusServiceUnavailable, "weather is not configured")
			return
		}
		image, err := latest(s.weather, r.Context())
		if err != nil {
			s.writeWeatherError(w, err)
			return
		}
		// The latest image changes every few minutes; always ask again.
		w.Header().Set("Cache-Control", "no-store")
		body := weatherImageResponse{URL: image.URL, Source: s.weather.source()}
		if !image.TakenAt.IsZero() {
			body.TakenAt = &image.TakenAt
		}
		writeJSON(w, http.StatusOK, body)
	}
}

type footballMatchesResponse struct {
	// The leagues shown, in display order.
	Leagues []footballLeague `json:"leagues"`
	// Every match of those leagues on the days covered, earliest first.
	Matches []footballMatch `json:"matches"`
	// The UTC days covered, as YYYY-MM-DD.
	From string `json:"from"`
	To   string `json:"to"`
	// When the matches were fetched from API-Football; scores and statuses are as of then.
	UpdatedAt time.Time `json:"updatedAt"`
	Source    Source    `json:"source"`
}

// GET /api/football/matches: today's and tomorrow's matches of the shown leagues (footballLeagues),
// refreshed hourly.
func (s *server) handleFootballMatches(w http.ResponseWriter, r *http.Request) {
	snapshot, err := s.football.matches(r.Context())
	if errors.Is(err, errFootballNotConfigured) {
		writeError(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	if err != nil {
		log.Printf("%s: %v", footballSource.ID, err)
		writeError(w, http.StatusBadGateway, fmt.Sprintf("%s is unavailable", footballSource.Name))
		return
	}
	writeJSON(w, http.StatusOK, footballMatchesResponse{
		Leagues:   footballLeagues,
		Matches:   snapshot.Matches,
		From:      snapshot.From,
		To:        snapshot.To,
		UpdatedAt: snapshot.FetchedAt,
		Source:    footballSource,
	})
}

type busScheduleResponse struct {
	// Every departure on the board, soonest first. Routes that dropped off the board in the past hour
	// are included and marked past.
	Departures []busDeparture `json:"departures"`
	// When the board was fetched from Minsktrans.
	UpdatedAt time.Time `json:"updatedAt"`
	Source    Source    `json:"source"`
}

// GET /api/bus/schedule: today's departures from the Minsk bus station, refreshed at most every 30
// minutes.
func (s *server) handleBusSchedule(w http.ResponseWriter, r *http.Request) {
	if s.bus == nil {
		writeError(w, http.StatusServiceUnavailable, "bus schedule is not configured")
		return
	}

	board, err := s.bus.schedule(r.Context())
	if err != nil {
		log.Printf("%s: %v", busSource.ID, err)
		writeError(w, http.StatusBadGateway, fmt.Sprintf("%s is unavailable", busSource.Name))
		return
	}
	// The board changes during the day; the backend caches it, so always ask the backend.
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, busScheduleResponse{
		Departures: board.Departures,
		UpdatedAt:  board.FetchedAt,
		Source:     s.bus.source(),
	})
}

type borderQueuesResponse struct {
	// The crossing point's key, e.g. "brest".
	Point string `json:"point"`
	// The day the records are for, as YYYY-MM-DD.
	Date string `json:"date"`
	// Queue lengths by time of day, earliest first; times are in Minsk.
	Records []borderQueueRecord `json:"records"`
	// When the backend last fetched the archive.
	UpdatedAt time.Time `json:"updatedAt"`
	Source    Source    `json:"source"`
}

// GET /api/border/queues?point=brest&date=2026-12-21 (today in Minsk when date is left out): the
// trucks, passenger cars and buses waiting to leave Belarus at one crossing point, by time of day.
func (s *server) handleBorderQueues(w http.ResponseWriter, r *http.Request) {
	if s.border == nil {
		writeError(w, http.StatusServiceUnavailable, "border queues are not configured")
		return
	}

	query := r.URL.Query()
	point := query.Get("point")
	if point == "" {
		writeError(w, http.StatusBadRequest, "point is required")
		return
	}
	if !isBorderPoint(point) {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("unknown border crossing point %q", point))
		return
	}

	date := s.border.today()
	if raw := query.Get("date"); raw != "" {
		parsed, err := time.Parse(dateLayout, raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "date must be a date as YYYY-MM-DD")
			return
		}
		date = parsed
	}

	day, err := s.border.queues(r.Context(), point, date)
	if err != nil {
		log.Printf("%s: %v", borderSource.ID, err)
		writeError(w, http.StatusBadGateway, fmt.Sprintf("%s is unavailable", borderSource.Name))
		return
	}
	if day.Records == nil {
		day.Records = []borderQueueRecord{}
	}
	// The archive changes during the day; the backend caches it, so always ask the backend.
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, borderQueuesResponse{
		Point:     point,
		Date:      date.Format(dateLayout),
		Records:   day.Records,
		UpdatedAt: day.FetchedAt,
		Source:    borderSource,
	})
}

type polandWaitsResponse struct {
	// The day the Polish page's data is for, as YYYY-MM-DD.
	Date string `json:"date"`
	// Estimated waiting times in hours for the crossings facing the app's Belarusian points.
	Points []polandWait `json:"points"`
	// When the backend last fetched the Polish page.
	UpdatedAt time.Time `json:"updatedAt"`
	Source    Source    `json:"source"`
}

// GET /api/border/poland: estimated waiting times in hours for vehicles leaving Poland toward
// Belarus, as published on granica.gov.pl (updated eight times a day).
func (s *server) handlePolandWaits(w http.ResponseWriter, r *http.Request) {
	if s.poland == nil {
		writeError(w, http.StatusServiceUnavailable, "Polish border waits are not configured")
		return
	}

	snapshot, err := s.poland.waits(r.Context())
	if err != nil {
		log.Printf("%s: %v", polandSource.ID, err)
		writeError(w, http.StatusBadGateway, fmt.Sprintf("%s is unavailable", polandSource.Name))
		return
	}
	if snapshot.Points == nil {
		snapshot.Points = []polandWait{}
	}
	// The Polish page changes during the day; the backend caches it, so always ask the backend.
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, polandWaitsResponse{
		Date:      snapshot.Date,
		Points:    snapshot.Points,
		UpdatedAt: snapshot.FetchedAt,
		Source:    polandSource,
	})
}

// parseCoordinates reads the optional lat/lng query parameters, defaulting to Minsk.
func parseCoordinates(query url.Values) (lat, lng float64, err error) {
	lat, lng = defaultLat, defaultLng
	if query.Has("lat") || query.Has("lng") {
		var errLat, errLng error
		lat, errLat = strconv.ParseFloat(query.Get("lat"), 64)
		lng, errLng = strconv.ParseFloat(query.Get("lng"), 64)
		if errLat != nil || errLng != nil || lat < -90 || lat > 90 || lng < -180 || lng > 180 {
			return 0, 0, errors.New("lat and lng must be coordinates in degrees")
		}
	}
	return lat, lng, nil
}

// weatherParams reads the optional lat/lng, defaulting to Minsk. It writes the error response and
// returns false when they are invalid or weather is not configured.
func (s *server) weatherParams(w http.ResponseWriter, r *http.Request) (lat, lng float64, ok bool) {
	lat, lng, err := parseCoordinates(r.URL.Query())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return 0, 0, false
	}

	if s.weather == nil {
		writeError(w, http.StatusServiceUnavailable, "weather is not configured")
		return 0, 0, false
	}
	return lat, lng, true
}

// writeWeatherError reports a weather failure: 404 for an unknown station or one with no current
// observation, 502 when the source is unreachable.
func (s *server) writeWeatherError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errUnknownStation):
		writeError(w, http.StatusNotFound, "no such weather station")
	case errors.Is(err, errNoWeather):
		writeError(w, http.StatusNotFound, "the station has no current observation")
	case errors.Is(err, errNoForecast):
		writeError(w, http.StatusNotFound, "the station has no forecast")
	case errors.Is(err, errNoImage):
		log.Printf("%s: %v", s.weather.source().ID, err)
		writeError(w, http.StatusNotFound, "the image is not available")
	default:
		log.Printf("%s: %v", s.weather.source().ID, err)
		writeError(w, http.StatusBadGateway, fmt.Sprintf("%s is unavailable", s.weather.source().Name))
	}
}

func (s *server) weatherResponse(weather Weather) weatherResponse {
	return weatherResponse{
		Location:    newWeatherLocation(weather.Station, weather.DistanceKm),
		Temperature: weather.Temperature,
		Humidity:    weather.Humidity,
		Condition:   weather.Condition,
		MeasuredAt:  weather.MeasuredAt,
		Source:      s.weather.source(),
	}
}

func newWeatherLocation(station weatherStation, distance float64) weatherLocation {
	return weatherLocation{
		ID:         station.ID,
		Name:       station.Name,
		Country:    station.Country,
		Lat:        station.Lat,
		Lng:        station.Lng,
		DistanceKm: math.Round(distance*10) / 10,
	}
}

func (s *server) pairParams(query url.Values) (base, quote string, provider rateProvider, err error) {
	base, quote = query.Get("base"), query.Get("quote")

	for _, code := range []string{base, quote} {
		if !isKnownCurrency(code) {
			return "", "", nil, fmt.Errorf("unknown currency %q", code)
		}
	}
	if base == quote {
		return "", "", nil, errors.New("base and quote must differ")
	}

	for _, provider := range s.providers {
		if provider.supports(base, quote) {
			return base, quote, provider, nil
		}
	}
	return "", "", nil, fmt.Errorf("no rates are available for %s/%s", base, quote)
}

// period resolves either a preset range, counted back from the provider's latest day, or an
// explicit from/to pair, which is clamped to the days the provider has rates for.
func period(query url.Values, provider rateProvider) (from, to time.Time, err error) {
	earliest, latest := provider.bounds()

	if preset := query.Get("range"); preset != "" {
		switch preset {
		case "7d":
			from = latest.AddDate(0, 0, -6)
		case "30d":
			from = latest.AddDate(0, 0, -29)
		case "6m":
			from = latest.AddDate(0, -6, 0)
		case "1y":
			from = latest.AddDate(-1, 0, 0)
		case "5y":
			from = latest.AddDate(-5, 0, 0)
		default:
			return time.Time{}, time.Time{}, fmt.Errorf("unknown range %q", preset)
		}
		return maxTime(from, earliest), latest, nil
	}

	from, err = time.Parse(dateLayout, query.Get("from"))
	if err != nil {
		return time.Time{}, time.Time{}, errors.New("from must be a date as YYYY-MM-DD")
	}
	to, err = time.Parse(dateLayout, query.Get("to"))
	if err != nil {
		return time.Time{}, time.Time{}, errors.New("to must be a date as YYYY-MM-DD")
	}
	if from.After(to) {
		return time.Time{}, time.Time{}, errors.New("from must not be after to")
	}

	from, to = maxTime(from, earliest), minTime(to, latest)
	if from.After(to) {
		return time.Time{}, time.Time{}, fmt.Errorf("rates are available from %s to %s",
			earliest.Format(dateLayout), latest.Format(dateLayout))
	}

	return from, to, nil
}

func maxTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// writeProviderError reports a provider failure: 404 when it has no rate, 502 when it is unreachable.
func writeProviderError(w http.ResponseWriter, provider rateProvider, err error) {
	if errors.Is(err, errNoRate) {
		writeError(w, http.StatusNotFound, fmt.Sprintf("%s has no rate for that day", provider.source().Name))
		return
	}
	log.Printf("%s: %v", provider.source().ID, err)
	writeError(w, http.StatusBadGateway, fmt.Sprintf("%s is unavailable", provider.source().Name))
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(body); err != nil {
		log.Printf("encode response: %v", err)
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

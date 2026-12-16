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
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	pogodaBaseURL = "https://pogoda.by/api/v2"
	// Radar and satellite images are served from here, outside the API.
	pogodaFilesURL = "https://pogoda.by/files"
	// The radar whose latest map is shown: Minsk.
	pogodaRadarKey = "UMMN"
	// The satellite channel whose latest image is shown.
	pogodaSatelliteKey = "012"
	// Static weather maps from maps/static-fact are served from here when the API names only a file.
	pogodaStaticFactPath = "/maps/static/fact/"
	pogodaTimeout        = 5 * time.Second
	// The station list changes rarely.
	pogodaCitiesTTL = 24 * time.Hour
	// After the station list fails to load, wait this long before asking again.
	pogodaRetryAfter = 30 * time.Second
	// How many of the nearest stations to try before giving up on the weather.
	pogodaMaxStations = 5
	// Stations report hourly at most; a short cache spares the API when a page asks for many.
	pogodaFactTTL = 5 * time.Minute
)

var pogodaSource = Source{ID: "pogoda", Name: "Belhydromet"}

var (
	// errNoNearbyWeather means none of the stations nearest a location reported the weather.
	errNoNearbyWeather = errors.New("no weather available near the location")
	// errNoWeather means the station asked for reported no temperature.
	errNoWeather = errors.New("the station reported no temperature")
	// errUnknownStation means the station id is not in the station list.
	errUnknownStation = errors.New("unknown station")
	// errNoForecast means the station's forecast has no records in it.
	errNoForecast = errors.New("the station has no forecast")
	// errNoImage means the radar or satellite image list has no usable entry for the image asked for.
	errNoImage = errors.New("no such image")
)

// pogodaCity is one station from the all-cities endpoint. Its id is the station argument of the
// weather-fact endpoint.
type pogodaCity struct {
	Country  string   `json:"country"`
	ID       int      `json:"id"`
	Name     string   `json:"name"`
	Lat      *float64 `json:"lat"`
	Lng      *float64 `json:"lng"`
	Timezone *float64 `json:"timezone"`
	ICAO     *string  `json:"icao"`
}

// pogodaWeatherCode is the weather condition reported with an observation, e.g. "Дождь".
type pogodaWeatherCode struct {
	CutTypeW string `json:"CutTypeW"`
}

// pogodaFact is the latest observation at a station. Fields the station did not report are null.
type pogodaFact struct {
	Date         pogodaTime         `json:"d"`
	Temperature  *float64           `json:"t"`
	Humidity     *float64           `json:"w"`
	PStation     *float64           `json:"pStation"`
	PSea         *float64           `json:"pSea"`
	Tendency     *float64           `json:"tend"`
	Code         *pogodaWeatherCode `json:"code"`
	SpeedWind    *float64           `json:"speedWind"`
	SpeedWindMax *float64           `json:"speedWindMax"`
	Visibility   *float64           `json:"vis_m"`
	DirWind      *float64           `json:"dirWind"`
}

// pogodaTime parses the API's timestamps ("2026-11-07T13:00:00.000Z"); ones without a zone are UTC.
type pogodaTime struct{ time.Time }

func (d *pogodaTime) UnmarshalJSON(data []byte) error {
	var s *string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	if s == nil || *s == "" {
		d.Time = time.Time{}
		return nil
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05.999999999", "2006-01-02 15:04:05"} {
		if t, err := time.Parse(layout, *s); err == nil {
			d.Time = t.UTC()
			return nil
		}
	}
	return fmt.Errorf("unrecognised time %q", *s)
}

// pogodaWallTime parses a timestamp by its wall-clock reading in UTC, ignoring any zone suffix.
// The numeric-weather/6 endpoint writes the station's UTC+3 offset with the wrong sign
// ("2026-12-14T12:00:00.000-03:00"); its model times are UTC, like numeric-weather/12's.
type pogodaWallTime struct{ time.Time }

func (d *pogodaWallTime) UnmarshalJSON(data []byte) error {
	var s *string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	if s == nil || *s == "" {
		d.Time = time.Time{}
		return nil
	}
	wall := strings.TrimSpace(*s)
	if strings.HasSuffix(wall, "Z") || strings.HasSuffix(wall, "z") {
		wall = wall[:len(wall)-1]
	} else if len(wall) >= 6 {
		if tail := wall[len(wall)-6:]; (tail[0] == '+' || tail[0] == '-') && tail[3] == ':' {
			wall = wall[:len(wall)-6]
		}
	}
	for _, layout := range []string{
		"2006-01-02T15:04:05.999999999",
		"2006-01-02 15:04:05.999999999",
		"2006-01-02T15:04:05",
		"2006-01-02 15:04:05",
	} {
		if t, err := time.Parse(layout, wall); err == nil {
			d.Time = t.UTC()
			return nil
		}
	}
	return fmt.Errorf("unrecognised time %q", *s)
}

// pogodaClient is a thin wrapper over the Belhydromet (pogoda.by) weather API.
type pogodaClient struct {
	baseURL string
	http    *http.Client
}

func newPogodaClient(baseURL string) *pogodaClient {
	return &pogodaClient{baseURL: baseURL, http: &http.Client{Timeout: pogodaTimeout}}
}

// cities returns every station, keyed by country code.
func (c *pogodaClient) cities(ctx context.Context) (map[string][]pogodaCity, error) {
	var byCountry map[string][]pogodaCity
	return byCountry, c.get(ctx, "/weather-fact/all-cities", nil, &byCountry)
}

// fact returns the latest observation at a station.
func (c *pogodaClient) fact(ctx context.Context, station int) (pogodaFact, error) {
	var fact pogodaFact
	return fact, c.get(ctx, "/weather-fact", url.Values{"station": {strconv.Itoa(station)}}, &fact)
}

// pogodaMeteoStation is one station's latest 10-minute observation from the maps/meteo-10min
// endpoint. Readings are text with their units, e.g. "+0.9°C", "80%".
type pogodaMeteoStation struct {
	Name        string `json:"name"`
	Description struct {
		Date        pogodaTime `json:"date"`
		Temperature string     `json:"temperature"`
		Water       string     `json:"water"`
	} `json:"description"`
	// [longitude, latitude].
	Coordinates []float64 `json:"coordinates"`
}

// meteo10min returns every station's latest 10-minute observation.
func (c *pogodaClient) meteo10min(ctx context.Context) ([]pogodaMeteoStation, error) {
	var stations []pogodaMeteoStation
	return stations, c.get(ctx, "/maps/meteo-10min", nil, &stations)
}

// pogodaForecastStep is one forecast record, every 12, 6 or 1 hours. When it applies is ccc, or
// ADVANCE_TIME hours into DATES's day on responses that do not carry ccc.
type pogodaForecastStep struct {
	ValidAt     pogodaTime     `json:"ccc"`
	Date        pogodaWallTime `json:"DATES"`
	AdvanceTime int            `json:"ADVANCE_TIME"`
	Temp        *float64       `json:"TMP"`
	Precip      *float64       `json:"PRECIP"`
	TypeWeather *string        `json:"TypeWeather"`
}

// validAt returns when the record applies, in UTC; zero when the response gives no time. ADVANCE_TIME
// counts hours from the start of DATES's day, so a 12-hour forecast's first record (advance 12) falls
// at noon on DATES's day.
func (s pogodaForecastStep) validAt() time.Time {
	if !s.ValidAt.IsZero() {
		return s.ValidAt.UTC()
	}
	if s.Date.IsZero() {
		return time.Time{}
	}
	day := time.Date(s.Date.Year(), s.Date.Month(), s.Date.Day(), 0, 0, 0, 0, time.UTC)
	return day.Add(time.Duration(s.AdvanceTime) * time.Hour).UTC()
}

// forecast returns a station's numeric forecast: records keyed by a day label, then by advance time.
// Records come every 12 hours.
func (c *pogodaClient) forecast(ctx context.Context, station int) (map[string]map[string]pogodaForecastStep, error) {
	return c.numericForecast(ctx, "/numeric-weather/12/"+strconv.Itoa(station))
}

// detailedForecast returns a station's 6-day numeric forecast in 6-hour steps. The last path part
// is the station's UTC offset.
func (c *pogodaClient) detailedForecast(ctx context.Context, station int) (map[string]map[string]pogodaForecastStep, error) {
	return c.numericForecast(ctx, "/numeric-weather/6/"+strconv.Itoa(station)+"/3")
}

// twoDayForecast returns a station's 2-day numeric forecast in hourly steps.
func (c *pogodaClient) twoDayForecast(ctx context.Context, station int) (map[string]map[string]pogodaForecastStep, error) {
	return c.numericForecast(ctx, "/numeric-weather/2/"+strconv.Itoa(station))
}

func (c *pogodaClient) numericForecast(ctx context.Context, path string) (map[string]map[string]pogodaForecastStep, error) {
	var byDay map[string]map[string]pogodaForecastStep
	return byDay, c.get(ctx, path, nil, &byDay)
}

// radars returns the latest radar map file name of every radar, keyed by its ICAO code, e.g.
// "UMMN": "Radar_26850_MAP_PHEN_20261108_1120.png".
func (c *pogodaClient) radars(ctx context.Context) (map[string]string, error) {
	var byRadar map[string]string
	return byRadar, c.get(ctx, "/radar/last", nil, &byRadar)
}

// satellites returns the latest images of every satellite channel, keyed by channel, e.g.
// "012": ["012-202611081100.jpg", "small_012-20261108.gif", 2.69]. Entries mix names and numbers.
func (c *pogodaClient) satellites(ctx context.Context) (map[string][]json.RawMessage, error) {
	var byChannel map[string][]json.RawMessage
	return byChannel, c.get(ctx, "/satellite", nil, &byChannel)
}

// staticFacts returns the static weather maps, keyed by map, e.g. "RB_PRC": a file name, a path on
// pogoda.by or a full URL. Entries that are not text are kept raw and skipped by the caller.
func (c *pogodaClient) staticFacts(ctx context.Context) (map[string]json.RawMessage, error) {
	var byKey map[string]json.RawMessage
	return byKey, c.get(ctx, "/maps/static-fact", nil, &byKey)
}

func (c *pogodaClient) get(ctx context.Context, path string, query url.Values, out any) error {
	target := c.baseURL + path
	if len(query) > 0 {
		target += "?" + query.Encode()
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("pogoda %s: %w", target, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("pogoda %s: status %d", target, resp.StatusCode)
	}
	if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
		return fmt.Errorf("pogoda %s: decode: %w", target, err)
	}
	return nil
}

// weatherStation is a station with known coordinates.
type weatherStation struct {
	ID       int
	Name     string
	Country  string
	Lat, Lng float64
}

// Weather is the latest observation at the station nearest a location that reported one.
type Weather struct {
	Station     weatherStation
	DistanceKm  float64
	MeasuredAt  time.Time
	Temperature float64
	// Nil when the station did not report it.
	Humidity *float64
	// The weather conditions as Belhydromet words them, e.g. "Дождь"; empty when unknown.
	Condition string
}

// weatherService finds the nearest working station and reports its latest observation.
type weatherService struct {
	client *pogodaClient
	now    func() time.Time

	// listMu is held while the station list loads, so concurrent requests share one fetch.
	listMu       sync.Mutex
	list         []weatherStation
	listLoadedAt time.Time
	listFailedAt time.Time

	factsMu sync.Mutex
	facts   map[int]cachedFact
}

type cachedFact struct {
	fact      pogodaFact
	fetchedAt time.Time
}

func newWeatherService(client *pogodaClient) *weatherService {
	return &weatherService{client: client, now: time.Now, facts: map[int]cachedFact{}}
}

func (s *weatherService) source() Source { return pogodaSource }

// weather tries the stations nearest lat/lng in order and returns the first one that reports a
// temperature. errNoNearbyWeather means none of them did.
func (s *weatherService) weather(ctx context.Context, lat, lng float64) (Weather, error) {
	stations, err := s.stations(ctx)
	if err != nil {
		return Weather{}, err
	}

	for _, candidate := range nearestStations(stations, lat, lng, pogodaMaxStations) {
		weather, err := s.observation(ctx, candidate.station)
		if err != nil {
			if ctx.Err() != nil {
				return Weather{}, ctx.Err()
			}
			log.Printf("pogoda station %d (%s): %v", candidate.station.ID, candidate.station.Name, err)
			continue
		}
		weather.DistanceKm = candidate.distanceKm
		return weather, nil
	}
	return Weather{}, errNoNearbyWeather
}

// stationsByDistance returns every station, nearest to lat/lng first.
func (s *weatherService) stationsByDistance(ctx context.Context, lat, lng float64) ([]stationDistance, error) {
	stations, err := s.stations(ctx)
	if err != nil {
		return nil, err
	}
	return nearestStations(stations, lat, lng, len(stations)), nil
}

// stationWeather returns the latest observation at one station, with its distance from lat/lng.
// errUnknownStation means there is no such station; errNoWeather that it reported no temperature.
func (s *weatherService) stationWeather(ctx context.Context, id int, lat, lng float64) (Weather, error) {
	stations, err := s.stations(ctx)
	if err != nil {
		return Weather{}, err
	}
	i := slices.IndexFunc(stations, func(station weatherStation) bool { return station.ID == id })
	if i < 0 {
		return Weather{}, errUnknownStation
	}
	weather, err := s.observation(ctx, stations[i])
	if err != nil {
		return Weather{}, err
	}
	weather.DistanceKm = distanceKm(lat, lng, stations[i].Lat, stations[i].Lng)
	return weather, nil
}

// observation returns a station's latest observation, without its distance. Observations are
// cached for a few minutes; errNoWeather means the station reported no temperature.
func (s *weatherService) observation(ctx context.Context, station weatherStation) (Weather, error) {
	s.factsMu.Lock()
	cached, ok := s.facts[station.ID]
	s.factsMu.Unlock()

	fact := cached.fact
	if !ok || s.now().Sub(cached.fetchedAt) >= pogodaFactTTL {
		var err error
		fact, err = s.client.fact(ctx, station.ID)
		if err != nil {
			return Weather{}, err
		}
		s.factsMu.Lock()
		s.facts[station.ID] = cachedFact{fact: fact, fetchedAt: s.now()}
		s.factsMu.Unlock()
	}

	if fact.Temperature == nil || fact.Date.IsZero() {
		return Weather{}, errNoWeather
	}
	condition := ""
	if fact.Code != nil {
		condition = strings.TrimSpace(fact.Code.CutTypeW)
	}
	return Weather{
		Station:     station,
		MeasuredAt:  fact.Date.Time,
		Temperature: *fact.Temperature,
		Humidity:    fact.Humidity,
		Condition:   condition,
	}, nil
}

// mapReading is one station's latest 10-minute observation for the weather map. Temperature,
// Humidity and MeasuredAt are nil when the station did not report them or they do not parse.
type mapReading struct {
	Name        string
	Lat, Lng    float64
	Temperature *float64
	Humidity    *float64
	MeasuredAt  *time.Time
}

// mapWeather returns every station's latest 10-minute observation, by name. Not cached: the
// readings are replaced every 10 minutes. Entries without a usable position are left out.
func (s *weatherService) mapWeather(ctx context.Context) ([]mapReading, error) {
	stations, err := s.client.meteo10min(ctx)
	if err != nil {
		return nil, err
	}
	readings := make([]mapReading, 0, len(stations))
	for _, station := range stations {
		// The coordinates are [longitude, latitude].
		if len(station.Coordinates) != 2 {
			continue
		}
		reading := mapReading{
			Name:        strings.TrimSpace(station.Name),
			Lat:         station.Coordinates[1],
			Lng:         station.Coordinates[0],
			Temperature: parseMeteoNumber(station.Description.Temperature, "°C"),
			Humidity:    parseMeteoNumber(station.Description.Water, "%"),
		}
		if !station.Description.Date.IsZero() {
			measuredAt := station.Description.Date.Time
			reading.MeasuredAt = &measuredAt
		}
		readings = append(readings, reading)
	}
	sort.SliceStable(readings, func(i, j int) bool { return readings[i].Name < readings[j].Name })
	return readings, nil
}

// parseMeteoNumber reads a number such as "+0.9°C" or "80%" with its unit after it; nil when the
// text is empty or not a number.
func parseMeteoNumber(text, unit string) *float64 {
	text = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(text), unit))
	if text == "" {
		return nil
	}
	value, err := strconv.ParseFloat(strings.Replace(text, ",", ".", 1), 64)
	if err != nil || math.IsNaN(value) || math.IsInf(value, 0) {
		return nil
	}
	return &value
}

// stations returns the cached station list, reloading it once a day. A stale list is served when a
// reload fails, and after a failed load the API is left alone for a while.
func (s *weatherService) stations(ctx context.Context) ([]weatherStation, error) {
	s.listMu.Lock()
	defer s.listMu.Unlock()

	now := s.now()
	if s.list != nil && now.Sub(s.listLoadedAt) < pogodaCitiesTTL {
		return s.list, nil
	}
	if now.Sub(s.listFailedAt) < pogodaRetryAfter {
		if s.list != nil {
			return s.list, nil
		}
		return nil, fmt.Errorf("pogoda cities: failed %s ago", now.Sub(s.listFailedAt).Round(time.Second))
	}

	// Load the list even if the request that asked for it goes away: other requests are waiting on it.
	loadCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), pogodaTimeout)
	defer cancel()
	byCountry, err := s.client.cities(loadCtx)
	if err == nil && len(byCountry) == 0 {
		err = errors.New("pogoda cities: empty list")
	}
	if err != nil {
		s.listFailedAt = now
		if s.list != nil {
			log.Printf("reload pogoda cities, serving the cached list: %v", err)
			return s.list, nil
		}
		return nil, err
	}

	var list []weatherStation
	for country, cities := range byCountry {
		for _, city := range cities {
			if city.Lat == nil || city.Lng == nil {
				continue
			}
			if city.Country != "" {
				country = city.Country
			}
			list = append(list, weatherStation{ID: city.ID, Name: city.Name, Country: country, Lat: *city.Lat, Lng: *city.Lng})
		}
	}
	if len(list) == 0 {
		s.listFailedAt = now
		return nil, errors.New("pogoda cities: no station has coordinates")
	}

	s.list, s.listLoadedAt = list, now
	return list, nil
}

type stationDistance struct {
	station    weatherStation
	distanceKm float64
}

// nearestStations returns up to n stations closest to lat/lng, nearest first.
func nearestStations(stations []weatherStation, lat, lng float64, n int) []stationDistance {
	ranked := make([]stationDistance, len(stations))
	for i, station := range stations {
		ranked[i] = stationDistance{station, distanceKm(lat, lng, station.Lat, station.Lng)}
	}
	sort.SliceStable(ranked, func(i, j int) bool { return ranked[i].distanceKm < ranked[j].distanceKm })
	return ranked[:min(n, len(ranked))]
}

// distanceKm is the great-circle distance between two points, by the haversine formula.
func distanceKm(lat1, lng1, lat2, lng2 float64) float64 {
	const earthRadiusKm = 6371.0
	rad := func(deg float64) float64 { return deg * math.Pi / 180 }
	dLat, dLng := rad(lat2-lat1), rad(lng2-lng1)
	a := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(rad(lat1))*math.Cos(rad(lat2))*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * earthRadiusKm * math.Asin(math.Min(1, math.Sqrt(a)))
}

// ForecastRecord is one forecast record at a station, valid at a point in time.
type ForecastRecord struct {
	// When the record applies, in UTC.
	ValidAt time.Time
	// Degrees Celsius at that time; nil when the forecast has none.
	Temp *float64
	// Precipitation in millimetres; nil when the forecast has none.
	Precip *float64
	// The weather as Belhydromet words it, e.g. "Облачно"; empty when unknown.
	Description string
}

// forecastKind selects which numeric forecast a station is asked for.
type forecastKind int

const (
	forecastTwelveHourly forecastKind = iota
	forecastSixHourly
	forecastHourly
)

// forecast returns a station's 12-hourly forecast records, earliest first. It is not cached:
// forecasts are revised during the day. errUnknownStation means there is no such station.
func (s *weatherService) forecast(ctx context.Context, id int) ([]ForecastRecord, error) {
	return s.stationForecast(ctx, id, forecastTwelveHourly)
}

// detailedForecast returns a station's 6-day forecast records in 6-hour steps, earliest first.
func (s *weatherService) detailedForecast(ctx context.Context, id int) ([]ForecastRecord, error) {
	return s.stationForecast(ctx, id, forecastSixHourly)
}

// twoDayForecast returns a station's 2-day forecast records in hourly steps, earliest first.
func (s *weatherService) twoDayForecast(ctx context.Context, id int) ([]ForecastRecord, error) {
	return s.stationForecast(ctx, id, forecastHourly)
}

func (s *weatherService) stationForecast(ctx context.Context, id int, kind forecastKind) ([]ForecastRecord, error) {
	stations, err := s.stations(ctx)
	if err != nil {
		return nil, err
	}
	if !slices.ContainsFunc(stations, func(station weatherStation) bool { return station.ID == id }) {
		return nil, errUnknownStation
	}

	var byDay map[string]map[string]pogodaForecastStep
	switch kind {
	case forecastSixHourly:
		byDay, err = s.client.detailedForecast(ctx, id)
	case forecastHourly:
		byDay, err = s.client.twoDayForecast(ctx, id)
	default:
		byDay, err = s.client.forecast(ctx, id)
	}
	if err != nil {
		return nil, err
	}
	records := forecastRecords(byDay)
	if len(records) == 0 {
		return nil, errNoForecast
	}
	return records, nil
}

// forecastRecords flattens the API's records into one list, earliest first. Records without a
// time are left out.
func forecastRecords(byDay map[string]map[string]pogodaForecastStep) []ForecastRecord {
	var records []ForecastRecord
	for _, steps := range byDay {
		for _, step := range steps {
			validAt := step.validAt()
			if validAt.IsZero() {
				continue
			}
			record := ForecastRecord{ValidAt: validAt, Temp: step.Temp, Precip: step.Precip}
			if step.TypeWeather != nil {
				record.Description = *step.TypeWeather
			}
			records = append(records, record)
		}
	}
	sort.Slice(records, func(i, j int) bool { return records[i].ValidAt.Before(records[j].ValidAt) })
	return records
}

// radarFileName matches a radar map file name, capturing the radar's location id.
var radarFileName = regexp.MustCompile(`^Radar_(\d+)_MAP[\w.-]*$`)

// radarFileTime captures the UTC time at the end of a radar map file name, e.g. "20261108_1120"
// in "Radar_26850_MAP_PHEN_20261108_1120.png".
var radarFileTime = regexp.MustCompile(`_(\d{8}_\d{4})\.\w+$`)

// satelliteFileTime captures the UTC time in a satellite image file name, e.g. "202611081100" in
// "012-202611081100.jpg".
var satelliteFileTime = regexp.MustCompile(`-(\d{12})\.\w+$`)

// weatherImage is the latest radar map or satellite image.
type weatherImage struct {
	URL string
	// When the image was taken, from its file name; zero when the name has no time.
	TakenAt time.Time
}

// fileTime parses the time a file name pattern captures, in UTC; zero when there is none.
func fileTime(pattern *regexp.Regexp, layout, name string) time.Time {
	match := pattern.FindStringSubmatch(name)
	if match == nil {
		return time.Time{}
	}
	t, err := time.Parse(layout, match[1])
	if err != nil {
		return time.Time{}
	}
	return t
}

// radarImage returns the Minsk radar's latest map. Not cached: maps are replaced every few minutes.
// errNoImage means the list has no usable map for that radar.
func (s *weatherService) radarImage(ctx context.Context) (weatherImage, error) {
	byRadar, err := s.client.radars(ctx)
	if err != nil {
		return weatherImage{}, err
	}
	name := byRadar[pogodaRadarKey]
	match := radarFileName.FindStringSubmatch(name)
	if match == nil {
		return weatherImage{}, fmt.Errorf("%w: radar %s has map %q", errNoImage, pogodaRadarKey, name)
	}
	return weatherImage{
		URL:     pogodaFilesURL + "/radars/static/" + match[1] + "/" + url.PathEscape(name),
		TakenAt: fileTime(radarFileTime, "20060102_1504", name),
	}, nil
}

// satelliteImage returns the latest full-size image of the chosen satellite channel. Not cached:
// images are replaced during the day. errNoImage means the list has no such image.
func (s *weatherService) satelliteImage(ctx context.Context) (weatherImage, error) {
	byChannel, err := s.client.satellites(ctx)
	if err != nil {
		return weatherImage{}, err
	}
	for _, raw := range byChannel[pogodaSatelliteKey] {
		var name string
		if json.Unmarshal(raw, &name) == nil && strings.HasSuffix(strings.ToLower(name), ".jpg") {
			return weatherImage{
				URL:     pogodaFilesURL + "/satellite/" + url.PathEscape(name),
				TakenAt: fileTime(satelliteFileTime, "200601021504", name),
			}, nil
		}
	}
	return weatherImage{}, fmt.Errorf("%w: satellite channel %s has no jpg", errNoImage, pogodaSatelliteKey)
}

// staticMapImage returns the static weather map the maps/static-fact list holds under key. Not
// cached: maps are redrawn during the day. errNoImage means the list has no such map.
func (s *weatherService) staticMapImage(ctx context.Context, key string) (weatherImage, error) {
	byKey, err := s.client.staticFacts(ctx)
	if err != nil {
		return weatherImage{}, err
	}
	var value string
	if raw, ok := byKey[key]; ok {
		_ = json.Unmarshal(raw, &value)
	}
	value = strings.TrimSpace(value)
	if value == "" {
		return weatherImage{}, fmt.Errorf("%w: static map %s", errNoImage, key)
	}
	return weatherImage{URL: staticMapURL(value)}, nil
}

// staticMapURL turns a maps/static-fact value into the image's address: a full URL is kept, a path
// is taken as one on pogoda.by, and a bare file name as one in the static fact maps folder.
func staticMapURL(value string) string {
	switch {
	case strings.HasPrefix(value, "http://") || strings.HasPrefix(value, "https://"):
		return value
	case strings.HasPrefix(value, "/"):
		return strings.TrimSuffix(pogodaFilesURL, "/files") + value
	case strings.HasPrefix(value, "files/"):
		return strings.TrimSuffix(pogodaFilesURL, "files") + value
	default:
		return pogodaFilesURL + pogodaStaticFactPath + url.PathEscape(value)
	}
}

// staticMap returns a function that loads the static map under key, for handleWeatherImage.
func staticMap(key string) func(*weatherService, context.Context) (weatherImage, error) {
	return func(s *weatherService, ctx context.Context) (weatherImage, error) {
		return s.staticMapImage(ctx, key)
	}
}

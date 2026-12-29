# smart-dashboard

Monorepo for the app.

- [`frontend/`](frontend) – React app
- [`backend/`](backend) – Go API server

## Running locally

Start the backend (listens on `:8080`, override with `PORT`). Football matches need an
[API-Football](https://www.api-football.com) key in `API_FOOTBALL_KEY`, set in the environment or in
`backend/.env` (gitignored; copy `backend/.env.example`):

```sh
cd backend && go run .
```

Start the frontend dev server; it proxies `/api` to the backend:

```sh
cd frontend && npm run dev
```

The dev server is reachable over the LAN on port 5173 over both HTTP and HTTPS. The HTTPS listener
uses a self-signed certificate so geolocation works when the app is opened from a phone; accept the
certificate warning on the device.

## API

Pairs with BYN come from the official rates of the
[National Bank of the Republic of Belarus](https://api.nbrb.by/exrates) (from 2016-07-01, when BYN
replaced BYR). Every other pair comes from [Frankfurter](https://frankfurter.dev) (blended central
bank rates, from 1999-01-01). Responses carry a `source` saying which one answered. The mocked
provider is kept for tests.

- `GET /api/currencies` – supported currencies
- `GET /api/rates/latest?base=EUR&quote=USD` – the latest rate for a pair; add `date=YYYY-MM-DD`
  for the rate on a given day
- `GET /api/rates/history?base=EUR&quote=USD&range=30d` – daily rates for a preset range
  (`7d`, `30d`, `6m`, `1y`, `5y`), or with `from=YYYY-MM-DD&to=YYYY-MM-DD` instead of `range`
- `GET /api/weather?lat=53.9&lng=27.56` – the latest temperature, humidity and weather conditions
  from the [Belhydromet](https://pogoda.by) station nearest the coordinates (Minsk when they are left out)
- `GET /api/weather/stations?lat=53.9&lng=27.56` – every station with its distance, nearest first
- `GET /api/weather/stations/26850?lat=53.9&lng=27.56` – the latest observation at one station
  (`404` when the station is unknown or has no current observation)
- `GET /api/weather/stations/26850/forecast` – one station's forecast as 12-hourly records, each
  with its date and time, the temperature, precipitation and the weather
  (`404` when the station is unknown or has no forecast)
- `GET /api/weather/stations/26850/forecast/detailed` – the same for the 6-day forecast in
  6-hour steps (`404` when the station is unknown or has no forecast)
- `GET /api/weather/stations/26850/forecast/2-days` – the same for the 2-day forecast in
  hourly steps (`404` when the station is unknown or has no forecast)
- `GET /api/weather/radar` – the URL of the Minsk radar's (`UMMN`) latest map on pogoda.by
- `GET /api/weather/satellite` – the URL of the latest satellite image of channel `012` on pogoda.by
- `GET /api/weather/snow-cover`, `GET /api/weather/precipitation/belarus`,
  `GET /api/weather/precipitation/region` – the URLs of the `SNOW_UKR`, `RB_PRC_SYN` and `RB_PRC` maps
  from pogoda.by's `maps/static-fact` list
  (all `404` when the list has no such image)
- `GET /api/weather/sun?lat=53.9&lng=27.56&date=2026-12-23` – sunrise, sunset, length of daylight
  and whether it is a polar day or night at the coordinates (`lat`/`lng` default to Minsk, `date` to
  today), calculated locally from the NOAA solar equations
- `GET /api/football/matches` – today's and tomorrow's (UTC) Champions League, Premier League,
  La Liga, Serie A, Bundesliga, Russian Premier League and Belarusian Premier League matches from
  [API-Football](https://www.api-football.com/documentation-v3) (`503` without a key)
- `GET /api/bus/schedule` – today's departures from the Minsk bus station, with route, time, tickets
  left and platform, including routes that left in the past hour and are kept for the bus page, from
  the [Minsktrans board](https://minsktrans.by/tablo/minsktrans.html)
- `GET /api/border/queues?point=brest&date=2026-12-21` – how many trucks, passenger cars and buses
  are waiting to leave Belarus at a border crossing point, by time of day; `point` is one of
  `stone_log`, `benekainys`, `grigorov`, `bruzgi`, `berestovitsa`, `kozlovichi`, `brest` and `date`
  defaults to today in Minsk, from the [State Border Committee's queue archive](https://gpk.gov.by/situation-at-the-border/arkhiv-ocheredey/)
- `GET /api/border/poland` – estimated waiting times in hours for trucks, passenger cars and buses
  to leave Poland toward Belarus at the crossings facing `bruzgi` (Kuźnica), `berestovitsa`
  (Bobrowniki), `kozlovichi` (Koroszczyn/Kukuryki) and `brest` (Terespol), from
  [granica.gov.pl](https://granica.gov.pl/index.php/en/waiting-time/belarus)

NBRB and Frankfurter requests time out after 5 seconds; the API then answers `502` and the frontend
shows `—`. The NBRB currency list is cached for a day and every fetched daily rate for the life of
the process, so a history request also serves later single-day lookups. The rates widget shows the
headline USD/BYN and EUR/USD pairs, each opening its own rates page.

Weather comes from Belhydromet's station list (cached for a day) and the latest observation of the
nearest station. When a station fails or reports no temperature, the next nearest is tried, up to five;
if none answers the API returns `502` and the widget shows `—` with a warning. The widget asks the
browser for the viewer's location (falling back to Minsk) and refreshes every 10 minutes; under the
temperature it shows today's sunrise and sunset at the viewer's current location (Minsk when the
location is unavailable), as on the weather page. Clicking it
opens `/weather`, which lists every station nearest first, with a search box; each row loads its
weather when it scrolls into view. The weather page and widget refresh their data every 10 minutes.
Observations are cached for 5 minutes. The forecast for the selected
row (the first one until another is clicked) sits beside the list, which then takes its height;
the forecast panel switches between the default "6 days" 12-hourly forecast, a "2 days" hourly
forecast, and "6 days detailed" in 6-hour steps, with every record listed under its day and plotted
in the chart; forecasts are never cached.
Under both is a sunrise and sunset panel for the viewer's current location today (Minsk when the
location is unavailable), calculated from their coordinates and refreshed every 10 minutes. Below
that is a grid of the latest maps — radar, satellite, current weather, snow cover and precipitation
— each opening full size when clicked. Their image lists are never cached either.

Football comes from API-Football's free plan, which allows 100 requests a day and only answers for
dates from yesterday to tomorrow. Each refresh asks for every fixture on today and tomorrow (two
requests) and keeps the seven competitions, at most once an hour; the result is also saved under the user
cache directory (`smart-dashboard/football.json`), so restarting the backend does not spend requests
again. After a failure the previous matches are served and the API is left alone for 10 minutes. The
dashboard widget lists the favorite teams' live and upcoming matches, live ones first, and opens
`/football` with every match by league and day. Clicking a team there adds it to or removes it from
the favorites, which are kept in the browser's localStorage and listed at the top of the page. Both load on page load and every hour; scores and
minutes are as of the last refresh.

The bus board is Minsktrans's HTML timetable for the Minsk bus station. The backend parses its table
and caches it for 30 minutes; after a failed refresh it keeps serving the previous board and leaves the
source alone for 30 seconds. Routes that drop off the board are retained for an hour after their
departure and marked as past. The widget lists only the next four upcoming international departures —
the routes the board shows without a number, except the few local or unknown routes that also lack one
— in Minsk time, refreshing every 30 minutes. Clicking it opens `/bus` filtered to the same
international routes; the switch there shows either those or the whole day's board, including the
retained past routes in a muted color. The next four departures are marked and earlier ones dimmed.

Border queues come from the State Border Committee's archive, which records the trucks, passenger
cars and buses (`G`, `L` and `A` for the exit direction) every two hours; a `-` count stays empty
rather than becoming zero. The backend caches each point and day for 10 minutes and serves the
previous records after a failed refresh, backing off for 30 seconds. The widget shows the latest
record for Каменный Лог, Брест and Берестовица and refreshes every 10 minutes; clicking it opens
`/border`, today's table at the selected crossing point, with a selector grouped by country
(Lithuania, Latvia, Poland and an empty Ukraine group) whose choice is kept in the URL as
`?point=`. A missing `date` on the API means today in Minsk. For the Polish points the backend also
reads granica.gov.pl's page of estimated waiting times (in hours, updated eight times a day), caches
it for 10 minutes and serves the previous snapshot after a failure. The page shows those estimates
in a "From Poland" card above the table for the selected Polish crossing, and the widget adds them
under Брест and Берестовица.

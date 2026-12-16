package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"time"
)

const (
	frankfurterBaseURL = "https://api.frankfurter.dev/v2"
	// Like NBRB, a slow upstream should fail quickly rather than hold up the dashboard.
	frankfurterTimeout = 5 * time.Second
)

var frankfurterSource = Source{ID: "frankfurter", Name: "Frankfurter"}

// Frankfurter's blended daily series starts with the euro's introduction.
var frankfurterEarliest = time.Date(1999, time.January, 1, 0, 0, 0, 0, time.UTC)

// frankfurterRate is one exchange rate record from the API.
type frankfurterRate struct {
	Date  string  `json:"date"`
	Base  string  `json:"base"`
	Quote string  `json:"quote"`
	Rate  float64 `json:"rate"`
}

// frankfurterClient is a thin wrapper over the Frankfurter exchange rate API.
type frankfurterClient struct {
	baseURL string
	http    *http.Client
}

func newFrankfurterClient(baseURL string) *frankfurterClient {
	return &frankfurterClient{baseURL: baseURL, http: &http.Client{Timeout: frankfurterTimeout}}
}

// rate returns the rate for one currency pair on a day.
func (c *frankfurterClient) rate(ctx context.Context, base, quote string, day time.Time) (frankfurterRate, error) {
	query := url.Values{"date": {day.Format(dateLayout)}}
	var rate frankfurterRate
	return rate, c.get(ctx, "/rate/"+url.PathEscape(base)+"/"+url.PathEscape(quote), query, &rate)
}

// rates returns one rate per day from from to to inclusive.
func (c *frankfurterClient) rates(ctx context.Context, base, quote string, from, to time.Time) ([]frankfurterRate, error) {
	query := url.Values{
		"from":   {from.Format(dateLayout)},
		"to":     {to.Format(dateLayout)},
		"base":   {base},
		"quotes": {quote},
	}
	var list []frankfurterRate
	return list, c.get(ctx, "/rates", query, &list)
}

func (c *frankfurterClient) get(ctx context.Context, path string, query url.Values, out any) error {
	target := c.baseURL + path
	if len(query) > 0 {
		target += "?" + query.Encode()
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("frankfurter %s: %w", path, err)
	}
	defer resp.Body.Close()

	switch {
	case resp.StatusCode == http.StatusNotFound:
		return errNoRate
	case resp.StatusCode != http.StatusOK:
		return fmt.Errorf("frankfurter %s: status %d", path, resp.StatusCode)
	}
	if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
		return fmt.Errorf("frankfurter %s: decode: %w", path, err)
	}
	return nil
}

// frankfurterProvider serves pairs that do not involve BYN (those stay with NBRB).
type frankfurterProvider struct {
	client *frankfurterClient
	now    func() time.Time
}

func newFrankfurterProvider(client *frankfurterClient) *frankfurterProvider {
	return &frankfurterProvider{client: client, now: time.Now}
}

func (p *frankfurterProvider) source() Source { return frankfurterSource }

func (p *frankfurterProvider) supports(base, quote string) bool {
	return base != byn && quote != byn && isKnownCurrency(base) && isKnownCurrency(quote)
}

func (p *frankfurterProvider) today() time.Time {
	now := p.now().UTC()
	return time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
}

func (p *frankfurterProvider) bounds() (time.Time, time.Time) {
	return frankfurterEarliest, p.today()
}

func (p *frankfurterProvider) rate(ctx context.Context, base, quote string, day time.Time) (float64, error) {
	ctx, cancel := context.WithTimeout(ctx, frankfurterTimeout)
	defer cancel()

	row, err := p.client.rate(ctx, base, quote, day)
	if err != nil {
		return 0, err
	}
	return roundSignificant(row.Rate, 6), nil
}

func (p *frankfurterProvider) history(ctx context.Context, base, quote string, from, to time.Time) ([]RatePoint, error) {
	ctx, cancel := context.WithTimeout(ctx, frankfurterTimeout)
	defer cancel()

	rows, err := p.client.rates(ctx, base, quote, from, to)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, errNoRate
	}

	sort.Slice(rows, func(i, j int) bool { return rows[i].Date < rows[j].Date })
	points := make([]RatePoint, len(rows))
	for i, row := range rows {
		points[i] = RatePoint{Date: row.Date, Rate: roundSignificant(row.Rate, 6)}
	}
	return points, nil
}

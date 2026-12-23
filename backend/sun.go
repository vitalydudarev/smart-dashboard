package main

import (
	"math"
	"time"
)

// sunSource identifies sunrise and sunset times calculated from the coordinates and date, rather
// than fetched from Belhydromet.
var sunSource = Source{ID: "solar", Name: "Solar calculation"}

type sunStatus string

const (
	sunNormal     sunStatus = "normal"
	sunPolarDay   sunStatus = "polar-day"
	sunPolarNight sunStatus = "polar-night"
)

// sunTimes are the sunrise and sunset on one calendar day at a location.
type sunTimes struct {
	// The UTC date the times were calculated for.
	Date time.Time
	// Sunrise and Sunset are zero on a polar day or polar night.
	Sunrise time.Time
	Sunset  time.Time
	Status  sunStatus
}

// calculateSunTimes computes sunrise and sunset for lat/lng on the calendar date of day, using the
// NOAA solar equations. The returned instants are in UTC; the UTC date may differ from Date for
// locations far from Greenwich. Sunrise and sunset are zero when the sun does not rise or set.
func calculateSunTimes(lat, lng float64, day time.Time) sunTimes {
	utcDay := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, time.UTC)
	result := sunTimes{Date: utcDay}

	// Julian day at 00:00 UTC, and the Julian century at midday (the middle of the solar day).
	jd := float64(utcDay.Unix())/86400 + 2440587.5
	t := (jd + 0.5 - 2451545.0) / 36525.0

	// Geometric mean longitude and anomaly of the sun, in degrees.
	l0 := normalizeDegrees(280.46646 + t*(36000.76983+0.0003032*t))
	m := 357.52911 + t*(35999.05029-0.0001537*t)
	mRad := m * degrees

	// Eccentricity of the Earth's orbit and the equation of the centre.
	e := 0.016708634 - t*(0.000042037+0.0000001267*t)
	c := math.Sin(mRad)*(1.914602-t*(0.004817+0.000014*t)) +
		math.Sin(2*mRad)*(0.019993-0.000101*t) +
		math.Sin(3*mRad)*0.000289

	// Apparent longitude of the sun and the corrected obliquity of the ecliptic.
	omega := 125.04 - 1934.136*t
	lambda := l0 + c - 0.00569 - 0.00478*math.Sin(omega*degrees)
	meanObliquity := 23 + (26+(21.448-t*(46.815+t*(0.00059-t*0.001813)))/60)/60
	obliquity := meanObliquity + 0.00256*math.Cos(omega*degrees)
	declination := math.Asin(math.Sin(obliquity*degrees) * math.Sin(lambda*degrees))

	// Equation of time in minutes.
	y := math.Tan(obliquity*degrees/2) * math.Tan(obliquity*degrees/2)
	l0Rad := l0 * degrees
	eqTime := 4 * radiansToDegrees * (y*math.Sin(2*l0Rad) -
		2*e*math.Sin(mRad) +
		4*e*y*math.Sin(mRad)*math.Cos(2*l0Rad) -
		0.5*y*y*math.Sin(4*l0Rad) -
		1.25*e*e*math.Sin(2*mRad))

	// Hour angle of sunrise and sunset, with the zenith at 90.833° to allow for refraction and the
	// sun's disc. Outside [-1, 1] the sun stays below or above the horizon all day.
	cosHourAngle := (math.Cos(90.833*degrees) - math.Sin(lat*degrees)*math.Sin(declination)) /
		(math.Cos(lat*degrees) * math.Cos(declination))
	switch {
	case math.IsNaN(cosHourAngle) || cosHourAngle > 1:
		result.Status = sunPolarNight
		return result
	case cosHourAngle < -1:
		result.Status = sunPolarDay
		return result
	}

	hourAngle := math.Acos(cosHourAngle) * radiansToDegrees
	// Minutes from 00:00 UTC; may fall outside the UTC day for locations far east or west.
	solarNoon := 720 - 4*lng - eqTime
	result.Sunrise = addMinutes(utcDay, solarNoon-4*hourAngle)
	result.Sunset = addMinutes(utcDay, solarNoon+4*hourAngle)
	result.Status = sunNormal
	return result
}

const (
	degrees          = math.Pi / 180
	radiansToDegrees = 180 / math.Pi
)

func normalizeDegrees(value float64) float64 {
	value = math.Mod(value, 360)
	if value < 0 {
		value += 360
	}
	return value
}

// addMinutes adds a possibly negative or fractional number of minutes to t, rounded to the second.
func addMinutes(t time.Time, minutes float64) time.Time {
	return t.Add(time.Duration(math.Round(minutes*60)) * time.Second)
}

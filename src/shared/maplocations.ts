// What the map preview can draw. Anything not listed here is reported as unsupported; Locco never draws a substitute. Countries are
// Natural Earth's (the `world-atlas` 1:10m data bundled with the app) inside a Europe-and-neighbours map area; disputed or partly
// recognised territories are left out on purpose. One region (Kaliningrad) has its own real polygon; places are points.
import type { LocationRef } from './types'

export const MAP_BOX = { lon: [-25, 65], lat: [25, 75] } as const // the part of the world the map preview draws
// The map is centred here (Lambert azimuthal equal-area).
export const MAP_CENTER = { lon: 20, lat: 52 } as const

// Natural Earth names (these exact strings are keys into the bundled data; `npm run check` verifies each one exists).
export const COUNTRIES = [
  'Albania', 'Andorra', 'Armenia', 'Austria', 'Azerbaijan', 'Belarus', 'Belgium', 'Bosnia and Herz.', 'Bulgaria', 'Croatia', 'Cyprus', 'Czechia',
  'Denmark', 'Estonia', 'Finland', 'France', 'Georgia', 'Germany', 'Greece', 'Hungary', 'Iceland', 'Iran', 'Iraq', 'Ireland', 'Israel', 'Italy',
  'Jordan', 'Kazakhstan', 'Latvia', 'Lebanon', 'Liechtenstein', 'Lithuania', 'Luxembourg', 'Macedonia', 'Malta', 'Moldova', 'Monaco', 'Montenegro',
  'Netherlands', 'Norway', 'Poland', 'Portugal', 'Romania', 'Russia', 'San Marino', 'Serbia', 'Slovakia', 'Slovenia', 'Spain', 'Sweden',
  'Switzerland', 'Syria', 'Turkey', 'Turkmenistan', 'Ukraine', 'United Kingdom', 'Uzbekistan', 'Vatican',
] as const

// A region is a real polygon (or polygons) of a country, picked out of the country's geometry by where it lies.
export const REGIONS: Record<string, { country: string; lon: [number, number]; lat: [number, number]; aliases: string[] }> = {
  Kaliningrad: { country: 'Russia', lon: [19, 24], lat: [53.5, 56], aliases: ['Kaliningrad Oblast', 'Kaliningrad region', 'Kalininqrad', 'Kalininqrad vilayəti', 'Kaliningrad exclave', 'Królewiec', 'Калининград', 'Калининградская область'] },
}

// Named points for labels and for zooming: [latitude, longitude].
export const PLACES: Record<string, { at: [number, number]; aliases: string[] }> = {
  'Kaliningrad (city)': { at: [54.7104, 20.4522], aliases: ['Kaliningrad city', 'Kalininqrad şəhəri'] },
  Warsaw: { at: [52.2297, 21.0122], aliases: ['Varşava', 'Warszawa'] },
  'Gdańsk': { at: [54.352, 18.6466], aliases: ['Gdansk', 'Qdansk'] },
  Vilnius: { at: [54.6872, 25.2797], aliases: ['Vilnüs'] },
  Moscow: { at: [55.7558, 37.6173], aliases: ['Moskva'] },
  Berlin: { at: [52.52, 13.405], aliases: [] },
  Baku: { at: [40.4093, 49.8671], aliases: ['Bakı'] },
  Yerevan: { at: [40.1792, 44.4991], aliases: ['İrəvan'] },
  Tbilisi: { at: [41.7151, 44.8271], aliases: ['Tiflis'] },
  Minsk: { at: [53.9006, 27.559], aliases: [] },
  Kyiv: { at: [50.4501, 30.5234], aliases: ['Kiev', 'Kiyev'] },
  Riga: { at: [56.9496, 24.1052], aliases: ['Rīga'] },
  Tallinn: { at: [59.437, 24.7536], aliases: [] },
  Prague: { at: [50.0755, 14.4378], aliases: ['Praqa'] },
  Istanbul: { at: [41.0082, 28.9784], aliases: ['İstanbul'] },
  Ankara: { at: [39.9334, 32.8597], aliases: [] },
}

// Other ways to write a country: English long forms and the Azerbaijani, Polish and Russian names most likely to turn up.
const COUNTRY_ALIASES: Record<string, string[]> = {
  Poland: ['Polşa', 'Polska', 'Polen', 'Польша'], Russia: ['Rusiya', 'Rossiya', 'Rosja', 'Russian Federation', 'Россия'], Azerbaijan: ['Azərbaycan', 'Azerbaycan'],
  Armenia: ['Ermənistan', 'Armenija'], Germany: ['Almaniya', 'Deutschland', 'Niemcy'], Lithuania: ['Litva', 'Litwa'], Latvia: ['Latviya', 'Łotwa'], Estonia: ['Estoniya'],
  Belarus: ['Belarus', 'Belarusiya', 'Białoruś'], Ukraine: ['Ukrayna', 'Ukraina'], Georgia: ['Gürcüstan', 'Gruzja'], Turkey: ['Türkiyə', 'Türkiye', 'Turkiye'],
  Czechia: ['Czech Republic', 'Çexiya'], Slovakia: ['Slovakiya'], Hungary: ['Macarıstan'], Romania: ['Rumıniya'], Bulgaria: ['Bolqarıstan'], Sweden: ['İsveç'],
  Finland: ['Finlandiya'], Norway: ['Norveç'], Denmark: ['Danimarka'], France: ['Fransa'], Italy: ['İtaliya'], Spain: ['İspaniya'], Greece: ['Yunanıstan'],
  'United Kingdom': ['UK', 'Britain', 'Great Britain', 'Böyük Britaniya'], 'Bosnia and Herz.': ['Bosnia and Herzegovina', 'Bosnia'], Macedonia: ['North Macedonia'],
  Moldova: ['Moldova'], Iran: ['İran'], Iraq: ['İraq'], Kazakhstan: ['Qazaxıstan'], Switzerland: ['İsveçrə'], Austria: ['Avstriya'], Netherlands: ['Hollandiya'], Belgium: ['Belçika'],
}

// "Polşa" and "polsa" and "POLŞA" are the same name; case and accents are ignored.
export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ı/g, 'i').replace(/ə/g, 'e').replace(/ł/g, 'l').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

type Kind = LocationRef['kind']
const index = (() => {
  const m: Record<Kind, Map<string, string>> = { country: new Map(), region: new Map(), place: new Map() }
  for (const c of COUNTRIES) { m.country.set(norm(c), c); for (const a of COUNTRY_ALIASES[c] ?? []) m.country.set(norm(a), c) }
  for (const [r, d] of Object.entries(REGIONS)) { m.region.set(norm(r), r); for (const a of d.aliases) m.region.set(norm(a), r) }
  for (const [p, d] of Object.entries(PLACES)) { m.place.set(norm(p), p); for (const a of d.aliases) m.place.set(norm(a), p) }
  return m
})()

// The canonical location for a name, or null when the preview can't draw it. Without a kind, regions win over countries and places
// ("Kaliningrad" is the region; the city is "Kaliningrad (city)").
export function resolveLocation(name: unknown, kind?: unknown): LocationRef | null {
  if (typeof name !== 'string' || !name.trim()) return null
  const order: Kind[] = kind === 'country' || kind === 'region' || kind === 'place' ? [kind] : ['region', 'country', 'place']
  for (const k of order) { const hit = index[k].get(norm(name)); if (hit) return { kind: k, name: hit } }
  return null
}

// What the planner is told it can use.
export const supportedText = () => [
  `Countries (use these exact names): ${COUNTRIES.join(', ')}.`,
  `Regions: ${Object.keys(REGIONS).join(', ')} (Kaliningrad Oblast, a real polygon).`,
  `Places (points, for labels and zooming): ${Object.keys(PLACES).join(', ')}.`,
].join('\n')

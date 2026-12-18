import { KERALA_DISTRICTS } from '@drms/contracts';
import { nearestDistrict } from './geo.js';

/**
 * Place names for points, and points for place names, from OpenStreetMap's
 * Nominatim service.
 *
 * Used for two things the district table cannot do: naming the district a
 * point is really in (the nearest district CENTRE is wrong near a border), and
 * turning "near Aluva Metro Station" into a pin, or a pin into "Aluva – Munnar
 * Road, Thottakkattukara, Aluva".
 *
 * It is a convenience, never a dependency. With no network — an exam hall —
 * or with GEOCODER=off, or when Nominatim is slow, every call falls back to
 * the district table at once, and nothing that depends on it stops working.
 *
 * Nominatim's usage policy asks for an identifying User-Agent, at most one
 * request a second, and caching. All three are done here, on the server, which
 * is why the browser does not call Nominatim itself.
 */

const BASE = 'https://nominatim.openstreetmap.org';
const TIMEOUT_MS = 4000;
const MIN_GAP_MS = 1100;
const MAX_QUEUE = 4;          // beyond this, answer from the fallback rather than wait
const KERALA_VIEWBOX = '74.80,12.85,77.45,8.15';   // lon,lat of two corners

const enabled = () => process.env.GEOCODER !== 'off';
const userAgent = () =>
  process.env.GEOCODER_USER_AGENT ?? 'DisasterAid/1.0 (disaster relief coordination; MCA project)';

// ---------------------------------------------------------------- polite --
let lastCall = 0;
let queued = 0;
let chain: Promise<unknown> = Promise.resolve();

/** Run `fn` no sooner than MIN_GAP_MS after the previous call. */
function throttled<T>(fn: () => Promise<T>): Promise<T> {
  queued++;
  const run = chain.then(async () => {
    const wait = lastCall + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastCall = Date.now();
    return fn();
  }).finally(() => { queued--; });
  chain = run.catch(() => undefined);
  return run;
}

const cache = new Map<string, { at: number; value: unknown }>();
const CACHE_MS = 24 * 60 * 60 * 1000;
function cached<T>(key: string): T | undefined {
  const hit = cache.get(key);
  if (!hit || Date.now() - hit.at > CACHE_MS) return undefined;
  return hit.value as T;
}
function remember(key: string, value: unknown) {
  if (cache.size >= 1000) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: Date.now(), value });
}

async function call(path: string): Promise<any | null> {
  if (!enabled() || queued >= MAX_QUEUE) return null;
  try {
    return await throttled(async () => {
      const res = await fetch(`${BASE}${path}`, {
        headers: { 'User-Agent': userAgent(), 'Accept-Language': 'en' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return res.ok ? res.json() : null;
    });
  } catch {
    return null;   // offline, slow or refused: the caller falls back
  }
}

// ----------------------------------------------------------- vocabulary ---
const ALIASES: Record<string, string> = {
  trivandrum: 'Thiruvananthapuram', quilon: 'Kollam', alleppey: 'Alappuzha',
  cochin: 'Ernakulam', kochi: 'Ernakulam', trichur: 'Thrissur', palghat: 'Palakkad',
  calicut: 'Kozhikode', cannanore: 'Kannur', kasargod: 'Kasaragod',
};

/** Nominatim's district name, as one of ours, or null. */
function toDistrict(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const n = name.toLowerCase().replace(/\s+district$/, '').trim();
  return KERALA_DISTRICTS.find(d => d.toLowerCase() === n) ?? ALIASES[n] ?? null;
}

/** "Aluva – Munnar Road, Thottakkattukara, Aluva": the few parts a person would say. */
function toLabel(a: any, name?: string): string | null {
  if (!a) return null;
  const parts = [
    name || a.amenity || a.building || a.shop || a.tourism || a.road,
    a.neighbourhood || a.suburb || a.quarter || a.hamlet || a.village,
    a.town || a.city || a.municipality || a.county,
  ].filter((p, i, all): p is string => typeof p === 'string' && p.length > 0 && all.indexOf(p) === i);
  return parts.length ? parts.join(', ').slice(0, 160) : null;
}

// ---------------------------------------------------------------- public --
export interface Place {
  district: string;
  inServiceArea: boolean;
  /** A readable address for the point, when the geocoder could name it. */
  label: string | null;
  /** Whether district and label came from the map data or from the district table. */
  source: 'geocoder' | 'centroid';
}

/** What is at this point: its district, and a name for it. */
export async function reverse(lat: number, lng: number): Promise<Place> {
  const fallback = nearestDistrict(lat, lng);
  const key = `r:${lat.toFixed(4)},${lng.toFixed(4)}`;
  const hit = cached<Place>(key);
  if (hit) return hit;

  const r = await call(`/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lng}`);
  if (!r?.address) {
    return { district: fallback.district, inServiceArea: fallback.inServiceArea, label: null, source: 'centroid' };
  }
  const inKerala = r.address.state === 'Kerala';
  const place: Place = {
    district: toDistrict(r.address.state_district) ?? toDistrict(r.address.county) ?? fallback.district,
    // The map data knows the state border exactly; the district table only
    // knows distances to centres.
    inServiceArea: inKerala,
    label: toLabel(r.address, r.name),
    source: 'geocoder',
  };
  remember(key, place);
  return place;
}

export interface SearchResult { label: string; latitude: number; longitude: number; district: string; }

/** Places in Kerala matching a name — a landmark, a junction, a school. */
export async function search(q: string): Promise<SearchResult[]> {
  const key = `s:${q.toLowerCase()}`;
  const hit = cached<SearchResult[]>(key);
  if (hit) return hit;

  const r = await call(`/search?format=jsonv2&addressdetails=1&limit=6&countrycodes=in` +
    `&viewbox=${KERALA_VIEWBOX}&bounded=1&q=${encodeURIComponent(q)}`);
  if (!Array.isArray(r)) return [];
  const results = r
    .filter((p: any) => p.address?.state === 'Kerala')
    .map((p: any) => {
      const lat = Number(p.lat), lng = Number(p.lon);
      return {
        label: toLabel(p.address, p.name) ?? String(p.display_name).split(',').slice(0, 3).join(','),
        latitude: lat,
        longitude: lng,
        district: toDistrict(p.address?.state_district) ?? nearestDistrict(lat, lng).district,
      };
    });
  remember(key, results);
  return results;
}

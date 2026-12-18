import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Api } from './api';

export interface Fix {
  latitude: number;
  longitude: number;
  /** Radius, in metres, within which the device says the true position lies. */
  accuracyM: number;
}

/** What the server knows about a point: its district, and a readable name for it. */
export interface Place {
  district: string;
  inServiceArea: boolean;
  label: string | null;
  source: 'geocoder' | 'centroid';
}

export interface SearchResult { label: string; latitude: number; longitude: number; district: string; }

export type LocateFailure = 'UNSUPPORTED' | 'INSECURE' | 'DENIED' | 'UNAVAILABLE' | 'TIMEOUT';

export class LocateError extends Error {
  constructor(public readonly reason: LocateFailure, message: string) { super(message); }
}

/**
 * How far to trust a fix.
 *
 *  precise  ≤ 100 m   satellite GPS, outdoors: good enough to walk to
 *  fair     ≤ 1 km    GPS indoors, or Wi-Fi positioning: the right street
 *  rough    > 1 km    usually a laptop or a network guess: the right town, at best
 *
 * A rough fix is never presented as "your location". It is shown as a large
 * circle with a request to move the pin, because sending a volunteer to the
 * middle of a 3 km circle is sending them to the wrong house.
 */
export type FixQuality = 'precise' | 'fair' | 'rough';
export const quality = (accuracyM: number): FixQuality =>
  accuracyM <= 100 ? 'precise' : accuracyM <= 1000 ? 'fair' : 'rough';

/**
 * The device's position, with every failure given a sentence a person under
 * stress can act on.
 *
 * Failure is the normal case, not the exception: permission refused, a laptop
 * with no GPS, a phone indoors, a page served over plain HTTP. Every caller
 * treats a fix as an improvement, never a requirement — a request must still go
 * through without one.
 */
@Injectable({ providedIn: 'root' })
export class LocationService {
  private api = inject(Api);

  private preflight(): void {
    if (!('geolocation' in navigator)) {
      throw new LocateError('UNSUPPORTED', 'This browser cannot share your location.');
    }
    // Browsers expose location only to HTTPS pages (and localhost).
    if (!window.isSecureContext) {
      throw new LocateError('INSECURE', 'Location is only available when the site is opened over HTTPS.');
    }
  }

  private toError(e: GeolocationPositionError): LocateError {
    // Each caller adds what happens instead, which differs by screen.
    return e.code === e.PERMISSION_DENIED
      ? new LocateError('DENIED', 'Location permission was refused.')
      : e.code === e.TIMEOUT
        ? new LocateError('TIMEOUT', 'Finding your position took too long.')
        : new LocateError('UNAVAILABLE', 'Your position could not be found.');
  }

  /**
   * The best fix the device can give within `maxMs`.
   *
   * A phone's first reading is often a coarse network estimate, followed a few
   * seconds later by a satellite fix tens of times better. Taking the first
   * reading — as a single getCurrentPosition call does — keeps the bad one. This
   * watches the position instead, keeps the most accurate reading, reports each
   * improvement through `onProgress`, and stops early once it is good enough.
   */
  best(opts: { maxMs?: number; goodEnoughM?: number; onProgress?: (f: Fix) => void } = {}): Promise<Fix> {
    const maxMs = opts.maxMs ?? 12000;
    const goodEnough = opts.goodEnoughM ?? 30;
    try { this.preflight(); } catch (e) { return Promise.reject(e); }

    return new Promise((resolve, reject) => {
      let best: Fix | null = null;
      let done = false;
      const finish = (err?: LocateError) => {
        if (done) return;
        done = true;
        navigator.geolocation.clearWatch(id);
        clearTimeout(timer);
        if (best) resolve(best); else reject(err ?? new LocateError('TIMEOUT', 'Finding your position took too long.'));
      };
      const id = navigator.geolocation.watchPosition(
        p => {
          const f = { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy) };
          if (!best || f.accuracyM < best.accuracyM) {
            best = f;
            opts.onProgress?.(f);
          }
          if (f.accuracyM <= goodEnough) finish();
        },
        e => finish(this.toError(e)),
        { enableHighAccuracy: true, timeout: maxMs, maximumAge: 30000 },
      );
      const timer = setTimeout(() => finish(), maxMs);
    });
  }

  /** A single quick reading, for when a few seconds of refinement is not wanted. */
  current(timeoutMs = 10000): Promise<Fix> {
    return this.best({ maxMs: timeoutMs, goodEnoughM: Number.POSITIVE_INFINITY });
  }

  /**
   * Whether the browser will hand over a position without asking. 'granted'
   * lets a screen locate silently; 'prompt' means a dialog would appear, so it
   * should wait for a click.
   */
  async permission(): Promise<'granted' | 'prompt' | 'denied' | 'unknown'> {
    try {
      const s = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
      return s.state;
    } catch {
      return 'unknown';
    }
  }

  /** The district a point is in, and a name for it (see backend/src/lib/geocoder.ts). */
  reverse(lat: number, lng: number): Promise<Place> {
    return firstValueFrom(this.api.get<Place>('/geo/reverse', { lat, lng }));
  }

  /** Places in Kerala matching a name. Empty when the geocoder cannot be reached. */
  async search(q: string): Promise<SearchResult[]> {
    return (await firstValueFrom(this.api.get<{ items: SearchResult[] }>('/geo/search', { q }))).items;
  }
}

/** "±12 m", "±1.4 km" — the accuracy as a person would say it. */
export function accuracyText(m: number | null | undefined): string {
  if (m == null) return '';
  return m < 1000 ? `±${m} m` : `±${(m / 1000).toFixed(1)} km`;
}

import {
  Component, ElementRef, NgZone, OnDestroy, afterNextRender, effect, inject, input, output, signal, viewChild,
} from '@angular/core';
import * as L from 'leaflet';
import { createMap, type MapHandle } from './map';
import {
  LocationService, LocateError, accuracyText, quality, type SearchResult,
} from '../core/services/geolocation';

/** A point someone chose: a device fix (with its accuracy) or a pin they placed. */
export interface PickedLocation {
  latitude: number;
  longitude: number;
  source: 'GPS' | 'PIN';
  accuracyM: number | null;
  /** Set when the point came from a place search: the place's name. */
  label?: string;
}

/**
 * Choose a point on a map — the one control every screen that needs a
 * location shares.
 *
 * Three ways in, because each fails somewhere the others do not:
 *   · "Use my current location" watches the device for a few seconds and keeps
 *     the best fix, showing it improve;
 *   · tapping the map, or dragging the pin, marks a point by hand — for someone
 *     asking for help for a relative, or whose device guessed wrong;
 *   · searching a landmark ("Aluva Metro Station") drops the pin on it.
 *
 * A device fix is drawn inside its accuracy circle, so "±3 km" is seen, not
 * read. Moving the pin by hand turns it into a PIN: exact where the person put
 * it. The parent decides what the point means; this only reports it.
 */
@Component({
  selector: 'app-location-picker',
  imports: [],
  template: `
    <!-- Not a <form>: this sits inside other forms, and Enter here must search,
         never submit the request around it. -->
    <div class="mb-2 flex flex-wrap items-center gap-2">
      <div class="relative flex min-w-0 flex-1 gap-2">
        <input [value]="query()" (input)="query.set($any($event.target).value)"
               (keydown.enter)="$event.preventDefault(); runSearch()"
               placeholder="Search a place or landmark" aria-label="Search a place or landmark"
               class="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-600">
        <button type="button" (click)="runSearch()" [disabled]="searching()"
                class="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold hover:bg-gray-50 disabled:opacity-50">
          {{ searching() ? 'Searching…' : 'Find' }}
        </button>
        @if (results(); as rs) {
          <div class="absolute inset-x-0 top-full z-[1100] mt-1 max-h-64 overflow-y-auto rounded-lg border border-gray-200 bg-white shadow-lg">
            @for (r of rs; track $index) {
              <button type="button" (click)="choose(r)"
                      class="block w-full border-b border-gray-100 px-3 py-2 text-left text-sm last:border-0 hover:bg-blue-50">
                <span class="block text-gray-900">{{ r.label }}</span>
                <span class="block text-xs text-gray-500">{{ r.district }}</span>
              </button>
            } @empty {
              <p class="px-3 py-3 text-sm text-gray-500">
                No places found. Try a nearby landmark or junction, or tap the map.
              </p>
            }
            <button type="button" (click)="results.set(null)"
                    class="block w-full bg-gray-50 px-3 py-1.5 text-center text-xs font-semibold text-gray-600 hover:bg-gray-100">Close</button>
          </div>
        }
      </div>
      @if (allowGps()) {
        <button type="button" (click)="locate()" [disabled]="locating()"
                class="rounded-lg border border-blue-300 bg-white px-3 py-2 text-xs font-semibold text-blue-900 hover:bg-blue-50 disabled:opacity-60">
          {{ locating() ? 'Locating…' : '📍 Use my current location' }}
        </button>
      }
    </div>

    <!-- isolate: Leaflet's panes use z-index 400–1000, which would otherwise
         paint over the sticky header and the dialogs. -->
    <div class="relative isolate z-0 overflow-hidden rounded-lg border border-gray-300">
      <div #host class="w-full bg-gray-100" [class]="height()"></div>

      @if (locating()) {
        <div class="absolute inset-x-2 top-2 z-[1000] rounded-md bg-white/95 px-3 py-2 text-xs text-gray-800 shadow">
          <span class="mr-1 inline-block h-2 w-2 animate-pulse rounded-full bg-blue-600"></span>
          Finding your position…
          @if (progress() != null) { <span class="font-semibold">{{ accuracyText(progress()) }} so far</span> }
        </div>
      }
      <p class="pointer-events-none absolute inset-x-2 bottom-2 z-[1000] rounded bg-white/90 px-2 py-1 text-center text-[11px] text-gray-600 shadow">
        {{ value() ? 'Drag the pin, or tap the map, to move it' : 'Tap the map to place a pin' }}
      </p>
      @if (tilesFailed()) {
        <p class="absolute inset-x-2 top-2 z-[1000] rounded bg-white/95 px-2 py-1 text-[11px] text-gray-600 shadow">
          The map background needs an internet connection. A pin placed here is still exact.
        </p>
      }
    </div>

    @if (error()) {
      <p class="mt-1.5 text-xs text-amber-800">{{ error() }}</p>
    }
  `,
})
export class LocationPicker implements OnDestroy {
  private geo = inject(LocationService);
  private zone = inject(NgZone);

  /** The current point, or null for none. The parent owns it. */
  readonly value = input<PickedLocation | null>(null);
  /** Where to look when there is no point: usually the district centre. */
  readonly centre = input<{ lat: number; lng: number } | null>(null);
  /** Ask the device for a fix as soon as the map appears (when there is no point yet). */
  readonly autoLocate = input(false);
  readonly allowGps = input(true);
  readonly height = input('h-72');

  readonly picked = output<PickedLocation>();

  readonly locating = signal(false);
  readonly progress = signal<number | null>(null);
  readonly error = signal<string | null>(null);
  readonly tilesFailed = signal(false);
  readonly searching = signal(false);
  readonly results = signal<SearchResult[] | null>(null);
  readonly query = signal('');

  readonly accuracyText = accuracyText;

  private host = viewChild.required<ElementRef<HTMLElement>>('host');
  private handle?: MapHandle;
  private marker?: L.Marker;
  private circle?: L.Circle;
  /** Re-fit the view on the next value change — true unless the change was a drag or a tap. */
  private fitNext = true;

  private readonly pinIcon = L.divIcon({
    className: 'map-pin-icon',
    html: '<div class="map-pin"></div>',   // a constant — never interpolate data into divIcon html
    iconSize: [30, 40],
    iconAnchor: [15, 38],
  });

  /** True while Leaflet animates a zoom; a move requested then waits for it. */
  private zooming = false;
  private pendingMove: (() => void) | null = null;

  constructor() {
    afterNextRender(() => {
      this.zone.runOutsideAngular(() => {
        // Open where the pin is, or where the parent says to look — not over
        // all of Kerala and then zoom (see createMap).
        const v = this.value(), c = this.centre();
        this.handle = createMap(this.host().nativeElement, {
          scrollWheelZoom: true,
          onTilesFailed: () => this.tilesFailed.set(true),
          centre: v ? [v.latitude, v.longitude] : c ? [c.lat, c.lng] : undefined,
          zoom: v ? 16 : c ? 12 : undefined,
        });
        const map = this.handle.map;
        map.on('click', (e: L.LeafletMouseEvent) => this.place(e.latlng.lat, e.latlng.lng));
        map.on('zoomstart', () => { this.zooming = true; });
        map.on('zoomend', () => {
          this.zooming = false;
          const next = this.pendingMove;
          this.pendingMove = null;
          next?.();
        });
        this.render(true);
      });
      if (this.autoLocate() && !this.value()) this.locate();
    });

    effect(() => {
      this.value();
      const fit = this.fitNext;
      this.fitNext = true;
      if (this.handle) this.zone.runOutsideAngular(() => this.render(fit));
    });

    // With no pin, follow the centre the parent gives (a district change, or
    // the district list arriving after the map was drawn).
    effect(() => {
      const c = this.centre();
      if (this.handle && c && !this.value()) {
        this.zone.runOutsideAngular(() => this.move(map => map.setView([c.lat, c.lng], 12)));
      }
    });
  }

  /**
   * Move the view — now, or as soon as a running zoom animation ends. Leaflet
   * drops a setView that arrives mid-animation, and the map then settles
   * wherever the animation was heading; queueing the latest move avoids that.
   */
  private move(fn: (map: L.Map) => void): void {
    const map = this.handle?.map;
    if (!map) return;
    if (this.zooming) this.pendingMove = () => fn(map);
    else fn(map);
  }

  /** A point placed by hand — a tap, a drag. Exact where the person put it. */
  private place(lat: number, lng: number): void {
    this.fitNext = false;
    this.zone.run(() => {
      this.error.set(null);
      this.picked.emit({ latitude: lat, longitude: lng, source: 'PIN', accuracyM: null });
    });
  }

  async locate(): Promise<void> {
    this.locating.set(true);
    this.progress.set(null);
    this.error.set(null);
    try {
      const f = await this.geo.best({
        maxMs: 12000, goodEnoughM: 30,
        onProgress: p => this.zone.run(() => this.progress.set(p.accuracyM)),
      });
      this.fitNext = true;
      this.picked.emit({ latitude: f.latitude, longitude: f.longitude, source: 'GPS', accuracyM: f.accuracyM });
    } catch (e) {
      const why = e instanceof LocateError ? e.message : 'Your position could not be found.';
      this.error.set(`${why} Tap the map or search for a place instead.`);
    } finally {
      this.locating.set(false);
    }
  }

  async runSearch(): Promise<void> {
    const q = this.query().trim();
    if (q.length < 3) { this.error.set('Type at least three letters to search.'); return; }
    this.searching.set(true);
    this.error.set(null);
    try {
      this.results.set(await this.geo.search(q));
    } catch {
      this.results.set([]);
    } finally {
      this.searching.set(false);
    }
  }

  choose(r: SearchResult): void {
    this.results.set(null);
    this.fitNext = true;
    this.picked.emit({ latitude: r.latitude, longitude: r.longitude, source: 'PIN', accuracyM: null, label: r.label });
  }

  private render(fit: boolean): void {
    const map = this.handle?.map;
    if (!map) return;
    const v = this.value();

    if (!v) {
      this.marker?.remove(); this.marker = undefined;
      this.circle?.remove(); this.circle = undefined;
      const c = this.centre();
      if (fit && c) this.move(m => m.setView([c.lat, c.lng], 12));
      return;
    }

    const at: L.LatLngTuple = [v.latitude, v.longitude];
    if (!this.marker) {
      this.marker = L.marker(at, { draggable: true, autoPan: true, icon: this.pinIcon, keyboard: true, title: 'Drag to move' })
        .on('dragend', () => {
          const p = this.marker!.getLatLng();
          this.place(p.lat, p.lng);
        })
        .addTo(map);
    } else {
      this.marker.setLatLng(at);
    }

    // A device fix shows its uncertainty; a hand-placed pin has none.
    this.circle?.remove(); this.circle = undefined;
    if (v.source === 'GPS' && v.accuracyM != null) {
      const colour = quality(v.accuracyM) === 'precise' ? '#2563eb' : '#d97706';
      this.circle = L.circle(at, {
        radius: Math.max(v.accuracyM, 10), color: colour, weight: 1, fillColor: colour, fillOpacity: 0.12,
        interactive: false,
      }).addTo(map);
    }

    if (fit) {
      const bounds = this.circle?.getBounds();
      this.move(m => bounds
        ? m.fitBounds(bounds, { padding: [30, 30], maxZoom: 17 })
        : m.setView(at, Math.max(m.getZoom(), 16)));
    }
  }

  ngOnDestroy(): void { this.handle?.destroy(); }
}

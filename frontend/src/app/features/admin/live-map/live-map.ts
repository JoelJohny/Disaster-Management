import {
  Component, ElementRef, NgZone, OnDestroy, afterNextRender, computed, inject, signal, viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import * as L from 'leaflet';
import { Api, type ApiError } from '../../../core/services/api';
import { accuracyText } from '../../../core/services/geolocation';
import { createMap, el, URGENCY_COLOR, type MapHandle } from '../../../shared/map';
import { URGENCY_CLASS, STATUS_CLASS, label, when } from '../../../shared/ui';

interface MapRequest {
  id: number; reference: string; categoryCode: string; categoryName: string;
  urgency: string; status: string; peopleCount: number; locationText: string;
  district: string; latitude: number; longitude: number;
  locationSource: 'GPS' | 'PIN' | 'DISTRICT'; accuracyM: number | null;
  submittedAt: string; volunteerName: string | null;
}
interface MapCamp {
  id: number; name: string; address: string; district: string;
  capacity: number; currentOccupancy: number; status: 'OPEN' | 'FULL' | 'CLOSED';
  contactPhone: string | null; latitude: number; longitude: number;
}
interface MapZone {
  id: number; title: string; severity: string;
  latitude: number; longitude: number; radiusKm: number;
}
interface OperationsMap {
  requests: MapRequest[]; camps: MapCamp[]; disasters: MapZone[]; generatedAt: string;
}

/** How often the picture refreshes while the screen is open. */
const REFRESH_MS = 30_000;

type LayerKey = 'requests' | 'camps' | 'zones';
const LAYERS: { key: LayerKey; label: string }[] = [
  { key: 'requests', label: 'Requests' },
  { key: 'camps',    label: 'Camps' },
  { key: 'zones',    label: 'Event zones' },
];

/**
 * The administrator's live operations map.
 *
 * Every open request at its reported position, coloured by urgency; every
 * relief camp with its occupancy; the zone of each active event. A filled dot
 * is waiting for a volunteer, a hollow one has somebody on the way, and a
 * dashed outline marks a position that is only the district centre.
 *
 * It refreshes itself every 30 seconds, by polling — the same choice the
 * notification bell makes, for the same reason: nothing here needs to be
 * faster than that, and a socket would be one more thing to fail.
 */
@Component({
  selector: 'app-live-map',
  templateUrl: './live-map.html',
})
export class LiveMap implements OnDestroy {
  private api = inject(Api);
  private router = inject(Router);
  private zone = inject(NgZone);

  private host = viewChild.required<ElementRef<HTMLElement>>('host');
  private handle?: MapHandle;
  private layers?: Record<LayerKey, L.LayerGroup>;
  private markers = new Map<number, L.CircleMarker>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private fitted = false;

  readonly data = signal<OperationsMap | null>(null);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly tilesFailed = signal(false);
  readonly show = signal<Record<LayerKey, boolean>>({ requests: true, camps: true, zones: true });
  readonly LAYERS = LAYERS;

  readonly waiting = computed(() =>
    (this.data()?.requests ?? []).filter(r => r.status === 'SUBMITTED'));
  readonly underway = computed(() =>
    (this.data()?.requests ?? []).filter(r => r.status !== 'SUBMITTED'));
  readonly gpsShare = computed(() => {
    const all = this.data()?.requests ?? [];
    return all.length ? Math.round(100 * all.filter(r => r.locationSource !== 'DISTRICT').length / all.length) : 0;
  });
  readonly campsWithSpace = computed(() =>
    (this.data()?.camps ?? []).filter(c => c.status === 'OPEN' && c.currentOccupancy < c.capacity).length);

  readonly URGENCY_CLASS = URGENCY_CLASS;
  readonly STATUS_CLASS = STATUS_CLASS;
  readonly URGENCY_COLOR = URGENCY_COLOR;
  readonly label = label;
  readonly when = when;

  constructor() {
    afterNextRender(() => {
      this.zone.runOutsideAngular(() => {
        this.handle = createMap(this.host().nativeElement, {
          scrollWheelZoom: true,
          onTilesFailed: () => this.tilesFailed.set(true),
        });
        const map = this.handle.map;
        this.layers = {
          zones: L.layerGroup().addTo(map),
          camps: L.layerGroup().addTo(map),
          requests: L.layerGroup().addTo(map),
        };
        this.timer = setInterval(() => this.load(), REFRESH_MS);
      });
      this.load();
    });
  }

  async load(): Promise<void> {
    this.error.set(null);
    try {
      const d = await firstValueFrom(this.api.get<OperationsMap>('/map'));
      this.data.set(d);
      this.zone.runOutsideAngular(() => this.draw(d));
    } catch (e) {
      this.error.set((e as ApiError).message ?? 'Could not load the map.');
    } finally {
      this.loading.set(false);
    }
  }

  toggle(layer: LayerKey): void {
    const next = { ...this.show(), [layer]: !this.show()[layer] };
    this.show.set(next);
    const map = this.handle?.map;
    const group = this.layers?.[layer];
    if (!map || !group) return;
    if (next[layer]) group.addTo(map); else group.remove();
  }

  /** From the side list: pan to a request and open its popup. */
  focus(r: MapRequest): void {
    const m = this.markers.get(r.id);
    if (!m || !this.handle) return;
    if (!this.show().requests) this.toggle('requests');
    this.zone.runOutsideAngular(() => {
      this.handle!.map.flyTo(m.getLatLng(), Math.max(this.handle!.map.getZoom(), 13), { duration: 0.6 });
      m.openPopup();
    });
  }

  private draw(d: OperationsMap): void {
    if (!this.handle || !this.layers) return;
    const { requests, camps, zones } = this.layers;
    requests.clearLayers(); camps.clearLayers(); zones.clearLayers();
    this.markers.clear();

    for (const z of d.disasters) {
      L.circle([z.latitude, z.longitude], {
        radius: z.radiusKm * 1000, color: '#dc2626', weight: 1.5, dashArray: '8 6',
        fillColor: '#dc2626', fillOpacity: 0.05, interactive: false,
      }).addTo(zones);
    }

    for (const c of d.camps) {
      const kind = c.status === 'OPEN' ? 'open' : c.status === 'FULL' ? 'full' : 'closed';
      L.marker([c.latitude, c.longitude], {
        icon: L.divIcon({
          className: `map-camp-icon map-camp-icon--${kind}`,
          html: '⌂',          // a constant — never interpolate data into divIcon html
          iconSize: [22, 22],
        }),
        title: c.name,
        zIndexOffset: -100,   // requests are what the administrator is looking for
      }).bindPopup(() => this.campPopup(c)).addTo(camps);
    }

    // Least urgent first, so critical dots are drawn on top where they overlap.
    const order = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
    const sorted = [...d.requests].sort((a, b) => order.indexOf(a.urgency) - order.indexOf(b.urgency));
    for (const r of sorted) {
      const colour = URGENCY_COLOR[r.urgency] ?? URGENCY_COLOR['MEDIUM'];
      const waiting = r.status === 'SUBMITTED';
      const m = L.circleMarker([r.latitude, r.longitude], {
        radius: 6 + Math.min(r.peopleCount, 6),
        color: r.locationSource !== 'DISTRICT' ? '#ffffff' : colour,
        weight: 2,
        dashArray: r.locationSource !== 'DISTRICT' ? undefined : '3 3',
        fillColor: colour,
        fillOpacity: waiting ? 0.9 : 0.25,
      }).bindPopup(() => this.requestPopup(r)).addTo(requests);
      this.markers.set(r.id, m);
    }

    // Fit once, on the first load. Refitting on every refresh would yank the
    // view away from wherever the administrator had panned to.
    //
    // Fit to the open requests, which are what needs attention. Fitting to
    // every camp as well pulls in closed camps from past events at the far end
    // of the state and shrinks the live cluster to a corner.
    if (!this.fitted) {
      const where = d.requests.length ? d.requests : d.camps.filter(c => c.status !== 'CLOSED');
      const points = where.map(p => [p.latitude, p.longitude] as L.LatLngTuple);
      if (points.length) this.handle.map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 13 });
      this.fitted = true;
    }
  }

  // Popups are built from DOM nodes with textContent, never from HTML strings:
  // landmarks and camp names were typed by users.
  private requestPopup(r: MapRequest): HTMLElement {
    const box = el('div');
    box.append(
      el('div', 'font-mono text-[11px] text-gray-500', r.reference),
      el('div', 'text-sm font-semibold text-gray-900', `${r.categoryName} · ${label(r.urgency)}`),
      el('div', 'mt-1 text-gray-700', `${r.peopleCount} ${r.peopleCount === 1 ? 'person' : 'people'} · ${r.locationText}`),
      el('div', 'text-gray-500',
        r.locationSource === 'GPS' ? `GPS fix ${accuracyText(r.accuracyM)}`
        : r.locationSource === 'PIN' ? 'Pinned on the map by the requester'
        : `Approximate — centre of ${r.district}`),
      el('div', 'mt-1 text-gray-700', r.volunteerName
        ? `${label(r.status)} · ${r.volunteerName}`
        : `Waiting for a volunteer · ${when(r.submittedAt)}`),
    );
    const open = el('button', 'mt-2 font-semibold text-blue-800 hover:underline', 'Open request →');
    open.type = 'button';
    open.addEventListener('click', () => this.zone.run(() => this.router.navigate(['/requests', r.id])));
    box.append(open);
    return box;
  }

  private campPopup(c: MapCamp): HTMLElement {
    const pct = c.capacity ? Math.round((c.currentOccupancy / c.capacity) * 100) : 0;
    const box = el('div');
    box.append(
      el('div', 'text-sm font-semibold text-gray-900', c.name),
      el('div', 'text-gray-600', c.address),
      el('div', 'mt-1 text-gray-700', `${c.currentOccupancy} of ${c.capacity} (${pct}% full) · ${label(c.status)}`),
    );
    if (c.contactPhone) box.append(el('div', 'text-gray-600', c.contactPhone));
    return box;
  }

  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.handle?.destroy();
  }
}

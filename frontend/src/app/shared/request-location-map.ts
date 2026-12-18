import {
  Component, ElementRef, NgZone, OnDestroy, afterNextRender, effect, inject, input, signal, viewChild,
} from '@angular/core';
import * as L from 'leaflet';
import { createMap, URGENCY_COLOR, type MapHandle } from './map';

/**
 * One request's position, as a small map.
 *
 * A GPS fix is drawn as a point inside its accuracy circle, so "±40 m" is
 * visible rather than a number to interpret. A district-centre position is
 * drawn as a wide dashed circle and never as a pin: a pin says "the house is
 * here", and for an approximate location that would send someone to the
 * wrong place with confidence.
 */
@Component({
  selector: 'app-request-location-map',
  template: `
    <!-- isolate: Leaflet's panes use z-index 400–1000, which would otherwise
         paint over the sticky header and the dialogs. -->
    <div class="relative isolate z-0 overflow-hidden rounded-lg border border-gray-200">
      <div #host class="h-64 w-full bg-gray-100"></div>
      @if (tilesFailed()) {
        <p class="absolute inset-x-2 bottom-2 z-[1000] rounded bg-white/95 px-2 py-1 text-[11px] text-gray-600 shadow">
          The map background needs an internet connection. The position shown is still correct.
        </p>
      }
    </div>
  `,
})
export class RequestLocationMap implements OnDestroy {
  readonly latitude = input.required<number>();
  readonly longitude = input.required<number>();
  readonly accuracyM = input<number | null>(null);
  readonly approximate = input(false);
  readonly urgency = input('MEDIUM');

  private host = viewChild.required<ElementRef<HTMLElement>>('host');
  private zone = inject(NgZone);
  private handle?: MapHandle;
  private layer?: L.LayerGroup;
  readonly tilesFailed = signal(false);

  constructor() {
    afterNextRender(() => {
      // Outside Angular: Leaflet listens to every mouse move, and none of
      // those should trigger a change-detection pass.
      this.zone.runOutsideAngular(() => {
        this.handle = createMap(this.host().nativeElement, {
          onTilesFailed: () => this.tilesFailed.set(true),
        });
        this.layer = L.layerGroup().addTo(this.handle.map);
        this.draw();
      });
    });
    // Redraw if the request is reloaded with a different position.
    effect(() => {
      this.latitude(); this.longitude(); this.accuracyM(); this.approximate();
      if (this.handle) this.zone.runOutsideAngular(() => this.draw());
    });
  }

  private draw(): void {
    if (!this.handle || !this.layer) return;
    const map = this.handle.map;
    const at: L.LatLngTuple = [this.latitude(), this.longitude()];
    const colour = URGENCY_COLOR[this.urgency()] ?? URGENCY_COLOR['MEDIUM'];
    this.layer.clearLayers();

    if (this.approximate()) {
      // District centre: the request is somewhere in this area, not at its middle.
      const area = L.circle(at, {
        radius: 8000, color: colour, weight: 2, dashArray: '6 6', fillOpacity: 0.08,
      }).addTo(this.layer);
      map.fitBounds(area.getBounds(), { padding: [12, 12] });
      return;
    }

    L.circleMarker(at, {
      radius: 7, color: '#fff', weight: 2, fillColor: colour, fillOpacity: 1,
    }).addTo(this.layer);

    // A pin placed by hand has no uncertainty to draw; a device fix does.
    const acc = this.accuracyM();
    if (acc == null) {
      map.setView(at, 17);
      return;
    }
    const circle = L.circle(at, {
      radius: Math.max(acc, 15), color: colour, weight: 1, fillColor: colour, fillOpacity: 0.12,
    }).addTo(this.layer);
    // Zoom 17 is about a metre a pixel here, so even a ±15 m ring is visible
    // around the dot instead of hidden beneath it.
    map.fitBounds(circle.getBounds(), { padding: [40, 40], maxZoom: 17 });
  }

  ngOnDestroy(): void { this.handle?.destroy(); }
}

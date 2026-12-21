import * as L from 'leaflet';

/**
 * The pieces every map in the application shares.
 *
 * Tiles are OpenStreetMap's, which need no API key and no account. They do
 * need a network connection: without one, the markers are still drawn in the
 * right places over a blank background, and `onTilesFailed` lets the screen
 * say so instead of looking broken.
 */

/** Roughly the middle of Kerala; the initial view before anything is fitted. */
export const KERALA_CENTRE: L.LatLngTuple = [10.35, 76.45];

export const URGENCY_COLOR: Record<string, string> = {
  CRITICAL: '#dc2626',
  HIGH:     '#ea580c',
  MEDIUM:   '#2563eb',
  LOW:      '#16a34a',
};

export interface MapHandle {
  map: L.Map;
  destroy(): void;
}

export function createMap(
  host: HTMLElement,
  opts: {
    scrollWheelZoom?: boolean;
    onTilesFailed?: () => void;
    /**
     * Where to open. Opening in the right place matters: a map created over
     * all of Kerala and then zoomed to a district ANIMATES that zoom, and
     * Leaflet ignores every other move while a zoom animation runs — so a
     * centre that arrives a moment later is silently dropped.
     */
    centre?: L.LatLngTuple;
    zoom?: number;
  } = {},
): MapHandle {
  const map = L.map(host, {
    scrollWheelZoom: opts.scrollWheelZoom ?? false,
    // Replaced below by a control without Leaflet's own prefix link; the
    // OpenStreetMap credit is the one the tile licence requires.
    attributionControl: false,
  }).setView(opts.centre ?? KERALA_CENTRE, opts.zoom ?? 8);

  L.control.attribution({ prefix: false }).addTo(map);

  let failures = 0;
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    // helmet sends Referrer-Policy: no-referrer for the whole page, and the
    // OSM tile servers refuse browser requests that carry no Referer.
    referrerPolicy: 'strict-origin-when-cross-origin',
  })
    .on('tileerror', () => { if (++failures === 3) opts.onTilesFailed?.(); })
    .addTo(map);

  // The container changes size when the sidebar opens or closes; Leaflet only
  // measures on creation, so tell it.
  const resize = new ResizeObserver(() => map.invalidateSize());
  resize.observe(host);

  return {
    map,
    destroy() {
      resize.disconnect();
      // Leaflet 1.9 ends a zoom animation from a 250 ms timer that remove() does
      // not cancel; with this flag cleared that late call returns at once instead
      // of moving a map that no longer exists.
      (map as any)._animatingZoom = false;
      map.remove();
    },
  };
}

/**
 * Build a DOM element with text content.
 *
 * Popups are assembled from nodes rather than HTML strings because what they
 * show — a landmark, a camp name — was typed by a user. `textContent` cannot
 * be made to execute; `innerHTML` can.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, className = '', text = '',
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

/** A Google Maps directions link — what a volunteer on a phone actually opens. */
export const directionsUrl = (lat: number, lng: number) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

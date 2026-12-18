/**
 * District centroids for Kerala.
 *
 * These are the fallback when a device cannot supply a GPS fix — permission
 * refused, indoors, no satellite signal. The victim picks a district and types
 * a landmark, and the district supplies approximate coordinates, so distances
 * can still be computed with no network dependency at all. When a fix IS
 * available the request stores it instead, and records which it was.
 */
export const DISTRICT_COORDS: Record<string, { lat: number; lng: number }> = {
  Thiruvananthapuram: { lat: 8.5241, lng: 76.9366 },
  Kollam:             { lat: 8.8932, lng: 76.6141 },
  Pathanamthitta:     { lat: 9.2648, lng: 76.7870 },
  Alappuzha:          { lat: 9.4981, lng: 76.3388 },
  Kottayam:           { lat: 9.5916, lng: 76.5222 },
  Idukki:             { lat: 9.8497, lng: 76.9800 },
  Ernakulam:          { lat: 10.1081, lng: 76.3517 },
  Thrissur:           { lat: 10.5276, lng: 76.2144 },
  Palakkad:           { lat: 10.7867, lng: 76.6548 },
  Malappuram:         { lat: 11.0510, lng: 76.0711 },
  Kozhikode:          { lat: 11.2588, lng: 75.7804 },
  Wayanad:            { lat: 11.6854, lng: 76.1320 },
  Kannur:             { lat: 11.8745, lng: 75.3704 },
  Kasaragod:          { lat: 12.4996, lng: 74.9869 },
};

export function coordsFor(district: string) {
  return DISTRICT_COORDS[district] ?? DISTRICT_COORDS['Ernakulam'];
}

/**
 * Where to measure a user's distances from when they have not shared a live
 * position: their saved home or base if they set one on the map, otherwise the
 * centre of their district. `kind` says which, so the screen can say so too —
 * "12 km from your base" and "12 km from the centre of Ernakulam" are
 * different claims.
 */
export function originFor(u: { district: string; homeLat?: number | null; homeLng?: number | null }) {
  if (u.homeLat != null && u.homeLng != null) {
    return { lat: u.homeLat, lng: u.homeLng, kind: 'HOME' as const };
  }
  return { ...coordsFor(u.district), kind: 'DISTRICT' as const };
}

/** Great-circle distance in kilometres. Mirrors MySQL's ST_Distance_Sphere. */
export function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLng = ((bLng - aLng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(s)) * 10) / 10;
}

/**
 * How far a GPS fix may be from the nearest district centre and still count as
 * inside the service area. The largest districts are roughly 60 km across, and
 * Kasaragod's northern tip is about 40 km from its centre, so 60 km admits all
 * of Kerala while refusing a fix from Chennai or Bengaluru.
 */
export const SERVICE_AREA_KM = 60;

/** The district whose centre is nearest a point, and whether it is in the service area. */
export function nearestDistrict(lat: number, lng: number) {
  let best = { district: 'Ernakulam', distanceKm: Infinity };
  for (const [district, c] of Object.entries(DISTRICT_COORDS)) {
    const d = haversineKm(lat, lng, c.lat, c.lng);
    if (d < best.distanceKm) best = { district, distanceKm: d };
  }
  return { ...best, inServiceArea: best.distanceKm <= SERVICE_AREA_KM };
}

// Delivery ETA = prep time + travel time, where travel is straight-line distance at 30 km/h.

type Point = { lat: number; lng: number };

// ponytail: addresses resolve to the city centre. Add geocoding if street-level ETA matters.
export const CITIES: Record<string, Point> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};
const CITY_ALIASES: Record<string, string> = { bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', madras: 'Chennai' };

export function normalizeCity(input: unknown): string | null {
  const key = String(input ?? '').trim().toLowerCase();
  return CITY_ALIASES[key] ?? Object.keys(CITIES).find((c) => c.toLowerCase() === key) ?? null;
}

export function distanceKm(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export const travelMinutes = (a: Point, b: Point) => Math.ceil((distanceKm(a, b) / 30) * 60);

export interface Coordinates {
  lat: number;
  lng: number;
}

export const CITY_CENTERS: Record<string, Coordinates & { address: string }> = {
  Bengaluru: {
    lat: 12.9716,
    lng: 77.5946,
    address: 'Indiranagar 100ft Rd, Bengaluru 560038',
  },
  Mumbai: {
    lat: 19.0596,
    lng: 72.8295,
    address: 'Bandra West, Mumbai 400050',
  },
  Delhi: {
    lat: 28.6139,
    lng: 77.209,
    address: 'Connaught Place, New Delhi 110001',
  },
  Hyderabad: {
    lat: 17.385,
    lng: 78.4867,
    address: 'Jubilee Hills, Hyderabad 500033',
  },
  Chennai: {
    lat: 13.0827,
    lng: 80.2707,
    address: 'T. Nagar, Chennai 600017',
  },
  Pune: {
    lat: 18.5204,
    lng: 73.8567,
    address: 'Koregaon Park, Pune 411001',
  },
};

export function normalizeCity(city?: string | null): string {
  if (!city) return 'Bengaluru';
  const trimmed = city.trim().toLowerCase();
  if (trimmed === 'bangalore' || trimmed === 'bengaluru') return 'Bengaluru';
  if (trimmed === 'bombay' || trimmed === 'mumbai') return 'Mumbai';
  if (trimmed === 'new delhi' || trimmed === 'delhi' || trimmed === 'ncr') return 'Delhi';
  if (trimmed === 'hyderabad' || trimmed === 'hyd') return 'Hyderabad';
  if (trimmed === 'chennai' || trimmed === 'madras') return 'Chennai';
  if (trimmed === 'pune') return 'Pune';
  for (const canonical of Object.keys(CITY_CENTERS)) {
    if (canonical.toLowerCase() === trimmed) return canonical;
  }
  return city.trim();
}

export function defaultCoordsForCity(city?: string | null): Coordinates & { address: string } {
  const canonical = normalizeCity(city);
  return CITY_CENTERS[canonical] ?? CITY_CENTERS.Bengaluru;
}

/**
 * Haversine great-circle distance in kilometers.
 */
export function haversineKm(a: Coordinates, b: Coordinates): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Estimate travel time in minutes given restaurant distance in km.
 * Assumes ~22 km/h urban traffic average + 3 min pickup/handoff buffer, clamped reasonably.
 */
export function estimateTravelMinutes(distanceKm: number): number {
  const driving = Math.ceil((Math.min(distanceKm, 25) / 22) * 60);
  return Math.max(5, Math.min(45, driving + 3));
}

export function calculateEtaMinutes(prepMinutes: number, userCoords: Coordinates, restCoords: Coordinates): {
  distance_km: number;
  travel_minutes: number;
  eta_minutes: number;
} {
  const distanceKm = Number(haversineKm(userCoords, restCoords).toFixed(2));
  const travelMinutes = estimateTravelMinutes(distanceKm);
  return {
    distance_km: distanceKm,
    travel_minutes: travelMinutes,
    eta_minutes: prepMinutes + travelMinutes,
  };
}

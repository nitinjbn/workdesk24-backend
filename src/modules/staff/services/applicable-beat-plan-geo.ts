import type { GeoJSONPolygon, Position } from '../../../shared/types/geojson.types';

export interface ValidPoint {
  latitude: number;
  longitude: number;
}

export function pointInPolygon(latitude: number, longitude: number, polygon: GeoJSONPolygon): boolean {
  if (polygon.type !== 'Polygon' || !Array.isArray(polygon.coordinates) || polygon.coordinates.length === 0) return false;

  const exterior = polygon.coordinates[0];
  if (!Array.isArray(exterior) || exterior.length < 4) return false;

  if (!pointInBoundingBox(latitude, longitude, exterior)) return false;
  let inside = false;
  for (let index = 0, previous = exterior.length - 1; index < exterior.length; previous = index++) {
    const current = exterior[index];
    const before = exterior[previous];
    if (!validPosition(current) || !validPosition(before)) return false;
    const crosses = (current[1] > latitude) !== (before[1] > latitude);
    const longitudeAtCrossing = (before[0] - current[0]) * (latitude - current[1]) /
      (before[1] - current[1]) + current[0];
    if (crosses && longitude < longitudeAtCrossing) inside = !inside;
  }

  if (!inside) return false;
  for (let ringIndex = 1; ringIndex < polygon.coordinates.length; ringIndex += 1) {
    if (pointInRing(latitude, longitude, polygon.coordinates[ringIndex])) return false;
  }
  return true;
}

export function haversineDistance(first: ValidPoint, second: ValidPoint): number {
  const earthRadiusKm = 6371;
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDelta = toRadians(second.latitude - first.latitude);
  const longitudeDelta = toRadians(second.longitude - first.longitude);
  const firstLatitude = toRadians(first.latitude);
  const secondLatitude = toRadians(second.latitude);
  const haversine = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(firstLatitude) * Math.cos(secondLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  const clamped = Math.max(0, Math.min(1, haversine));
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(clamped), Math.sqrt(1 - clamped));
}

export function distanceToPolygonKm(latitude: number, longitude: number, polygon: GeoJSONPolygon): number {
  if (polygon.type !== 'Polygon' || !Array.isArray(polygon.coordinates) || polygon.coordinates.length === 0) {
    return Number.POSITIVE_INFINITY;
  }
  if (pointInPolygon(latitude, longitude, polygon)) return 0;

  let minimumDistance = Number.POSITIVE_INFINITY;
  const longitudeScale = Math.max(Math.abs(Math.cos(latitude * Math.PI / 180)), 1e-12);
  const pointX = longitude * Math.PI / 180 * longitudeScale;
  const pointY = latitude * Math.PI / 180;
  for (const ring of polygon.coordinates) {
    if (!Array.isArray(ring) || ring.length < 2 || !ring.every(validPosition)) continue;
    for (let index = 0; index < ring.length - 1; index += 1) {
      const start = ring[index];
      const end = ring[index + 1];
      const startX = start[0] * Math.PI / 180 * longitudeScale;
      const startY = start[1] * Math.PI / 180;
      const endX = end[0] * Math.PI / 180 * longitudeScale;
      const endY = end[1] * Math.PI / 180;
      const segmentX = endX - startX;
      const segmentY = endY - startY;
      const segmentLengthSquared = segmentX * segmentX + segmentY * segmentY;
      const projection = segmentLengthSquared === 0
        ? 0
        : Math.max(0, Math.min(1,
          ((pointX - startX) * segmentX + (pointY - startY) * segmentY) / segmentLengthSquared));
      const closestLongitude = (startX + projection * segmentX) / longitudeScale * 180 / Math.PI;
      const closestLatitude = (startY + projection * segmentY) * 180 / Math.PI;
      minimumDistance = Math.min(minimumDistance, haversineDistance(
        { latitude, longitude },
        { latitude: closestLatitude, longitude: closestLongitude },
      ));
    }
  }
  return minimumDistance;
}

export function validCoordinate(latitude: unknown, longitude: unknown): latitude is number {
  return typeof latitude === 'number' && typeof longitude === 'number' &&
    Number.isFinite(latitude) && Number.isFinite(longitude) &&
    latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180;
}

function validPosition(position: Position): boolean {
  return Array.isArray(position) && position.length === 2 &&
    Number.isFinite(position[0]) && Number.isFinite(position[1]) &&
    position[0] >= -180 && position[0] <= 180 && position[1] >= -90 && position[1] <= 90;
}

function pointInRing(latitude: number, longitude: number, ring: Position[]): boolean {
  if (!Array.isArray(ring) || ring.length < 4) return false;
  if (!pointInBoundingBox(latitude, longitude, ring)) return false;
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const current = ring[index];
    const before = ring[previous];
    if (!validPosition(current) || !validPosition(before)) return false;
    const crosses = (current[1] > latitude) !== (before[1] > latitude);
    const longitudeAtCrossing = (before[0] - current[0]) * (latitude - current[1]) /
      (before[1] - current[1]) + current[0];
    if (crosses && longitude < longitudeAtCrossing) inside = !inside;
  }
  return inside;
}

function pointInBoundingBox(latitude: number, longitude: number, ring: Position[]): boolean {
  const validPositions = ring.filter(validPosition);
  if (validPositions.length === 0) return false;
  const longitudes = validPositions.map((position) => position[0]);
  const latitudes = validPositions.map((position) => position[1]);
  return longitude >= Math.min(...longitudes) && longitude <= Math.max(...longitudes) &&
    latitude >= Math.min(...latitudes) && latitude <= Math.max(...latitudes);
}

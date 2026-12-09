import { createConfiguredError } from '../../../shared/utils/error.util';
import type { GeoJSONPolygon, Position } from '../../../shared/types/geojson.types';
import type { ValidatedAreaPolygonInput } from '../types/area.types';

const EPSILON = 1e-10;

function invalid(message: string): never {
  throw createConfiguredError('AREA_ERROR', message, 400, 'VALIDATION_ERROR');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function samePosition(left: Position, right: Position): boolean {
  return left[0] === right[0] && left[1] === right[1];
}

function cross(a: Position, b: Position, c: Position): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function pointOnSegment(point: Position, start: Position, end: Position): boolean {
  return (
    Math.abs(cross(start, end, point)) <= EPSILON &&
    point[0] >= Math.min(start[0], end[0]) - EPSILON &&
    point[0] <= Math.max(start[0], end[0]) + EPSILON &&
    point[1] >= Math.min(start[1], end[1]) - EPSILON &&
    point[1] <= Math.max(start[1], end[1]) + EPSILON
  );
}

function segmentsIntersect(a: Position, b: Position, c: Position, d: Position): boolean {
  const abC = cross(a, b, c);
  const abD = cross(a, b, d);
  const cdA = cross(c, d, a);
  const cdB = cross(c, d, b);

  if (
    ((abC > EPSILON && abD < -EPSILON) || (abC < -EPSILON && abD > EPSILON)) &&
    ((cdA > EPSILON && cdB < -EPSILON) || (cdA < -EPSILON && cdB > EPSILON))
  ) {
    return true;
  }
  return (
    pointOnSegment(c, a, b) ||
    pointOnSegment(d, a, b) ||
    pointOnSegment(a, c, d) ||
    pointOnSegment(b, c, d)
  );
}

function ringsIntersect(left: Position[], right: Position[]): boolean {
  for (let leftIndex = 0; leftIndex < left.length - 1; leftIndex += 1) {
    for (let rightIndex = 0; rightIndex < right.length - 1; rightIndex += 1) {
      if (
        segmentsIntersect(
          left[leftIndex],
          left[leftIndex + 1],
          right[rightIndex],
          right[rightIndex + 1]
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

function pointLocation(point: Position, ring: Position[]): 'inside' | 'outside' | 'boundary' {
  let inside = false;
  for (let index = 0, previous = ring.length - 2; index < ring.length - 1; previous = index, index += 1) {
    const currentPoint = ring[index];
    const previousPoint = ring[previous];
    if (pointOnSegment(point, previousPoint, currentPoint)) return 'boundary';

    const crossesRay =
      currentPoint[1] > point[1] !== previousPoint[1] > point[1] &&
      point[0] <
        ((previousPoint[0] - currentPoint[0]) * (point[1] - currentPoint[1])) /
          (previousPoint[1] - currentPoint[1]) +
          currentPoint[0];
    if (crossesRay) inside = !inside;
  }
  return inside ? 'inside' : 'outside';
}

function validateRing(value: unknown, ringName: string): Position[] {
  if (!Array.isArray(value) || value.length < 4) {
    invalid(`${ringName} must contain at least four positions including the closing position`);
  }

  const ring = value.map((position, index): Position => {
    if (
      !Array.isArray(position) ||
      position.length !== 2 ||
      typeof position[0] !== 'number' ||
      typeof position[1] !== 'number' ||
      !Number.isFinite(position[0]) ||
      !Number.isFinite(position[1])
    ) {
      invalid(`${ringName}[${index}] must be a [longitude, latitude] numeric position`);
    }
    const [longitude, latitude] = position;
    if (longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) {
      invalid(`${ringName}[${index}] is outside the valid longitude/latitude range`);
    }
    return [longitude, latitude];
  });

  if (!samePosition(ring[0], ring[ring.length - 1])) {
    invalid(`${ringName} must be closed`);
  }

  const uniqueVertices = new Set(ring.slice(0, -1).map(([longitude, latitude]) => `${longitude},${latitude}`));
  if (uniqueVertices.size < 3) invalid(`${ringName} must contain at least three distinct vertices`);

  for (let index = 0; index < ring.length - 1; index += 1) {
    if (samePosition(ring[index], ring[index + 1])) {
      invalid(`${ringName} must not contain duplicate adjacent positions`);
    }
  }

  let twiceArea = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    twiceArea +=
      ring[index][0] * ring[index + 1][1] - ring[index + 1][0] * ring[index][1];
  }
  if (Math.abs(twiceArea) <= EPSILON) invalid(`${ringName} must enclose a non-zero area`);

  const edgeCount = ring.length - 1;
  for (let left = 0; left < edgeCount; left += 1) {
    for (let right = left + 1; right < edgeCount; right += 1) {
      if (right === left + 1 || (left === 0 && right === edgeCount - 1)) continue;
      if (segmentsIntersect(ring[left], ring[left + 1], ring[right], ring[right + 1])) {
        invalid(`${ringName} must not self-intersect`);
      }
    }
  }
  return ring;
}

export function validateGeoJSONPolygon(value: unknown): GeoJSONPolygon {
  if (!isRecord(value) || value.type !== 'Polygon' || !Array.isArray(value.coordinates)) {
    invalid('boundary must be a GeoJSON Polygon');
  }
  if (value.coordinates.length === 0) invalid('Polygon must contain an exterior ring');

  const rings = value.coordinates.map((ring, index) =>
    validateRing(ring, `coordinates[${index}]`)
  );
  const exterior = rings[0];

  for (let index = 1; index < rings.length; index += 1) {
    const hole = rings[index];
    if (ringsIntersect(exterior, hole)) {
      invalid(`Interior ring ${index} must not intersect the exterior ring`);
    }
    for (const point of hole.slice(0, -1)) {
      if (pointLocation(point, exterior) !== 'inside') {
        invalid(`Interior ring ${index} must be strictly inside the exterior ring`);
      }
    }
    for (let otherIndex = 1; otherIndex < index; otherIndex += 1) {
      const otherHole = rings[otherIndex];
      if (
        ringsIntersect(otherHole, hole) ||
        pointLocation(hole[0], otherHole) !== 'outside' ||
        pointLocation(otherHole[0], hole) !== 'outside'
      ) {
        invalid('Interior rings must not overlap or contain one another');
      }
    }
  }

  return { type: 'Polygon', coordinates: rings };
}

function positiveInteger(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    invalid(`${fieldName} must be a positive integer`);
  }
  if (fieldName.endsWith('.sequence') && value > 2147483647) {
    invalid(`${fieldName} exceeds the supported integer range`);
  }
  return value;
}

export function validatePolygonCollection(value: unknown): ValidatedAreaPolygonInput[] {
  if (!Array.isArray(value) || value.length === 0) {
    invalid('polygons must contain at least one valid Polygon');
  }

  const ids = new Set<number>();
  const sequences = new Set<number>();
  return value.map((item, index): ValidatedAreaPolygonInput => {
    if (!isRecord(item)) invalid(`polygons[${index}] must be an object`);
    if (Object.prototype.hasOwnProperty.call(item, 'coordinates')) {
      invalid(`polygons[${index}].coordinates is not supported; use boundary`);
    }

    let polygonId: number | undefined;
    if (item.id !== undefined) {
      polygonId = positiveInteger(item.id, `polygons[${index}].id`);
      if (ids.has(polygonId)) invalid('Polygon IDs must be unique');
      ids.add(polygonId);
    }

    const sequence =
      item.sequence === undefined
        ? index + 1
        : positiveInteger(item.sequence, `polygons[${index}].sequence`);
    if (sequences.has(sequence)) invalid('Polygon sequences must be unique');
    sequences.add(sequence);

    return {
      ...(polygonId === undefined ? {} : { id: polygonId }),
      sequence,
      boundary: validateGeoJSONPolygon(item.boundary),
    };
  });
}

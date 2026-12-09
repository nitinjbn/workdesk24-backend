export type Position = [number, number];

export interface GeoJSONPolygon {
  type: 'Polygon';
  coordinates: Position[][];
}

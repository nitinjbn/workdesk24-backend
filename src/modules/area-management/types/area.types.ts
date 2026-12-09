import type { GeoJSONPolygon } from '../../../shared/types/geojson.types';

export type { GeoJSONPolygon };

export interface AreaPolygonInput {
  id?: number;
  sequence?: number;
  coordinates: GeoJSONPolygon;
}

export interface ValidatedAreaPolygonInput extends AreaPolygonInput {
  sequence: number;
}

export interface AreaActor {
  id: number;
  hostId: number;
  isAdmin: boolean;
}

export interface AreaListQuery {
  page: number;
  limit: number;
  search: string;
  isEnabled?: number;
}

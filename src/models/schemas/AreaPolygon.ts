import { DataTypes, Model, ModelStatic, Optional, Sequelize } from 'sequelize';
import type { GeoJSONPolygon } from '../../shared/types/geojson.types';

export interface AreaPolygonAttributes {
  id: number;
  hostId: number;
  areaId: number;
  coordinates: GeoJSONPolygon;
  sequence: number;
  isDeleted: number;
  createdAt: number;
  updatedAt: number | null;
  deletedAt: number | null;
}

type AreaPolygonCreationAttributes = Optional<
  AreaPolygonAttributes,
  'id' | 'isDeleted' | 'deletedAt'
>;

class AreaPolygon
  extends Model<AreaPolygonAttributes, AreaPolygonCreationAttributes>
  implements AreaPolygonAttributes
{
  public id!: number;
  public hostId!: number;
  public areaId!: number;
  public coordinates!: GeoJSONPolygon;
  public sequence!: number;
  public isDeleted!: number;
  public createdAt!: number;
  public updatedAt!: number | null;
  public deletedAt!: number | null;

  public static associate(models: Record<string, ModelStatic<Model>>): void {
    AreaPolygon.belongsTo(models.Host, { foreignKey: 'hostId', as: 'host' });
    AreaPolygon.belongsTo(models.Area, {
      foreignKey: 'areaId',
      as: 'area',
      constraints: false,
    });
  }
}

export function initAreaPolygon(sequelize: Sequelize): typeof AreaPolygon {
  AreaPolygon.init(
    {
      id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
      hostId: { type: DataTypes.BIGINT, allowNull: false },
      areaId: { type: DataTypes.BIGINT, allowNull: false },
      coordinates: { type: DataTypes.JSON, allowNull: false },
      sequence: { type: DataTypes.INTEGER, allowNull: false },
      isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
      createdAt: { type: DataTypes.BIGINT, allowNull: false },
      updatedAt: { type: DataTypes.BIGINT, allowNull: true },
      deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
    },
    {
      sequelize,
      tableName: 'wd_area_polygons',
      timestamps: false,
      indexes: [
        { name: 'idx_area_polygons_host', fields: ['hostId'] },
        { name: 'idx_area_polygons_area', fields: ['areaId'] },
        { name: 'idx_area_polygons_deleted', fields: ['isDeleted'] },
        { name: 'idx_area_polygons_host_area_active', fields: ['hostId', 'areaId', 'isDeleted', 'sequence'] },
      ],
    }
  );
  return AreaPolygon;
}

export default AreaPolygon;

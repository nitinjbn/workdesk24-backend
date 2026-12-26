import { DataTypes, Model, ModelStatic, Optional, Sequelize } from 'sequelize';

export type AreaBoundaryType = 'RADIUS' | 'POLYGON';

export interface AreaAttributes {
  id: number;
  hostId: number;
  name: string;
  description: string | null;
  boundaryType: AreaBoundaryType;
  latitude: number | null;
  longitude: number | null;
  radiusMeters: number | null;
  isEnabled: number;
  isDeleted: number;
  createdAt: number;
  createdByUserId: number;
  updatedAt: number | null;
  deletedAt: number | null;
}

type AreaCreationAttributes = Optional<
  AreaAttributes,
  'id' | 'description' | 'boundaryType' | 'latitude' | 'longitude' | 'radiusMeters' | 'isEnabled' | 'isDeleted' | 'updatedAt' | 'deletedAt'
>;

class Area extends Model<AreaAttributes, AreaCreationAttributes> implements AreaAttributes {
  public id!: number;
  public hostId!: number;
  public name!: string;
  public description!: string | null;
  public boundaryType!: AreaBoundaryType;
  public latitude!: number | null;
  public longitude!: number | null;
  public radiusMeters!: number | null;
  public isEnabled!: number;
  public isDeleted!: number;
  public createdAt!: number;
  public createdByUserId!: number;
  public updatedAt!: number | null;
  public deletedAt!: number | null;

  public toJSON<T extends AreaAttributes>(): T {
    const result = super.toJSON<T>();
    if (Object.prototype.hasOwnProperty.call(result, 'createdByUserId')) {
      Object.assign(result, { createdBy: result.createdByUserId });
    }
    return result;
  }

  public static associate(models: Record<string, ModelStatic<Model>>): void {
    Area.belongsTo(models.Host, { foreignKey: 'hostId', as: 'host' });
    Area.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'creator' });
    Area.hasMany(models.AreaPolygon, {
      foreignKey: 'areaId',
      as: 'polygons',
      constraints: false,
    });
    Area.hasMany(models.BeatPlanArea, { foreignKey: 'areaId', as: 'beatPlans', constraints: false });
  }
}

export function initArea(sequelize: Sequelize): typeof Area {
  Area.init(
    {
      id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
      hostId: { type: DataTypes.BIGINT, allowNull: false },
      name: { type: DataTypes.STRING(150), allowNull: false },
      description: { type: DataTypes.STRING(500), allowNull: true },
      boundaryType: { type: DataTypes.ENUM('RADIUS', 'POLYGON'), allowNull: false, defaultValue: 'POLYGON' },
      latitude: { type: DataTypes.DOUBLE, allowNull: true, defaultValue: null },
      longitude: { type: DataTypes.DOUBLE, allowNull: true, defaultValue: null },
      radiusMeters: { type: DataTypes.DOUBLE, allowNull: true, defaultValue: null },
      isEnabled: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
      isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
      createdAt: { type: DataTypes.BIGINT, allowNull: false },
      createdByUserId: { type: DataTypes.BIGINT, allowNull: false },
      updatedAt: { type: DataTypes.BIGINT, allowNull: true },
      deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
    },
    {
      sequelize,
      tableName: 'wd_areas',
      timestamps: false,
      indexes: [
        { name: 'uq_areas_host_id', unique: true, fields: ['hostId', 'id'] },
        { name: 'idx_areas_host', fields: ['hostId'] },
        { name: 'idx_areas_enabled', fields: ['isEnabled'] },
        { name: 'idx_areas_deleted', fields: ['isDeleted'] },
        { name: 'idx_areas_host_status', fields: ['hostId', 'isEnabled', 'isDeleted'] },
        { name: 'idx_areas_host_name', fields: ['hostId', 'name'] },
      ],
    }
  );
  return Area;
}

export default Area;

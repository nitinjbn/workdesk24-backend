import { DataTypes, Model, ModelStatic, Optional, Sequelize } from 'sequelize';

export interface BeatPlanAreaAttributes {
  id: number;
  hostId: number;
  beatPlanId: number;
  scheduleId: number;
  areaId: number;
  isDeleted: number;
  createdAt: number;
  updatedAt?: number | null;
  deletedAt?: number | null;
}

type BeatPlanAreaCreationAttributes = Optional<BeatPlanAreaAttributes,
  'id' | 'isDeleted' | 'updatedAt' | 'deletedAt'>;

class BeatPlanArea extends Model<BeatPlanAreaAttributes, BeatPlanAreaCreationAttributes>
  implements BeatPlanAreaAttributes {
  public id!: number;
  public hostId!: number;
  public beatPlanId!: number;
  public scheduleId!: number;
  public areaId!: number;
  public isDeleted!: number;
  public createdAt!: number;
  public updatedAt?: number | null;
  public deletedAt?: number | null;

  public static associate(models: Record<string, ModelStatic<Model>>): void {
    BeatPlanArea.belongsTo(models.BeatPlan, { foreignKey: 'beatPlanId', as: 'beatPlan', constraints: false });
    BeatPlanArea.belongsTo(models.BeatPlanSchedule, { foreignKey: 'scheduleId', as: 'schedule', constraints: false });
    BeatPlanArea.belongsTo(models.Area, { foreignKey: 'areaId', as: 'area', constraints: false });
    BeatPlanArea.belongsTo(models.Host, { foreignKey: 'hostId', as: 'host', constraints: false });
  }
}

export function initBeatPlanArea(sequelize: Sequelize): typeof BeatPlanArea {
  BeatPlanArea.init({
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    hostId: { type: DataTypes.BIGINT, allowNull: false },
    beatPlanId: { type: DataTypes.BIGINT, allowNull: false },
    scheduleId: { type: DataTypes.BIGINT, allowNull: false },
    areaId: { type: DataTypes.BIGINT, allowNull: false },
    isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
    createdAt: { type: DataTypes.BIGINT, allowNull: false },
    updatedAt: { type: DataTypes.BIGINT, allowNull: true },
    deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
  }, {
    sequelize, tableName: 'wd_beat_plan_areas', timestamps: false,
    indexes: [
      { name: 'uq_beat_schedule_area', unique: true, fields: ['hostId', 'beatPlanId', 'scheduleId', 'areaId'] },
      { name: 'idx_beat_area_host_area', fields: ['hostId', 'areaId'] },
    ],
  });
  return BeatPlanArea;
}

export default BeatPlanArea;

import { DataTypes, Model, ModelStatic, Optional, Sequelize } from 'sequelize';

export type BeatPlanStatus = 'ACTIVE' | 'PAUSED' | 'CANCELLED';
export type BeatPlanSelectionType = 'CUSTOMER' | 'AREA';

export interface BeatPlanAttributes {
  id: number;
  hostId: number;
  name: string;
  selectionType: BeatPlanSelectionType;
  assignedUserId: number;
  createdBy: number;
  timeZone: string;
  generationNotBefore?: number | null;
  status: BeatPlanStatus;
  isEnabled: number;
  isDeleted: number;
  createdAt: number;
  updatedAt?: number | null;
  deletedAt?: number | null;
}

type BeatPlanCreationAttributes = Optional<BeatPlanAttributes,
  'id' | 'selectionType' | 'generationNotBefore' | 'status' | 'isEnabled' | 'isDeleted' | 'updatedAt' | 'deletedAt'>;

class BeatPlan extends Model<BeatPlanAttributes, BeatPlanCreationAttributes> implements BeatPlanAttributes {
  public id!: number;
  public hostId!: number;
  public name!: string;
  public selectionType!: BeatPlanSelectionType;
  public assignedUserId!: number;
  public createdBy!: number;
  public timeZone!: string;
  public generationNotBefore?: number | null;
  public status!: BeatPlanStatus;
  public isEnabled!: number;
  public isDeleted!: number;
  public createdAt!: number;
  public updatedAt?: number | null;
  public deletedAt?: number | null;

  public static associate(models: Record<string, ModelStatic<Model>>): void {
    BeatPlan.belongsTo(models.Host, { foreignKey: 'hostId', as: 'host', onUpdate: 'CASCADE', onDelete: 'RESTRICT' });
    BeatPlan.belongsTo(models.User, { foreignKey: 'assignedUserId', as: 'assignedUser', onUpdate: 'CASCADE', onDelete: 'RESTRICT' });
    BeatPlan.belongsTo(models.User, { foreignKey: 'createdBy', as: 'creator', onUpdate: 'CASCADE', onDelete: 'RESTRICT' });
    BeatPlan.hasMany(models.BeatPlanSchedule, { foreignKey: 'beatPlanId', as: 'schedules', constraints: false });
    BeatPlan.hasMany(models.BeatPlanCustomer, { foreignKey: 'beatPlanId', as: 'customers', constraints: false });
    BeatPlan.hasMany(models.BeatPlanArea, { foreignKey: 'beatPlanId', as: 'areas', constraints: false });
    BeatPlan.hasMany(models.BeatPlanOccurrence, { foreignKey: 'beatPlanId', as: 'occurrences', constraints: false });
    BeatPlan.hasMany(models.VisitPlan, { foreignKey: 'beatPlanId', as: 'visits', constraints: false });
  }
}

export function initBeatPlan(sequelize: Sequelize): typeof BeatPlan {
  BeatPlan.init({
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    hostId: { type: DataTypes.BIGINT, allowNull: false },
    name: { type: DataTypes.STRING(100), allowNull: false },
    selectionType: { type: DataTypes.ENUM('CUSTOMER', 'AREA'), allowNull: false, defaultValue: 'CUSTOMER' },
    assignedUserId: { type: DataTypes.BIGINT, allowNull: false },
    createdBy: { type: DataTypes.BIGINT, allowNull: false },
    timeZone: { type: DataTypes.STRING(100), allowNull: false },
    generationNotBefore: { type: DataTypes.BIGINT, allowNull: true },
    status: { type: DataTypes.ENUM('ACTIVE', 'PAUSED', 'CANCELLED'), allowNull: false, defaultValue: 'ACTIVE' },
    isEnabled: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
    isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
    createdAt: { type: DataTypes.BIGINT, allowNull: false },
    updatedAt: { type: DataTypes.BIGINT, allowNull: true },
    deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
  }, {
    sequelize, tableName: 'wd_beat_plans', timestamps: false,
    indexes: [
      { name: 'uq_beat_plans_host_id', unique: true, fields: ['hostId', 'id'] },
      { name: 'idx_beat_plans_host_status', fields: ['hostId', 'status', 'isEnabled', 'isDeleted'] },
      { name: 'idx_beat_plans_host_assignee', fields: ['hostId', 'assignedUserId'] },
    ],
  });
  return BeatPlan;
}

export default BeatPlan;

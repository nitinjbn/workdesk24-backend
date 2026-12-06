import { DataTypes, Model, ModelStatic, Optional, Sequelize } from 'sequelize';

export interface BeatPlanCustomerAttributes {
  id: number;
  hostId: number;
  beatPlanId: number;
  scheduleId: number;
  customerId: number;
  isEnabled: number;
  isDeleted: number;
  createdAt: number;
  updatedAt?: number | null;
  deletedAt?: number | null;
}

type BeatPlanCustomerCreationAttributes = Optional<BeatPlanCustomerAttributes,
  'id' | 'isEnabled' | 'isDeleted' | 'updatedAt' | 'deletedAt'>;

class BeatPlanCustomer extends Model<BeatPlanCustomerAttributes, BeatPlanCustomerCreationAttributes>
  implements BeatPlanCustomerAttributes {
  public id!: number;
  public hostId!: number;
  public beatPlanId!: number;
  public scheduleId!: number;
  public customerId!: number;
  public isEnabled!: number;
  public isDeleted!: number;
  public createdAt!: number;
  public updatedAt?: number | null;
  public deletedAt?: number | null;

  public static associate(models: Record<string, ModelStatic<Model>>): void {
    BeatPlanCustomer.belongsTo(models.Host, { foreignKey: 'hostId', as: 'host', onUpdate: 'CASCADE', onDelete: 'RESTRICT' });
    BeatPlanCustomer.belongsTo(models.BeatPlan, { foreignKey: 'beatPlanId', as: 'beatPlan', constraints: false });
    BeatPlanCustomer.belongsTo(models.BeatPlanSchedule, { foreignKey: 'scheduleId', as: 'schedule', constraints: false });
    BeatPlanCustomer.belongsTo(models.Customer, { foreignKey: 'customerId', as: 'customer', onUpdate: 'CASCADE', onDelete: 'RESTRICT' });
  }
}

export function initBeatPlanCustomer(sequelize: Sequelize): typeof BeatPlanCustomer {
  BeatPlanCustomer.init({
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    hostId: { type: DataTypes.BIGINT, allowNull: false },
    beatPlanId: { type: DataTypes.BIGINT, allowNull: false },
    scheduleId: { type: DataTypes.BIGINT, allowNull: false },
    customerId: { type: DataTypes.BIGINT, allowNull: false },
    isEnabled: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
    isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
    createdAt: { type: DataTypes.BIGINT, allowNull: false },
    updatedAt: { type: DataTypes.BIGINT, allowNull: true },
    deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
  }, {
    sequelize, tableName: 'wd_beat_plan_customers', timestamps: false,
    indexes: [
      { name: 'idx_beat_customers_plan_customer', fields: ['hostId', 'beatPlanId', 'customerId', 'isEnabled', 'isDeleted'] },
      { name: 'idx_beat_customers_schedule', fields: ['hostId', 'beatPlanId', 'scheduleId', 'isEnabled', 'isDeleted'] },
    ],
  });
  return BeatPlanCustomer;
}

export default BeatPlanCustomer;

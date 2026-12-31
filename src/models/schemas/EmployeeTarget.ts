import { DataTypes, Model, ModelStatic, Optional, Sequelize } from 'sequelize';

export interface EmployeeTargetAttributes {
  id: number;
  hostId: number;
  name: string;
  targetPeriod: 'DAILY' | 'MONTHLY';
  applicableToAllUsers: boolean;
  startDate: number | null;
  endDate: number | null;
  startMonth: number | null;
  endMonth: number | null;
  timeZone: string;
  totalOrders: number;
  totalOrderAmount: number;
  totalVisits: number;
  totalNewCustomers: number;
  createdByUserId: number;
  createdAt: number;
  updatedAt?: number | null;
  isDeleted: number;
  deletedAt?: number | null;
}

type CreationAttributes = Optional<EmployeeTargetAttributes, 'id' | 'updatedAt' | 'isDeleted' | 'deletedAt'>;

class EmployeeTarget extends Model<EmployeeTargetAttributes, CreationAttributes> implements EmployeeTargetAttributes {
  public id!: number;
  public hostId!: number;
  public name!: string;
  public targetPeriod!: 'DAILY' | 'MONTHLY';
  public applicableToAllUsers!: boolean;
  public startDate!: number | null;
  public endDate!: number | null;
  public startMonth!: number | null;
  public endMonth!: number | null;
  public timeZone!: string;
  public totalOrders!: number;
  public totalOrderAmount!: number;
  public totalVisits!: number;
  public totalNewCustomers!: number;
  public createdByUserId!: number;
  public createdAt!: number;
  public updatedAt?: number | null;
  public isDeleted!: number;
  public deletedAt?: number | null;

  public static associate(models: Record<string, ModelStatic<Model>>): void {
    EmployeeTarget.belongsTo(models.Host, { foreignKey: 'hostId', as: 'host' });
    EmployeeTarget.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'creator' });
    EmployeeTarget.hasMany(models.EmployeeTargetAssignment, { foreignKey: 'targetId', as: 'assignments' });
    EmployeeTarget.hasMany(models.EmployeeTargetRevision, { foreignKey: 'targetId', as: 'revisions', constraints: false });
  }
}

export function initEmployeeTarget(sequelize: Sequelize): typeof EmployeeTarget {
  EmployeeTarget.init({
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    hostId: { type: DataTypes.BIGINT, allowNull: false },
    name: { type: DataTypes.STRING(150), allowNull: false },
    targetPeriod: { type: DataTypes.ENUM('DAILY', 'MONTHLY'), allowNull: false },
    applicableToAllUsers: { type: DataTypes.BOOLEAN, allowNull: false },
    startDate: { type: DataTypes.BIGINT, allowNull: true },
    endDate: { type: DataTypes.BIGINT, allowNull: true },
    startMonth: { type: DataTypes.BIGINT, allowNull: true },
    endMonth: { type: DataTypes.BIGINT, allowNull: true },
    timeZone: { type: DataTypes.STRING(64), allowNull: false },
    totalOrders: { type: DataTypes.DOUBLE, allowNull: false },
    totalOrderAmount: { type: DataTypes.DOUBLE, allowNull: false },
    totalVisits: { type: DataTypes.DOUBLE, allowNull: false },
    totalNewCustomers: { type: DataTypes.DOUBLE, allowNull: false },
    createdByUserId: { type: DataTypes.BIGINT, allowNull: false },
    createdAt: { type: DataTypes.BIGINT, allowNull: false },
    updatedAt: { type: DataTypes.BIGINT, allowNull: true },
    isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
    deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
  }, {
    sequelize, tableName: 'wd_employee_targets', timestamps: false,
    indexes: [
      { name: 'uq_employee_targets_host_id', unique: true, fields: ['hostId', 'id'] },
      { name: 'idx_employee_targets_host_period', fields: ['hostId', 'isDeleted', 'targetPeriod'] },
      { name: 'idx_employee_targets_host_creator', fields: ['hostId', 'createdByUserId', 'isDeleted'] },
    ],
  });
  return EmployeeTarget;
}

export default EmployeeTarget;

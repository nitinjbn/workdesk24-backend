import { DataTypes, Model, ModelStatic, Optional, Sequelize } from 'sequelize';

export interface EmployeeTargetRevisionAttributes {
  id: number;
  hostId: number;
  targetId: number;
  effectiveFrom: number;
  effectiveTo: number | null;
  applicableToAllUsers: boolean;
  totalOrders: number;
  totalOrderAmount: number;
  totalVisits: number;
  totalNewCustomers: number;
  createdBy: number;
  createdAt: number;
  updatedAt?: number | null;
  isDeleted: number;
  deletedAt?: number | null;
}

type CreationAttributes = Optional<EmployeeTargetRevisionAttributes,
  'id' | 'effectiveTo' | 'updatedAt' | 'isDeleted' | 'deletedAt'>;

class EmployeeTargetRevision extends Model<EmployeeTargetRevisionAttributes, CreationAttributes>
  implements EmployeeTargetRevisionAttributes {
  public id!: number;
  public hostId!: number;
  public targetId!: number;
  public effectiveFrom!: number;
  public effectiveTo!: number | null;
  public applicableToAllUsers!: boolean;
  public totalOrders!: number;
  public totalOrderAmount!: number;
  public totalVisits!: number;
  public totalNewCustomers!: number;
  public createdBy!: number;
  public createdAt!: number;
  public updatedAt?: number | null;
  public isDeleted!: number;
  public deletedAt?: number | null;

  public static associate(models: Record<string, ModelStatic<Model>>): void {
    EmployeeTargetRevision.belongsTo(models.Host, { foreignKey: 'hostId', as: 'host' });
    EmployeeTargetRevision.belongsTo(models.EmployeeTarget, { foreignKey: 'targetId', as: 'target', constraints: false });
    EmployeeTargetRevision.belongsTo(models.User, { foreignKey: 'createdBy', as: 'creator' });
  }
}

export function initEmployeeTargetRevision(sequelize: Sequelize): typeof EmployeeTargetRevision {
  EmployeeTargetRevision.init({
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    hostId: { type: DataTypes.BIGINT, allowNull: false },
    targetId: { type: DataTypes.BIGINT, allowNull: false },
    effectiveFrom: { type: DataTypes.BIGINT, allowNull: false },
    effectiveTo: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
    applicableToAllUsers: { type: DataTypes.BOOLEAN, allowNull: false },
    totalOrders: { type: DataTypes.DOUBLE, allowNull: false },
    totalOrderAmount: { type: DataTypes.DOUBLE, allowNull: false },
    totalVisits: { type: DataTypes.DOUBLE, allowNull: false },
    totalNewCustomers: { type: DataTypes.DOUBLE, allowNull: false },
    createdBy: { type: DataTypes.BIGINT, allowNull: false },
    createdAt: { type: DataTypes.BIGINT, allowNull: false },
    updatedAt: { type: DataTypes.BIGINT, allowNull: true },
    isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
    deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
  }, {
    sequelize,
    tableName: 'wd_employee_target_revisions',
    timestamps: false,
  });
  return EmployeeTargetRevision;
}

export default EmployeeTargetRevision;

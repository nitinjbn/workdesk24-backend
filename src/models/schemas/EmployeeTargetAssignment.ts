import { DataTypes, Model, ModelStatic, Optional, Sequelize } from 'sequelize';

export interface EmployeeTargetAssignmentAttributes {
  id: number;
  hostId: number;
  targetId: number;
  userId: number;
  effectiveFrom?: number | null;
  effectiveTo?: number | null;
  createdAt: number;
  updatedAt?: number | null;
  isDeleted: number;
  deletedAt?: number | null;
}

type CreationAttributes = Optional<EmployeeTargetAssignmentAttributes,
  'id' | 'effectiveFrom' | 'effectiveTo' | 'updatedAt' | 'isDeleted' | 'deletedAt'>;

class EmployeeTargetAssignment extends Model<EmployeeTargetAssignmentAttributes, CreationAttributes>
  implements EmployeeTargetAssignmentAttributes {
  public id!: number;
  public hostId!: number;
  public targetId!: number;
  public userId!: number;
  public effectiveFrom?: number | null;
  public effectiveTo?: number | null;
  public createdAt!: number;
  public updatedAt?: number | null;
  public isDeleted!: number;
  public deletedAt?: number | null;

  public static associate(models: Record<string, ModelStatic<Model>>): void {
    EmployeeTargetAssignment.belongsTo(models.Host, { foreignKey: 'hostId', as: 'host' });
    EmployeeTargetAssignment.belongsTo(models.EmployeeTarget, { foreignKey: 'targetId', as: 'target' });
    EmployeeTargetAssignment.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  }
}

export function initEmployeeTargetAssignment(sequelize: Sequelize): typeof EmployeeTargetAssignment {
  EmployeeTargetAssignment.init({
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    hostId: { type: DataTypes.BIGINT, allowNull: false },
    targetId: { type: DataTypes.BIGINT, allowNull: false },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    effectiveFrom: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
    effectiveTo: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
    createdAt: { type: DataTypes.BIGINT, allowNull: false },
    updatedAt: { type: DataTypes.BIGINT, allowNull: true },
    isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
    deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
  }, {
    sequelize, tableName: 'wd_employee_target_assignments', timestamps: false,
    indexes: [
      { name: 'idx_target_assignments_host_user', fields: ['hostId', 'userId', 'isDeleted'] },
    ],
  });
  return EmployeeTargetAssignment;
}

export default EmployeeTargetAssignment;

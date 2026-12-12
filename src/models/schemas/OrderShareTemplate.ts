import { DataTypes, Model, Optional, Sequelize } from 'sequelize';

export interface OrderShareTemplateAttributes {
  id: number;
  hostId: number;
  name: string;
  config: Record<string, unknown>;
  isDefault: number;
  isEnabled: number;
  createdAt: number;
  updatedAt: number;
  isDeleted: number;
  deletedAt: number | null;
}

type CreationAttributes = Optional<
  OrderShareTemplateAttributes,
  'id' | 'isDefault' | 'isEnabled' | 'createdAt' | 'updatedAt' | 'isDeleted' | 'deletedAt'
>;

class OrderShareTemplate extends Model<OrderShareTemplateAttributes, CreationAttributes>
  implements OrderShareTemplateAttributes {
  public id!: number;
  public hostId!: number;
  public name!: string;
  public config!: Record<string, unknown>;
  public isDefault!: number;
  public isEnabled!: number;
  public createdAt!: number;
  public updatedAt!: number;
  public isDeleted!: number;
  public deletedAt!: number | null;

  public static associate(models: any): void {
    OrderShareTemplate.belongsTo(models.Host, {
      foreignKey: 'hostId',
      as: 'host',
    });
  }
}

export function initOrderShareTemplate(sequelize: Sequelize): typeof OrderShareTemplate {
  OrderShareTemplate.init(
    {
      id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
      hostId: { type: DataTypes.BIGINT, allowNull: false },
      name: { type: DataTypes.STRING(150), allowNull: false },
      config: { type: DataTypes.JSON, allowNull: false },
      isDefault: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
      isEnabled: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
      createdAt: { type: DataTypes.BIGINT, allowNull: false },
      updatedAt: { type: DataTypes.BIGINT, allowNull: true },
      isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
      deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
    },
    {
      sequelize,
      tableName: 'wd_order_share_templates',
      timestamps: false,
      indexes: [
        { fields: ['hostId'] },
        { fields: ['hostId', 'isEnabled', 'isDeleted'] },
        { fields: ['hostId', 'isDefault', 'isDeleted'] },
      ],
    }
  );
  return OrderShareTemplate;
}

export default OrderShareTemplate;

import { Model, DataTypes, Sequelize, Optional } from 'sequelize';
import { CustomerAttributes } from '../../types';

interface CustomerCreationAttributes extends Optional<
  CustomerAttributes,
  | 'id'
  | 'localId'
  | 'hostId'
  | 'customerCode'
  | 'customerName'
  | 'customerTypeId'
  | 'areaId'
  | 'otherAreaName'
  | 'distanceMeters'
  | 'contactPerson'
  | 'mobile'
  | 'alternateMobile'
  | 'email'
  | 'gstNumber'
  | 'panNumber'
  | 'city'
  | 'stateName'
  | 'stateIsoCode'
  | 'postalCode'
  | 'countryName'
  | 'countryIsoCode'
  | 'isEnabled'
  | 'isDeleted'
  | 'createdAt'
  | 'createdByUserType'
  | 'createdByUserId'
  | 'approvalStatus'
  | 'approvalByUserId'
  | 'approvalReason'
  | 'approvalAt'
  | 'updatedAt'
  | 'deletedAt'
> {}

class Customer
  extends Model<CustomerAttributes, CustomerCreationAttributes>
  implements CustomerAttributes
{
  public id!: number;
  public localId?: number;
  public hostId!: number;
  public parentCustomerId?: number;
  public customerCode?: string;
  public customerName!: string;
  public customerTypeId?: number;
  public areaId?: number | null;
  public otherAreaName?: string | null;
  public distanceMeters?: number | null;
  public contactPerson?: string;
  public mobile?: string;
  public alternateMobile?: string;
  public email?: string;
  public gstNumber?: string;
  public panNumber?: string;
  public addressLine1?: string;
  public addressLine2?: string;
  public city?: string;
  public stateName?: string;
  public stateIsoCode?: string;
  public postalCode?: string;
  public countryName?: string;
  public countryIsoCode?: string;
  public remarks?: string;
  public isEnabled!: number;
  public isDeleted!: number;
  public createdAt!: number;
  public createdByUserType?: 'ADMIN' | 'USER' | 'SYSTEM';
  public createdByUserId?: number;
  public approvalStatus?: 'PENDING' | 'APPROVED' | 'REJECTED';
  public approvalByUserId?: number;
  public approvalReason?: string;
  public approvalAt?: number;
  public updatedAt?: number;
  public deletedAt?: number | null;

  public static associate(models: any): void {
    Customer.belongsTo(models.Host, {
      foreignKey: 'hostId',
      as: 'host',
    });

    Customer.belongsTo(models.CustomerType, {
      foreignKey: 'customerTypeId',
      as: 'customerTypeDetails',
    });

    Customer.belongsTo(models.Area, {
      foreignKey: 'areaId',
      as: 'areaDetails',
      constraints: false,
    });

    Customer.belongsTo(models.User, {
      foreignKey: 'createdByUserId',
      as: 'createdByUser',
      constraints: false,
    });

    Customer.hasMany(models.CustomerMedia, {
      foreignKey: 'customerId',
      as: 'customerMedia',
    });

    Customer.hasMany(models.CustomerAttribute, {
      foreignKey: 'customerId',
      as: 'customerAttribute',
    });

    Customer.hasMany(models.CustomerUserAssignment, {
      foreignKey: 'customerId',
      as: 'customerUserAssignments',
    });
  }
}

export function initCustomer(sequelize: Sequelize): typeof Customer {
  Customer.init(
    {
      id: {
        type: DataTypes.BIGINT,
        autoIncrement: true,
        primaryKey: true,
      },
      localId: {
        type: DataTypes.STRING(100),
        allowNull: true,
      },
      hostId: {
        type: DataTypes.BIGINT,
        allowNull: false,
      },
      parentCustomerId: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      customerCode: {
        type: DataTypes.STRING(50),
        allowNull: true,
      },
      customerName: {
        type: DataTypes.STRING(100),
        allowNull: false,
      },
      customerTypeId: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      areaId: {
        type: DataTypes.BIGINT,
        allowNull: true,
        defaultValue: null,
      },
      otherAreaName: {
        type: DataTypes.STRING(30),
        allowNull: true,
        defaultValue: null,
      },
      distanceMeters: {
        type: DataTypes.INTEGER,
        allowNull: true,
        defaultValue: null,
      },
      contactPerson: {
        type: DataTypes.STRING(100),
        allowNull: true,
      },
      mobile: {
        type: DataTypes.STRING(20),
        allowNull: true,
      },
      alternateMobile: {
        type: DataTypes.STRING(20),
        allowNull: true,
      },
      email: {
        type: DataTypes.STRING(255),
        allowNull: true,
      },
      gstNumber: {
        type: DataTypes.STRING(20),
        allowNull: true,
      },
      panNumber: {
        type: DataTypes.STRING(20),
        allowNull: true,
      },
      addressLine1: {
        type: DataTypes.STRING(255),
        allowNull: true,
      },
      addressLine2: {
        type: DataTypes.STRING(255),
        allowNull: true,
      },
      city: {
        type: DataTypes.STRING(100),
        allowNull: true,
      },
      stateName: {
        type: DataTypes.STRING(50),
        allowNull: true,
      },
      stateIsoCode: {
        type: DataTypes.CHAR(2),
        allowNull: true,
      },
      postalCode: {
        type: DataTypes.STRING(20),
        allowNull: true,
      },
      countryName: {
        type: DataTypes.STRING(50),
        allowNull: true,
      },
      countryIsoCode: {
        type: DataTypes.CHAR(2),
        allowNull: true,
      },
      remarks: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      latitude: {
        type: DataTypes.DECIMAL(10, 8),
        allowNull: true,
      },
      longitude: {
        type: DataTypes.DECIMAL(11, 8),
        allowNull: true,
      },
      isEnabled: {
        type: DataTypes.TINYINT,
        allowNull: false,
        defaultValue: 1,
      },
      createdAt: {
        type: DataTypes.BIGINT,
        allowNull: false,
      },
      createdByUserType: {
        type: DataTypes.ENUM('ADMIN', 'USER', 'SYSTEM'),
        allowNull: false,
        defaultValue: 'ADMIN',
      },
      createdByUserId: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      approvalStatus: {
        type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED'),
        defaultValue: 'APPROVED',
        allowNull: false,
      },
      approvalByUserId: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      approvalReason: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      approvalAt: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      updatedAt: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      isDeleted: {
        type: DataTypes.TINYINT,
        allowNull: false,
        defaultValue: 0,
      },
      deletedAt: {
        type: DataTypes.BIGINT,
        allowNull: true,
        defaultValue: null,
      },
    },
    {
      sequelize,
      tableName: 'wd_customers',
      timestamps: false,
      indexes: [
        { fields: ['hostId'] },
        { name: 'uq_customers_host_local_id', unique: true, fields: ['hostId', 'localId'] },
        { name: 'idx_customers_host_area', fields: ['hostId', 'areaId'] },
        { fields: ['parentCustomerId'] },
        { fields: ['customerCode'] },
        { fields: ['customerName'] },
        { fields: ['mobile'] },
        { fields: ['alternateMobile'] },
        { fields: ['email'] },
        { fields: ['gstNumber'] },
        { fields: ['panNumber'] },
        { fields: ['city'] },
        { fields: ['stateName'] },
        { fields: ['stateIsoCode'] },
        { fields: ['postalCode'] },
        { fields: ['countryName'] },
        { fields: ['countryIsoCode'] },
      ],
    }
  );

  return Customer;
}

export default Customer;

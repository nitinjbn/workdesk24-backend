import { Model, DataTypes, Sequelize, Optional } from 'sequelize';
import { ProductAttributes } from '../../types';

interface ProductCreationAttributes extends Optional<
  ProductAttributes,
  | 'id'
  | 'productCode'
  | 'shortName'
  | 'remarks'
  | 'categoryId'
  | 'brandId'
  | 'uomId'
  | 'sku'
  | 'barcode'
  | 'hsnCode'
  | 'purchasePrice'
  | 'sellingPrice'
  | 'lastSellingPrice'
  | 'mrp'
  | 'taxPercentage'
  | 'isEnabled'
  | 'isDeleted'
  | 'createdAt'
  | 'updatedAt'
  | 'deletedAt'
> {}

class Product
  extends Model<ProductAttributes, ProductCreationAttributes>
  implements ProductAttributes
{
  public id!: number;
  public hostId!: number;
  public productCode?: string;
  public productName!: string;
  public shortName?: string;
  public remarks?: string;
  public categoryId?: number;
  public brandId?: number;
  public uomId?: number;
  public sku?: string;
  public barcode?: string;
  public hsnCode?: string;
  public purchasePrice?: number | null;
  public sellingPrice?: number;
  public lastSellingPrice?: number | null;
  public mrp?: number;
  public taxPercentage?: number;
  public isEnabled?: number;
  public isDeleted?: number;
  public createdAt?: number;
  public createdByUserId?: number | null;
  public updatedAt?: number;
  public deletedAt?: number | null;

  public static associate(models: any): void {
    Product.belongsTo(models.Host, {
      foreignKey: 'hostId',
      as: 'host',
    });

    Product.belongsTo(models.ProductCategory, {
      foreignKey: 'categoryId',
      as: 'productCategoryDetails',
    });

    Product.belongsTo(models.ProductBrand, {
      foreignKey: 'brandId',
      as: 'productBrandDetails',
    });

    Product.belongsTo(models.UOM, {
      foreignKey: 'uomId',
      as: 'productUOMDetails',
    });

    Product.hasMany(models.ProductMedia, {
      foreignKey: 'productId',
      as: 'productMedia',
    });

    Product.hasMany(models.ProductAttribute, {
      foreignKey: 'productId',
      as: 'productAttribute',
    });
  }
}

export function initProduct(sequelize: Sequelize): typeof Product {
  Product.init(
    {
      id: {
        type: DataTypes.BIGINT,
        autoIncrement: true,
        primaryKey: true,
      },
      hostId: {
        type: DataTypes.BIGINT,
        allowNull: false,
      },
      productCode: {
        type: DataTypes.STRING(50),
        allowNull: true,
      },
      productName: {
        type: DataTypes.STRING(100),
        allowNull: false,
      },
      shortName: {
        type: DataTypes.STRING(50),
        allowNull: true,
      },
      remarks: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      categoryId: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      brandId: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      uomId: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      sku: {
        type: DataTypes.STRING(50),
        allowNull: true,
      },
      barcode: {
        type: DataTypes.STRING(50),
        allowNull: true,
      },
      hsnCode: {
        type: DataTypes.STRING(50),
        allowNull: true,
      },
      purchasePrice: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: true,
      },
      sellingPrice: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: true,
      },
      lastSellingPrice: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: true,
      },
      mrp: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: true,
      },
      taxPercentage: {
        type: DataTypes.DECIMAL(5, 2),
        allowNull: true,
      },
      isEnabled: {
        type: DataTypes.TINYINT,
        allowNull: false,
        defaultValue: 1,
      },
      isDeleted: {
        type: DataTypes.TINYINT,
        allowNull: false,
        defaultValue: 0,
      },
      createdAt: {
        type: DataTypes.BIGINT,
        allowNull: false,
      },
      createdByUserId: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      updatedAt: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      deletedAt: {
        type: DataTypes.BIGINT,
        allowNull: true,
        defaultValue: null,
      },
    },
    {
      sequelize,
      tableName: 'wd_products',
      timestamps: false,
      indexes: [
        { fields: ['hostId'] },
        { fields: ['productCode'] },
        { fields: ['productName'] },
        { fields: ['categoryId'] },
        { fields: ['brandId'] },
        { fields: ['uomId'] },
        { fields: ['sku'] },
        { fields: ['barcode'] },
        { fields: ['isEnabled'] },
        { fields: ['isDeleted'] },
      ],
    }
  );

  return Product;
}

export default Product;

import { DataTypes, QueryInterface } from 'sequelize';

const tables = ['wd_product_categories', 'wd_product_brands', 'wd_products'];

export async function up(queryInterface: QueryInterface): Promise<void> {
  for (const table of tables) {
    const columns = await queryInterface.describeTable(table);
    if (!columns.createdByUserId) {
      const column = {
        type: DataTypes.BIGINT,
        allowNull: true,
        after: 'createdAt',
        references: { model: 'wd_users', key: 'id' },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      };
      await queryInterface.addColumn(table, 'createdByUserId', column);
    }
  }
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove product creator audit data');
}

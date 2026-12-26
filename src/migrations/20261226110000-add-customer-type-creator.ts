import { DataTypes, QueryInterface } from 'sequelize';

const table = 'wd_customer_types';

export async function up(queryInterface: QueryInterface): Promise<void> {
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

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove customer type creator audit data');
}

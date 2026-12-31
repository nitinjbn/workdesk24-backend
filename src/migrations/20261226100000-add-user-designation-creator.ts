import { DataTypes, QueryInterface } from 'sequelize';

const tables = ['wd_users', 'wd_designations'];

export async function up(queryInterface: QueryInterface): Promise<void> {
  for (const table of tables) {
    const columns = await queryInterface.describeTable(table);
    if (columns.createByUserId && columns.createdByUserId) {
      throw new Error(`Both creator columns exist in ${table}; reconcile their data before migrating`);
    }
    if (columns.createByUserId) {
      await queryInterface.renameColumn(table, 'createByUserId', 'createdByUserId');
    } else if (!columns.createdByUserId) {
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
  throw new Error('Cannot automatically remove creator audit data');
}

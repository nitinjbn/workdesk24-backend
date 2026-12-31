import { DataTypes, QueryInterface } from 'sequelize';

const table = 'wd_users';
const indexName = 'idx_users_host_manager_deleted';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const columns = await queryInterface.describeTable(table);
  if (!columns.isTeamLeader) {
    await queryInterface.addColumn(table, 'isTeamLeader', {
      type: DataTypes.TINYINT,
      allowNull: false,
      defaultValue: 0,
    });
  }

  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes)) {
    throw new Error('Unable to inspect user indexes');
  }
  if (!indexes.some((index) => index.name === indexName)) {
    await queryInterface.addIndex(table, ['hostId', 'reportingManagerId', 'isDeleted'], {
      name: indexName,
    });
  }
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove team leader state');
}

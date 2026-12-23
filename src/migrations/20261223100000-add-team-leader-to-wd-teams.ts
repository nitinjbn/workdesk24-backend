import { DataTypes, QueryInterface } from 'sequelize';

const table = 'wd_teams';
const indexName = 'idx_teams_host_team_leader';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const columns = await queryInterface.describeTable(table);
  if (!columns.teamLeaderId) {
    await queryInterface.addColumn(table, 'teamLeaderId', {
      type: DataTypes.BIGINT,
      allowNull: true,
      references: { model: 'wd_users', key: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    });
  }

  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes)) {
    throw new Error('Unable to inspect team indexes');
  }
  if (!indexes.some((index) => index.name === indexName)) {
    await queryInterface.addIndex(table, ['hostId', 'teamLeaderId'], { name: indexName });
  }
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove team leader assignments');
}

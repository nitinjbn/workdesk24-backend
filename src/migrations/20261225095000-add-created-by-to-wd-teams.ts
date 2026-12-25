import { DataTypes, QueryInterface } from 'sequelize';

const table = 'wd_teams';
const indexName = 'idx_teams_host_created_by';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const columns = await queryInterface.describeTable(table);
  if (!columns.createdByUserId) {
    await queryInterface.addColumn(table, 'createdByUserId', {
      type: DataTypes.BIGINT,
      allowNull: true,
      references: { model: 'wd_users', key: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    });
  }

  await queryInterface.sequelize.query(
    'UPDATE wd_teams SET createdByUserId = teamLeaderId WHERE createdByUserId IS NULL AND teamLeaderId IS NOT NULL'
  );

  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes)) {
    throw new Error('Unable to inspect team indexes');
  }
  if (!indexes.some((index) => index.name === indexName)) {
    await queryInterface.addIndex(table, ['hostId', 'createdByUserId'], { name: indexName });
  }
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove team creator audit data');
}

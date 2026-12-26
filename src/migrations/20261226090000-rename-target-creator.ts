import { QueryInterface } from 'sequelize';

const table = 'wd_employee_targets';
const indexName = 'idx_employee_targets_host_creator';

async function renameCreator(queryInterface: QueryInterface, from: string, to: string): Promise<void> {
  const columns = await queryInterface.describeTable(table);
  if (columns[from] && columns[to]) throw new Error('Both employee target creator columns exist');
  if (!columns[from] && !columns[to]) throw new Error('Employee target creator column is missing');
  if (columns[from]) await queryInterface.renameColumn(table, from, to);
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  await renameCreator(queryInterface, 'createdBy', 'createdByUserId');
  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes)) throw new Error('Invalid employee target index metadata');
  if (!indexes.some((index) => index.name === indexName)) {
    await queryInterface.addIndex(table, ['hostId', 'createdByUserId', 'isDeleted'], { name: indexName });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const columns = await queryInterface.describeTable(table);
  if (columns.createdBy && columns.createdByUserId) throw new Error('Both employee target creator columns exist');
  if (!columns.createdBy && !columns.createdByUserId) throw new Error('Employee target creator column is missing');
  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes)) throw new Error('Invalid employee target index metadata');
  if (indexes.some((index) => index.name === indexName)) {
    await queryInterface.removeIndex(table, indexName);
  }
  await renameCreator(queryInterface, 'createdByUserId', 'createdBy');
}

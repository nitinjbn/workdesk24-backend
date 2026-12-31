import { QueryInterface } from 'sequelize';

const table = 'wd_beat_plans';

async function renameCreator(queryInterface: QueryInterface, from: string, to: string): Promise<void> {
  const columns = await queryInterface.describeTable(table);
  if (columns[from] && columns[to]) throw new Error('Both Beat Plan creator columns exist');
  if (!columns[from] && !columns[to]) throw new Error('Beat Plan creator column is missing');
  const column = columns[from] || columns[to];
  const type = String(column.type).toUpperCase().replace(/\(\d+\)/g, '');
  if (type !== 'BIGINT' || column.allowNull) {
    throw new Error('Unexpected Beat Plan creator column definition');
  }
  if (columns[from]) {
    await queryInterface.sequelize.query(
      `ALTER TABLE \`${table}\` CHANGE COLUMN \`${from}\` \`${to}\` BIGINT NOT NULL AFTER \`createdAt\``
    );
  }
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  await renameCreator(queryInterface, 'createdBy', 'createdByUserId');
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await renameCreator(queryInterface, 'createdByUserId', 'createdBy');
}

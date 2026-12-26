import { QueryInterface } from 'sequelize';

const table = 'wd_areas';

async function renameCreator(queryInterface: QueryInterface, from: string, to: string): Promise<void> {
  const columns = await queryInterface.describeTable(table);
  if (columns[from] && columns[to]) throw new Error('Both Area creator columns exist');
  if (!columns[from] && !columns[to]) throw new Error('Area creator column is missing');
  const column = columns[from] || columns[to];
  if (String(column.type).toUpperCase().replace(/\(\d+\)/g, '') !== 'BIGINT' || column.allowNull) {
    throw new Error('Unexpected Area creator column definition');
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

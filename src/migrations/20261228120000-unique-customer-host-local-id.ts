import { QueryInterface, QueryTypes } from 'sequelize';

const table = 'wd_customers';
const indexName = 'uq_customers_host_local_id';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes)) {
    throw new Error('Unable to inspect customer indexes');
  }
  if (indexes.some((index) => index.name === indexName)) return;

  const duplicates = await queryInterface.sequelize.query(
    `SELECT hostId FROM wd_customers
     WHERE localId IS NOT NULL
     GROUP BY hostId, localId HAVING COUNT(*) > 1 LIMIT 1`,
    { type: QueryTypes.SELECT }
  );
  if (duplicates.length) {
    throw new Error('Duplicate customer localIds exist within a host; resolve them before adding the unique index');
  }
  await queryInterface.addIndex(table, ['hostId', 'localId'], { name: indexName, unique: true });
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove customer sync uniqueness');
}

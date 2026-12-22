import { QueryInterface, QueryTypes } from 'sequelize';

const tables = [
  {
    table: 'wd_employee_target_revisions',
    fields: ['hostId', 'targetId', 'activeEffectiveFrom'],
    duplicateFields: 'hostId, targetId, effectiveFrom',
    oldIndexes: [{ name: 'uq_target_revision_start', fields: ['hostId', 'targetId', 'effectiveFrom'] }],
    newIndex: 'uq_target_revision_active_start',
  },
  {
    table: 'wd_employee_target_assignments',
    fields: ['hostId', 'targetId', 'userId', 'activeEffectiveFrom'],
    duplicateFields: 'hostId, targetId, userId, effectiveFrom',
    oldIndexes: [
      { name: 'uq_target_assignment_start', fields: ['hostId', 'targetId', 'userId', 'effectiveFrom'] },
      { name: 'uq_target_assignments_host_target_user', fields: ['hostId', 'targetId', 'userId'] },
    ],
    newIndex: 'uq_target_assignment_active_start',
  },
];

interface GeneratedColumn {
  dataType: string;
  extra: string;
  expression: string;
}

async function validateGeneratedColumn(queryInterface: QueryInterface, table: string): Promise<void> {
  const rows = await queryInterface.sequelize.query<GeneratedColumn>(
    'SELECT DATA_TYPE AS dataType, EXTRA AS extra, GENERATION_EXPRESSION AS expression ' +
      'FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table ' +
      "AND COLUMN_NAME = 'activeEffectiveFrom'",
    { replacements: { table }, type: QueryTypes.SELECT }
  );
  const column = rows[0];
  const expression = column?.expression?.replace(/[`()\s]/g, '').toLowerCase();
  if (rows.length !== 1 || column.dataType.toLowerCase() !== 'bigint' ||
      !/stored generated/i.test(column.extra) ||
      expression !== 'casewhenisdeleted=0theneffectivefromelsenullend') {
    throw new Error(`Unexpected activeEffectiveFrom definition on ${table}`);
  }
}

async function indexesFor(queryInterface: QueryInterface, table: string) {
  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes)) throw new Error(`Invalid index metadata for ${table}`);
  return indexes;
}

function matchesIndex(index: { unique?: boolean; fields?: Array<{ attribute?: string; name?: string }> }, fields: string[]) {
  return Boolean(index.unique) && Array.isArray(index.fields) && index.fields.length === fields.length &&
    index.fields.every((field, position) => (field.attribute ?? field.name) === fields[position]);
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  for (const item of tables) {
    await queryInterface.describeTable(item.table);
    const duplicates = await queryInterface.sequelize.query(
      `SELECT 1 FROM \`${item.table}\` WHERE isDeleted = 0 AND effectiveFrom IS NOT NULL ` +
        `GROUP BY ${item.duplicateFields} HAVING COUNT(*) > 1 LIMIT 1`,
      { type: QueryTypes.SELECT }
    );
    if (duplicates.length) throw new Error(`Duplicate active history starts exist in ${item.table}`);
    const indexes = await indexesFor(queryInterface, item.table);
    for (const oldIndex of item.oldIndexes) {
      const existing = indexes.find((index) => index.name === oldIndex.name);
      if (existing && !matchesIndex(existing, oldIndex.fields)) {
        throw new Error(`Unexpected ${oldIndex.name} definition on ${item.table}`);
      }
    }
  }

  for (const item of tables) {
    const columns = await queryInterface.describeTable(item.table);
    if (!columns.activeEffectiveFrom) {
      await queryInterface.sequelize.query(
        `ALTER TABLE \`${item.table}\` ADD COLUMN \`activeEffectiveFrom\` BIGINT ` +
          'GENERATED ALWAYS AS (CASE WHEN `isDeleted` = 0 THEN `effectiveFrom` ELSE NULL END) STORED'
      );
    }
    await validateGeneratedColumn(queryInterface, item.table);
    const indexes = await indexesFor(queryInterface, item.table);
    if (!indexes.some((index) => index.name === item.newIndex)) {
      await queryInterface.addIndex(item.table, item.fields, { name: item.newIndex, unique: true });
    }
    const added = (await indexesFor(queryInterface, item.table)).find((index) => index.name === item.newIndex);
    if (!added || !matchesIndex(added, item.fields)) {
      throw new Error(`Unexpected ${item.newIndex} definition on ${item.table}`);
    }
  }

  for (const item of tables) {
    for (const oldIndex of item.oldIndexes) {
      if ((await indexesFor(queryInterface, item.table)).some((index) => index.name === oldIndex.name)) {
        await queryInterface.removeIndex(item.table, oldIndex.name);
      }
    }
  }
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically restore target history indexes after deleted start times are reused');
}

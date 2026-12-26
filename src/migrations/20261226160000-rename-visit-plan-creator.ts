import { QueryInterface, QueryTypes } from 'sequelize';

const table = 'wd_customer_visit_plans';
const guards = [
  { name: 'trg_visit_creator_insert', event: 'INSERT' },
  { name: 'trg_visit_creator_update', event: 'UPDATE' },
];

function guardBody(column: string): string {
  return 'BEGIN IF (NEW.beatPlanId IS NULL) <> (NEW.beatPlanOccurrenceId IS NULL) OR ' +
    `(NEW.beatPlanId IS NULL AND NEW.${column} IS NULL) THEN ` +
    "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid Visit Plan creator or Beat references'; END IF; END";
}

async function guardStates(queryInterface: QueryInterface): Promise<Map<string, string>> {
  const states = new Map<string, string>();
  for (const guard of guards) {
    const rows = await queryInterface.sequelize.query<{
      EVENT_OBJECT_TABLE: string; ACTION_TIMING: string; EVENT_MANIPULATION: string; ACTION_STATEMENT: string;
    }>(
      'SELECT EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT ' +
      'FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = :name',
      { type: QueryTypes.SELECT, replacements: { name: guard.name } }
    );
    if (!rows.length) continue;
    const row = rows[0];
    const body = row.ACTION_STATEMENT.replace(/\s+/g, ' ').trim();
    if (row.EVENT_OBJECT_TABLE !== table || row.ACTION_TIMING !== 'BEFORE' ||
        row.EVENT_MANIPULATION !== guard.event ||
        ![guardBody('createdBy'), guardBody('createdByUserId')].includes(body)) {
      throw new Error(`Unexpected Visit Plan trigger ${guard.name}`);
    }
    states.set(guard.name, body);
  }
  return states;
}

async function syncGuards(queryInterface: QueryInterface, column: string): Promise<void> {
  const states = await guardStates(queryInterface);
  const expected = guardBody(column);
  for (const guard of guards) {
    if (states.has(guard.name) && states.get(guard.name) !== expected) {
      await queryInterface.sequelize.query(`DROP TRIGGER \`${guard.name}\``);
      states.delete(guard.name);
    }
    if (!states.has(guard.name)) {
      await queryInterface.sequelize.query(
        `CREATE TRIGGER \`${guard.name}\` BEFORE ${guard.event} ON \`${table}\` FOR EACH ROW ${expected}`
      );
    }
  }
}

async function renameCreator(queryInterface: QueryInterface, from: string, to: string): Promise<void> {
  const columns = await queryInterface.describeTable(table);
  if (columns[from] && columns[to]) throw new Error('Both Visit Plan creator columns exist; reconcile them before migration');
  if (!columns[from] && !columns[to]) throw new Error('Visit Plan creator column is missing');
  const column = columns[from] || columns[to];
  if (String(column.type).toUpperCase().replace(/\(\d+\)/g, '') !== 'BIGINT' || !column.allowNull) {
    throw new Error('Unexpected Visit Plan creator column definition');
  }
  const states = await guardStates(queryInterface);
  try {
    if (columns[from]) {
      for (const guard of guards) {
        if (states.has(guard.name)) await queryInterface.sequelize.query(`DROP TRIGGER \`${guard.name}\``);
      }
      await queryInterface.sequelize.query(
        `ALTER TABLE \`${table}\` CHANGE COLUMN \`${from}\` \`${to}\` BIGINT NULL AFTER \`createdAt\``
      );
    }
    await syncGuards(queryInterface, to);
  } catch (error) {
    try {
      const current = await queryInterface.describeTable(table);
      if (current[from] && !current[to]) await syncGuards(queryInterface, from);
      else if (current[to] && !current[from]) await syncGuards(queryInterface, to);
      else throw new Error('Cannot determine Visit Plan creator column');
    } catch (restoreError) {
      throw new Error(`Visit Plan creator migration failed: ${String(error)}; trigger restoration failed: ${String(restoreError)}`);
    }
    throw error;
  }
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  await renameCreator(queryInterface, 'createdBy', 'createdByUserId');
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await renameCreator(queryInterface, 'createdByUserId', 'createdBy');
}

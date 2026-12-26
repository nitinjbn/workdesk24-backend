import moment from 'moment-timezone';
import { DataTypes, QueryInterface, QueryTypes } from 'sequelize';

const targets = 'wd_employee_targets';
const assignments = 'wd_employee_target_assignments';
const revisions = 'wd_employee_target_revisions';

interface TargetStart {
  id: number | string;
  targetPeriod: string;
  startDate: number | string | null;
  startMonth: number | string | null;
  timeZone: string;
}

async function validateTargetStarts(queryInterface: QueryInterface): Promise<void> {
  let afterId: number | string = 0;
  for (;;) {
    const rows = await queryInterface.sequelize.query<TargetStart>(
      `SELECT id, targetPeriod, startDate, startMonth, timeZone FROM ${targets}
       WHERE isDeleted = 0 AND id > :afterId ORDER BY id LIMIT 500`,
      { replacements: { afterId }, type: QueryTypes.SELECT }
    );
    if (!rows.length) return;
    for (const row of rows) {
      const daily = row.targetPeriod === 'DAILY';
      const value = daily ? row.startDate : row.startMonth;
      const start = value === null ? NaN : Number(value);
      if ((!daily && row.targetPeriod !== 'MONTHLY') || !Number.isSafeInteger(start) ||
          typeof row.timeZone !== 'string' || !moment.tz.zone(row.timeZone) ||
          moment.unix(start).tz(row.timeZone).startOf(daily ? 'day' : 'month').unix() !== start) {
        throw new Error(`Employee target ${row.id} has an invalid period start or timezone`);
      }
    }
    afterId = rows[rows.length - 1].id;
  }
}

async function addIndex(queryInterface: QueryInterface, table: string, fields: string[], name: string, unique = false) {
  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes)) throw new Error(`Invalid index metadata for ${table}`);
  if (!indexes.some((index) => index.name === name)) {
    await queryInterface.addIndex(table, fields, { name, unique });
  }
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const rawTables: unknown[] = await queryInterface.showAllTables();
  const tables = rawTables.map((table) => {
    if (typeof table === 'string') return table;
    if (table && typeof table === 'object' && 'tableName' in table && typeof table.tableName === 'string') {
      return table.tableName;
    }
    throw new Error('Invalid table metadata');
  });
  for (const table of [targets, assignments]) {
    if (!tables.includes(table)) throw new Error(`Employee target history migration requires ${table}`);
  }
  await validateTargetStarts(queryInterface);

  if (!tables.includes(revisions)) {
    const foreignKey = (table: string) => ({
      type: DataTypes.BIGINT, allowNull: false, references: { model: table, key: 'id' },
      onDelete: 'RESTRICT', onUpdate: 'CASCADE',
    });
    await queryInterface.createTable(revisions, {
      id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
      hostId: foreignKey('wd_hosts'),
      targetId: { type: DataTypes.BIGINT, allowNull: false },
      effectiveFrom: { type: DataTypes.BIGINT, allowNull: false },
      effectiveTo: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
      totalOrders: { type: DataTypes.DOUBLE, allowNull: false },
      totalOrderAmount: { type: DataTypes.DOUBLE, allowNull: false },
      totalVisits: { type: DataTypes.DOUBLE, allowNull: false },
      totalNewCustomers: { type: DataTypes.DOUBLE, allowNull: false },
      createdBy: foreignKey('wd_users'),
      createdAt: { type: DataTypes.BIGINT, allowNull: false },
      updatedAt: { type: DataTypes.BIGINT, allowNull: true },
      isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
      deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
    }, { engine: 'InnoDB', charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' });
  }

  await addIndex(queryInterface, revisions, ['hostId', 'targetId', 'effectiveFrom'], 'uq_target_revision_start', true);
  const [constraints] = await queryInterface.sequelize.query(
    'SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS ' +
      'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND CONSTRAINT_NAME = :name',
    { replacements: { table: revisions, name: 'fk_target_revisions_target' } }
  );
  if (!constraints.length) {
    await queryInterface.sequelize.query(
      'ALTER TABLE wd_employee_target_revisions ADD CONSTRAINT fk_target_revisions_target ' +
      'FOREIGN KEY (hostId, targetId) REFERENCES wd_employee_targets (hostId, id) ON DELETE RESTRICT ON UPDATE CASCADE'
    );
  }

  const columns = await queryInterface.describeTable(assignments);
  if (!columns.effectiveFrom) {
    await queryInterface.addColumn(assignments, 'effectiveFrom', {
      type: DataTypes.BIGINT, allowNull: true, defaultValue: null,
    });
  }
  if (!columns.effectiveTo) {
    await queryInterface.addColumn(assignments, 'effectiveTo', {
      type: DataTypes.BIGINT, allowNull: true, defaultValue: null,
    });
  }
  await addIndex(queryInterface, assignments, ['hostId', 'targetId', 'userId', 'effectiveFrom'], 'uq_target_assignment_start', true);
  const assignmentIndexes = await queryInterface.showIndex(assignments);
  if (!Array.isArray(assignmentIndexes)) throw new Error(`Invalid index metadata for ${assignments}`);
  if (assignmentIndexes.some((index) => index.name === 'uq_target_assignments_host_target_user')) {
    await queryInterface.removeIndex(assignments, 'uq_target_assignments_host_target_user');
  }

  const targetColumns = await queryInterface.describeTable(targets);
  const creatorColumn = targetColumns.createdByUserId ? 'createdByUserId' : 'createdBy';
  if (!targetColumns[creatorColumn]) throw new Error('Employee target creator column is missing');
  await queryInterface.sequelize.transaction(async (transaction) => {
    await queryInterface.sequelize.query(
      `INSERT INTO ${revisions}
       (hostId, targetId, effectiveFrom, effectiveTo, totalOrders, totalOrderAmount,
        totalVisits, totalNewCustomers, createdBy, createdAt, updatedAt, isDeleted, deletedAt)
       SELECT t.hostId, t.id, CASE WHEN t.targetPeriod = 'DAILY' THEN t.startDate ELSE t.startMonth END,
        NULL, t.totalOrders, t.totalOrderAmount, t.totalVisits, t.totalNewCustomers,
        t.${creatorColumn}, t.createdAt, t.updatedAt, 0, NULL
       FROM ${targets} t
       WHERE t.isDeleted = 0 AND NOT EXISTS
         (SELECT 1 FROM ${revisions} r WHERE r.hostId = t.hostId AND r.targetId = t.id)`,
      { transaction }
    );
  });
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically roll back employee target history without losing history');
}

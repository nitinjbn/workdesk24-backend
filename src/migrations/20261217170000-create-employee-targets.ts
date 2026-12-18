import { DataTypes, QueryInterface } from 'sequelize';

const targets = 'wd_employee_targets';
const assignments = 'wd_employee_target_assignments';

async function addIndex(queryInterface: QueryInterface, table: string, fields: string[], name: string, unique = false) {
  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes)) throw new Error(`Invalid index metadata for ${table}.`);
  if (!indexes.some((index) => index.name === name)) {
    await queryInterface.addIndex(table, fields, { name, unique });
  }
}

async function tableNames(queryInterface: QueryInterface): Promise<string[]> {
  const tables: unknown[] = await queryInterface.showAllTables();
  return tables.map((table) => {
    if (typeof table === 'string') return table;
    if (table && typeof table === 'object' && 'tableName' in table && typeof table.tableName === 'string') {
      return table.tableName;
    }
    throw new Error('Invalid table metadata');
  });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const tables = await tableNames(queryInterface);
  for (const required of ['wd_hosts', 'wd_users']) {
    if (!tables.includes(required)) throw new Error(`Employee targets migration requires ${required}.`);
  }
  const options = { engine: 'InnoDB', charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' };
  const foreignKey = (table: string) => ({
    type: DataTypes.BIGINT, allowNull: false, references: { model: table, key: 'id' },
    onDelete: 'RESTRICT', onUpdate: 'CASCADE',
  });
  if (!tables.includes(targets)) {
    await queryInterface.createTable(targets, {
      id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
      hostId: foreignKey('wd_hosts'),
      name: { type: DataTypes.STRING(150), allowNull: false },
      targetPeriod: { type: DataTypes.ENUM('DAILY', 'MONTHLY'), allowNull: false },
      applicableToAllUsers: { type: DataTypes.BOOLEAN, allowNull: false },
      startDate: { type: DataTypes.BIGINT, allowNull: true },
      endDate: { type: DataTypes.BIGINT, allowNull: true },
      startMonth: { type: DataTypes.BIGINT, allowNull: true },
      endMonth: { type: DataTypes.BIGINT, allowNull: true },
      timeZone: { type: DataTypes.STRING(64), allowNull: false },
      totalOrders: { type: DataTypes.DOUBLE, allowNull: false },
      totalOrderAmount: { type: DataTypes.DOUBLE, allowNull: false },
      totalVisits: { type: DataTypes.DOUBLE, allowNull: false },
      totalNewCustomers: { type: DataTypes.DOUBLE, allowNull: false },
      createdBy: foreignKey('wd_users'),
      createdAt: { type: DataTypes.BIGINT, allowNull: false },
      updatedAt: { type: DataTypes.BIGINT, allowNull: true },
      isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
      deletedAt: { type: DataTypes.BIGINT, allowNull: true },
    }, options);
  }
  await addIndex(queryInterface, targets, ['hostId', 'id'], 'uq_employee_targets_host_id', true);
  await addIndex(queryInterface, targets, ['hostId', 'isDeleted', 'targetPeriod'], 'idx_employee_targets_host_period');

  if (!tables.includes(assignments)) {
    await queryInterface.createTable(assignments, {
      id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
      hostId: foreignKey('wd_hosts'),
      targetId: { type: DataTypes.BIGINT, allowNull: false },
      userId: foreignKey('wd_users'),
      createdAt: { type: DataTypes.BIGINT, allowNull: false },
      updatedAt: { type: DataTypes.BIGINT, allowNull: true },
      isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
      deletedAt: { type: DataTypes.BIGINT, allowNull: true },
    }, options);
  }
  await addIndex(queryInterface, assignments, ['hostId', 'targetId', 'userId'], 'uq_target_assignments_host_target_user', true);
  await addIndex(queryInterface, assignments, ['hostId', 'userId', 'isDeleted'], 'idx_target_assignments_host_user');
  const [constraints] = await queryInterface.sequelize.query(
    'SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND CONSTRAINT_NAME = :name',
    { replacements: { table: assignments, name: 'fk_target_assignments_target' } }
  );
  if (constraints.length === 0) {
    await queryInterface.sequelize.query(
      'ALTER TABLE wd_employee_target_assignments ADD CONSTRAINT fk_target_assignments_target ' +
      'FOREIGN KEY (hostId, targetId) REFERENCES wd_employee_targets (hostId, id) ON DELETE RESTRICT ON UPDATE CASCADE'
    );
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const tables = await tableNames(queryInterface);
  for (const table of [assignments, targets]) {
    if (!tables.includes(table)) continue;
    const [rows] = await queryInterface.sequelize.query(`SELECT 1 FROM \`${table}\` LIMIT 1`);
    if (rows.length) throw new Error(`Cannot roll back employee targets while ${table} contains records.`);
  }
  if (tables.includes(assignments)) await queryInterface.dropTable(assignments);
  if (tables.includes(targets)) await queryInterface.dropTable(targets);
}

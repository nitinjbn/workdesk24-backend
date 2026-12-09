'use strict';

const plans = 'wd_beat_plans';
const areas = 'wd_areas';
const mappings = 'wd_beat_plan_areas';

async function tableNames(queryInterface) {
  return (await queryInterface.showAllTables()).map((table) =>
    typeof table === 'string' ? table : table.tableName);
}

async function addForeignKey(queryInterface, fields, table, parentFields, name) {
  const [rows] = await queryInterface.sequelize.query(
    'SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS ' +
      'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND CONSTRAINT_NAME = :name',
    { replacements: { table: mappings, name } }
  );
  if (!rows.length) {
    await queryInterface.addConstraint(mappings, {
      fields, type: 'foreign key', name,
      references: { table, fields: parentFields }, onUpdate: 'RESTRICT', onDelete: 'RESTRICT',
    });
  }
}

module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await tableNames(queryInterface);
    if (!tables.includes(plans) || !tables.includes(areas)) {
      throw new Error('Beat Plan areas migration requires wd_beat_plans and wd_areas.');
    }
    if (!(await queryInterface.describeTable(plans)).selectionType) {
      await queryInterface.addColumn(plans, 'selectionType', {
        type: Sequelize.ENUM('CUSTOMER', 'AREA'), allowNull: false, defaultValue: 'CUSTOMER',
      });
    }
    if (!tables.includes(mappings)) {
      await queryInterface.createTable(mappings, {
        id: { type: Sequelize.BIGINT, primaryKey: true, autoIncrement: true },
        hostId: { type: Sequelize.BIGINT, allowNull: false },
        beatPlanId: { type: Sequelize.BIGINT, allowNull: false },
        areaId: { type: Sequelize.BIGINT, allowNull: false },
        isDeleted: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 0 },
        createdAt: { type: Sequelize.BIGINT, allowNull: false },
        updatedAt: { type: Sequelize.BIGINT, allowNull: true },
        deletedAt: { type: Sequelize.BIGINT, allowNull: true, defaultValue: null },
      }, { engine: 'InnoDB', charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' });
    }
    const indexes = await queryInterface.showIndex(mappings);
    if (!indexes.some((index) => index.name === 'uq_beat_plan_area')) {
      await queryInterface.addIndex(mappings, ['hostId', 'beatPlanId', 'areaId'],
        { name: 'uq_beat_plan_area', unique: true });
    }
    if (!indexes.some((index) => index.name === 'idx_beat_area_host_area')) {
      await queryInterface.addIndex(mappings, ['hostId', 'areaId'], { name: 'idx_beat_area_host_area' });
    }
    await addForeignKey(queryInterface, ['hostId', 'beatPlanId'], plans, ['hostId', 'id'], 'fk_beat_area_plan');
    await addForeignKey(queryInterface, ['hostId', 'areaId'], areas, ['hostId', 'id'], 'fk_beat_area_area');
  },

  async down(queryInterface) {
    const tables = await tableNames(queryInterface);
    if (tables.includes(plans) && (await queryInterface.describeTable(plans)).selectionType) {
      const [rows] = await queryInterface.sequelize.query("SELECT 1 FROM wd_beat_plans WHERE selectionType = 'AREA' LIMIT 1");
      if (rows.length) throw new Error('Cannot remove Beat Plan areas while AREA plans exist.');
    }
    if (tables.includes(mappings)) {
      const [rows] = await queryInterface.sequelize.query('SELECT 1 FROM wd_beat_plan_areas LIMIT 1');
      if (rows.length) throw new Error('Cannot remove Beat Plan area associations while records exist.');
      await queryInterface.dropTable(mappings);
    }
    if (tables.includes(plans) && (await queryInterface.describeTable(plans)).selectionType) {
      await queryInterface.removeColumn(plans, 'selectionType');
    }
  },
};

'use strict';

const table = 'wd_customers';
const index = 'idx_customers_host_area';
const constraint = 'fk_customers_host_area';

async function hasConstraint(queryInterface) {
  const [rows] = await queryInterface.sequelize.query(
    'SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS ' +
      'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND CONSTRAINT_NAME = :constraint',
    { replacements: { table, constraint } }
  );
  return rows.length > 0;
}

module.exports = {
  async up(queryInterface, Sequelize) {
    const columns = await queryInterface.describeTable(table);
    if (!columns.areaId) {
      await queryInterface.addColumn(table, 'areaId', {
        type: Sequelize.BIGINT,
        allowNull: true,
        defaultValue: null,
      });
    }
    const indexes = await queryInterface.showIndex(table);
    if (!indexes.some((item) => item.name === index)) {
      await queryInterface.addIndex(table, ['hostId', 'areaId'], { name: index });
    }
    if (!(await hasConstraint(queryInterface))) {
      await queryInterface.addConstraint(table, {
        fields: ['hostId', 'areaId'],
        type: 'foreign key',
        name: constraint,
        references: { table: 'wd_areas', fields: ['hostId', 'id'] },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      });
    }
  },

  async down(queryInterface) {
    const columns = await queryInterface.describeTable(table);
    if (!columns.areaId) return;
    const [rows] = await queryInterface.sequelize.query(
      'SELECT 1 FROM `wd_customers` WHERE `areaId` IS NOT NULL LIMIT 1'
    );
    if (rows.length) throw new Error('Cannot remove customer areaId while assignments exist.');
    if (await hasConstraint(queryInterface)) await queryInterface.removeConstraint(table, constraint);
    const indexes = await queryInterface.showIndex(table);
    if (indexes.some((item) => item.name === index)) {
      await queryInterface.removeIndex(table, index);
    }
    await queryInterface.removeColumn(table, 'areaId');
  },
};

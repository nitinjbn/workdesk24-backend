'use strict';

const table = 'wd_areas';
const indexName = 'uq_areas_host_active_name';

module.exports = {
  async up(queryInterface) {
    const [duplicates] = await queryInterface.sequelize.query(
      'SELECT hostId FROM `wd_areas` WHERE isDeleted = 0 ' +
      'GROUP BY hostId, name HAVING COUNT(*) > 1 LIMIT 1'
    );
    if (duplicates.length) {
      throw new Error('Duplicate active area names exist within a host; resolve them before migrating.');
    }

    const columns = await queryInterface.describeTable(table);
    if (!columns.activeName) {
      await queryInterface.sequelize.query(
        'ALTER TABLE `wd_areas` ADD COLUMN `activeName` VARCHAR(150) ' +
        'GENERATED ALWAYS AS (CASE WHEN `isDeleted` = 0 THEN `name` ELSE NULL END) STORED'
      );
    }
    const indexes = await queryInterface.showIndex(table);
    if (!indexes.some((index) => index.name === indexName)) {
      await queryInterface.addIndex(table, ['hostId', 'activeName'], {
        name: indexName,
        unique: true,
      });
    }
  },

  async down(queryInterface) {
    const indexes = await queryInterface.showIndex(table);
    if (indexes.some((index) => index.name === indexName)) {
      await queryInterface.removeIndex(table, indexName);
    }
    const columns = await queryInterface.describeTable(table);
    if (columns.activeName) await queryInterface.removeColumn(table, 'activeName');
  },
};

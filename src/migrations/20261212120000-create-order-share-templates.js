'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((entry) =>
      typeof entry === 'string' ? entry : entry.tableName);
    const table = 'wd_order_share_templates';

    if (!tables.includes(table)) {
      await queryInterface.createTable(table, {
        id: { type: Sequelize.BIGINT, autoIncrement: true, primaryKey: true },
        hostId: {
          type: Sequelize.BIGINT,
          allowNull: false,
          references: { model: 'wd_hosts', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        name: { type: Sequelize.STRING(150), allowNull: false },
        config: { type: Sequelize.JSON, allowNull: false },
        isDefault: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 0 },
        isEnabled: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 1 },
        createdAt: { type: Sequelize.BIGINT, allowNull: false },
        updatedAt: { type: Sequelize.BIGINT, allowNull: true },
        isDeleted: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 0 },
        deletedAt: { type: Sequelize.BIGINT, allowNull: true, defaultValue: null },
      }, { engine: 'InnoDB', charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' });
    }

    const indexes = await queryInterface.showIndex(table);
    for (const [fields, name] of [
      [['hostId'], 'idx_order_share_templates_host'],
      [['hostId', 'isEnabled', 'isDeleted'], 'idx_order_share_templates_host_status'],
      [['hostId', 'isDefault', 'isDeleted'], 'idx_order_share_templates_host_default'],
    ]) {
      if (!indexes.some((index) => index.name === name)) {
        await queryInterface.addIndex(table, fields, { name });
      }
    }
  },

  async down(queryInterface) {
    const tables = (await queryInterface.showAllTables()).map((entry) =>
      typeof entry === 'string' ? entry : entry.tableName);
    if (tables.includes('wd_order_share_templates')) {
      await queryInterface.dropTable('wd_order_share_templates');
    }
  },
};

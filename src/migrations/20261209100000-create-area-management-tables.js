'use strict';

const areas = 'wd_areas';
const polygons = 'wd_area_polygons';

async function tableNames(queryInterface) {
  return (await queryInterface.showAllTables()).map((table) =>
    typeof table === 'string' ? table : table.tableName);
}

async function hasConstraint(queryInterface, table, name) {
  const [rows] = await queryInterface.sequelize.query(
    'SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS ' +
      'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND CONSTRAINT_NAME = :name',
    { replacements: { table, name } }
  );
  return rows.length > 0;
}

async function addIndex(queryInterface, table, fields, name, unique = false) {
  const indexes = await queryInterface.showIndex(table);
  if (!indexes.some((index) => index.name === name)) {
    await queryInterface.addIndex(table, fields, { name, unique });
  }
}

async function addForeignKey(queryInterface, table, fields, parent, parentFields, name) {
  if (await hasConstraint(queryInterface, table, name)) return;
  await queryInterface.addConstraint(table, {
    fields,
    type: 'foreign key',
    name,
    references: { table: parent, fields: parentFields },
    onUpdate: 'CASCADE',
    onDelete: 'RESTRICT',
  });
}

module.exports = {
  async up(queryInterface, Sequelize) {
    const existing = await tableNames(queryInterface);
    for (const requiredTable of ['wd_hosts', 'wd_users']) {
      if (!existing.includes(requiredTable)) {
        throw new Error(`Area Management migration requires ${requiredTable}.`);
      }
    }

    const options = { engine: 'InnoDB', charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' };
    if (!existing.includes(areas)) {
      await queryInterface.createTable(
        areas,
        {
          id: { type: Sequelize.BIGINT, autoIncrement: true, primaryKey: true },
          hostId: {
            type: Sequelize.BIGINT,
            allowNull: false,
          },
          name: { type: Sequelize.STRING(150), allowNull: false },
          description: { type: Sequelize.STRING(500), allowNull: true },
          createdBy: {
            type: Sequelize.BIGINT,
            allowNull: false,
          },
          isEnabled: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 1 },
          isDeleted: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 0 },
          createdAt: { type: Sequelize.BIGINT, allowNull: false },
          updatedAt: { type: Sequelize.BIGINT, allowNull: true },
          deletedAt: { type: Sequelize.BIGINT, allowNull: true, defaultValue: null },
        },
        options
      );
    }
    await addIndex(queryInterface, areas, ['hostId', 'id'], 'uq_areas_host_id', true);
    await addIndex(queryInterface, areas, ['hostId'], 'idx_areas_host');
    await addIndex(queryInterface, areas, ['isEnabled'], 'idx_areas_enabled');
    await addIndex(queryInterface, areas, ['isDeleted'], 'idx_areas_deleted');
    await addIndex(queryInterface, areas, ['hostId', 'isEnabled', 'isDeleted'], 'idx_areas_host_status');
    await addIndex(queryInterface, areas, ['hostId', 'name'], 'idx_areas_host_name');
    await addForeignKey(queryInterface, areas, ['hostId'], 'wd_hosts', ['id'], 'fk_areas_host');
    await addForeignKey(queryInterface, areas, ['createdBy'], 'wd_users', ['id'], 'fk_areas_creator');

    if (!existing.includes(polygons)) {
      await queryInterface.createTable(
        polygons,
        {
          id: { type: Sequelize.BIGINT, autoIncrement: true, primaryKey: true },
          hostId: {
            type: Sequelize.BIGINT,
            allowNull: false,
          },
          areaId: { type: Sequelize.BIGINT, allowNull: false },
          coordinates: { type: Sequelize.JSON, allowNull: false },
          sequence: { type: Sequelize.INTEGER, allowNull: false },
          isDeleted: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 0 },
          createdAt: { type: Sequelize.BIGINT, allowNull: false },
          updatedAt: { type: Sequelize.BIGINT, allowNull: true },
          deletedAt: { type: Sequelize.BIGINT, allowNull: true, defaultValue: null },
        },
        options
      );
    }
    await addIndex(queryInterface, polygons, ['hostId'], 'idx_area_polygons_host');
    await addIndex(queryInterface, polygons, ['areaId'], 'idx_area_polygons_area');
    await addIndex(queryInterface, polygons, ['isDeleted'], 'idx_area_polygons_deleted');
    await addIndex(
      queryInterface,
      polygons,
      ['hostId', 'areaId', 'isDeleted', 'sequence'],
      'idx_area_polygons_host_area_active'
    );
    await addForeignKey(queryInterface, polygons, ['hostId'], 'wd_hosts', ['id'], 'fk_area_polygons_host');
    await addForeignKey(
      queryInterface,
      polygons,
      ['hostId', 'areaId'],
      areas,
      ['hostId', 'id'],
      'fk_area_polygons_area'
    );
  },

  async down(queryInterface) {
    const existing = await tableNames(queryInterface);
    for (const table of [polygons, areas]) {
      if (!existing.includes(table)) continue;
      const [rows] = await queryInterface.sequelize.query(`SELECT 1 FROM \`${table}\` LIMIT 1`);
      if (rows.length) {
        throw new Error(`Cannot roll back Area Management migration while ${table} contains records.`);
      }
    }
    if (existing.includes(polygons)) await queryInterface.dropTable(polygons);
    if (existing.includes(areas)) await queryInterface.dropTable(areas);
  },
};

'use strict';

const table = 'wd_areas';

module.exports = {
  async up(queryInterface, Sequelize) {
    const columns = await queryInterface.describeTable(table);
    if (!columns.boundaryType) {
      await queryInterface.addColumn(table, 'boundaryType', {
        type: Sequelize.ENUM('RADIUS', 'POLYGON'),
        allowNull: false,
        defaultValue: 'POLYGON',
      });
    }
    for (const column of ['latitude', 'longitude', 'radiusMeters']) {
      if (!columns[column]) {
        await queryInterface.addColumn(table, column, {
          type: Sequelize.DOUBLE,
          allowNull: true,
          defaultValue: null,
        });
      }
    }
  },

  async down(queryInterface) {
    const columns = await queryInterface.describeTable(table);
    const dataChecks = [
      ...(columns.boundaryType ? ["`boundaryType` = 'RADIUS'"] : []),
      ...['latitude', 'longitude', 'radiusMeters']
        .filter((column) => columns[column])
        .map((column) => `\`${column}\` IS NOT NULL`),
    ];
    if (dataChecks.length) {
      const [rows] = await queryInterface.sequelize.query(
        `SELECT 1 FROM \`wd_areas\` WHERE ${dataChecks.join(' OR ')} LIMIT 1`
      );
      if (rows.length) throw new Error('Cannot remove area radius fields while radius data exists.');
    }
    for (const column of ['radiusMeters', 'longitude', 'latitude', 'boundaryType']) {
      if (columns[column]) await queryInterface.removeColumn(table, column);
    }
  },
};

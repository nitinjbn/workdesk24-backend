'use strict';

const table = 'wd_user_daily_summary';
const column = 'totalCustomersCreated';

module.exports = {
  async up(queryInterface, Sequelize) {
    const columns = await queryInterface.describeTable(table);
    if (!columns[column]) {
      await queryInterface.addColumn(table, column, {
        type: Sequelize.INTEGER.UNSIGNED,
        allowNull: false,
        defaultValue: 0,
      });
    }
  },

  async down(queryInterface) {
    const columns = await queryInterface.describeTable(table);
    if (columns[column]) await queryInterface.removeColumn(table, column);
  },
};

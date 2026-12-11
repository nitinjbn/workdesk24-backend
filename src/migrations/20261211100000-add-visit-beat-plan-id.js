'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('wd_visits', 'beatPlanId', {
      type: Sequelize.BIGINT,
      allowNull: true,
    });
    await queryInterface.addIndex('wd_visits', ['hostId', 'userId', 'checkInTime', 'customerId'], {
      name: 'idx_visits_host_user_checkin_customer',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('wd_visits', 'idx_visits_host_user_checkin_customer');
    await queryInterface.removeColumn('wd_visits', 'beatPlanId');
  },
};

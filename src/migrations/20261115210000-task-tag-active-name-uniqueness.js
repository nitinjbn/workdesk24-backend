'use strict';

const TABLE = 'wd_task_tags';
const OLD_INDEX = 'uq_task_tags_host_name';
const ACTIVE_INDEX = 'uq_task_tags_host_active_name';

module.exports = {
  async up(queryInterface) {
    const schema = await queryInterface.describeTable(TABLE);
    if (!schema.activeName) {
      await queryInterface.sequelize.query(
        `ALTER TABLE ${TABLE} ADD COLUMN activeName VARCHAR(50)
         GENERATED ALWAYS AS (CASE WHEN isDeleted = 0 THEN name ELSE NULL END) STORED`
      );
    }

    const indexes = await queryInterface.showIndex(TABLE);
    if (!indexes.some((index) => index.name === ACTIVE_INDEX)) {
      await queryInterface.addIndex(TABLE, ['hostId', 'activeName'], { name: ACTIVE_INDEX, unique: true });
    }
    if (indexes.some((index) => index.name === OLD_INDEX)) {
      await queryInterface.removeIndex(TABLE, OLD_INDEX);
    }
  },

  async down() {
    throw new Error('Task tag names may have been reused after deletion. Automatic rollback is not supported.');
  },
};

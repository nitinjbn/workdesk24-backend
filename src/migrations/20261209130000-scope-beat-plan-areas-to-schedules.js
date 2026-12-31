'use strict';

const table = 'wd_beat_plan_areas';
const schedules = 'wd_beat_plan_schedules';
const oldIndexName = 'uq_beat_plan_area';
const indexName = 'uq_beat_schedule_area';

module.exports = {
  async up(queryInterface, Sequelize) {
    const [orphans] = await queryInterface.sequelize.query(`
      SELECT a.id FROM wd_beat_plan_areas a
      WHERE NOT EXISTS (
        SELECT 1 FROM wd_beat_plan_schedules s
        WHERE s.hostId = a.hostId AND s.beatPlanId = a.beatPlanId
      ) LIMIT 1
    `);
    if (orphans.length) throw new Error('Cannot migrate Beat Plan areas without an associated schedule.');

    const columns = await queryInterface.describeTable(table);
    if (!columns.scheduleId) {
      await queryInterface.addColumn(table, 'scheduleId', { type: Sequelize.BIGINT, allowNull: true });
    }

    const indexes = await queryInterface.showIndex(table);
    const backfillRequired = !columns.scheduleId || columns.scheduleId.allowNull !== false;
    if (!indexes.some((index) => index.name === indexName)) {
      await queryInterface.addIndex(table, ['hostId', 'beatPlanId', 'scheduleId', 'areaId'],
        { name: indexName, unique: true });
    }
    if (indexes.some((index) => index.name === oldIndexName)) {
      await queryInterface.removeIndex(table, oldIndexName);
    }

    if (backfillRequired) {
      await queryInterface.sequelize.query(`
      UPDATE wd_beat_plan_areas a
      INNER JOIN (
        SELECT hostId, beatPlanId, MIN(id) AS scheduleId
        FROM wd_beat_plan_schedules GROUP BY hostId, beatPlanId
      ) firstSchedule ON firstSchedule.hostId = a.hostId AND firstSchedule.beatPlanId = a.beatPlanId
      SET a.scheduleId = firstSchedule.scheduleId
      WHERE a.scheduleId IS NULL
    `);
      await queryInterface.sequelize.query(`
      INSERT INTO wd_beat_plan_areas
        (hostId, beatPlanId, scheduleId, areaId, isDeleted, createdAt, updatedAt, deletedAt)
      SELECT source.hostId, source.beatPlanId, target.id, source.areaId,
        source.isDeleted, source.createdAt, source.updatedAt, source.deletedAt
      FROM wd_beat_plan_areas source
      INNER JOIN (
        SELECT hostId, beatPlanId, MIN(id) AS scheduleId
        FROM wd_beat_plan_schedules GROUP BY hostId, beatPlanId
      ) firstSchedule ON firstSchedule.hostId = source.hostId
        AND firstSchedule.beatPlanId = source.beatPlanId AND firstSchedule.scheduleId = source.scheduleId
      INNER JOIN wd_beat_plan_schedules target
        ON target.hostId = source.hostId AND target.beatPlanId = source.beatPlanId
      LEFT JOIN wd_beat_plan_areas existing
        ON existing.hostId = source.hostId AND existing.beatPlanId = source.beatPlanId
        AND existing.scheduleId = target.id AND existing.areaId = source.areaId
      WHERE existing.id IS NULL
    `);
      await queryInterface.changeColumn(table, 'scheduleId', { type: Sequelize.BIGINT, allowNull: false });
    }
    const [constraints] = await queryInterface.sequelize.query(
      'SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS ' +
      'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND CONSTRAINT_NAME = :name',
      { replacements: { table, name: 'fk_beat_area_schedule' } }
    );
    if (!constraints.length) {
      await queryInterface.addConstraint(table, {
        fields: ['hostId', 'beatPlanId', 'scheduleId'], type: 'foreign key', name: 'fk_beat_area_schedule',
        references: { table: schedules, fields: ['hostId', 'beatPlanId', 'id'] },
        onUpdate: 'RESTRICT', onDelete: 'RESTRICT',
      });
    }
  },

  async down() {
    throw new Error('Cannot automatically revert schedule-specific Beat Plan areas without losing associations.');
  },
};

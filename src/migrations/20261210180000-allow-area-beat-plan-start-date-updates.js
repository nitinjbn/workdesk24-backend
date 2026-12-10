'use strict';

const triggerName = 'trg_beat_schedule_anchor_update';
const table = 'wd_beat_plan_schedules';
const immutableGuard = "BEGIN IF NEW.startDate <> OLD.startDate THEN " +
  "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Beat Plan schedule startDate is immutable'; END IF; END";
const areaGuard = "BEGIN IF NEW.startDate <> OLD.startDate AND NOT EXISTS (" +
  "SELECT 1 FROM wd_beat_plans WHERE id = NEW.beatPlanId AND hostId = NEW.hostId " +
  "AND selectionType = 'AREA') THEN " +
  "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Beat Plan schedule startDate is immutable for CUSTOMER plans'; END IF; END";

async function replaceGuard(queryInterface, expected, replacement) {
  const [rows] = await queryInterface.sequelize.query(
    'SELECT EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT ' +
      'FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = :name',
    { replacements: { name: triggerName } }
  );
  if (rows.length !== 1 || rows[0].EVENT_OBJECT_TABLE !== table ||
      rows[0].ACTION_TIMING !== 'BEFORE' || rows[0].EVENT_MANIPULATION !== 'UPDATE') {
    throw new Error(`Expected ${triggerName} to be a BEFORE UPDATE trigger on ${table}.`);
  }
  const body = rows[0].ACTION_STATEMENT.replace(/\s+/g, ' ').trim();
  if (body === replacement) return;
  if (body !== expected) throw new Error(`Existing trigger ${triggerName} does not match the expected guard.`);
  await queryInterface.sequelize.query(`DROP TRIGGER \`${triggerName}\``);
  await queryInterface.sequelize.query(
    `CREATE TRIGGER \`${triggerName}\` BEFORE UPDATE ON \`${table}\` FOR EACH ROW ${replacement}`
  );
}

module.exports = {
  async up(queryInterface) {
    await replaceGuard(queryInterface, immutableGuard, areaGuard);
  },

  async down(queryInterface) {
    await replaceGuard(queryInterface, areaGuard, immutableGuard);
  },
};

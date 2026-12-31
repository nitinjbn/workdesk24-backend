'use strict';

const visits = 'wd_customer_visit_plans';
const history = 'wd_customer_visit_plan_history';
const plans = 'wd_beat_plans';
const schedules = 'wd_beat_plan_schedules';
const revisions = 'wd_beat_plan_schedule_revisions';
const oldEvents = [
  'VISIT_SCHEDULED', 'VISIT_RESCHEDULED', 'VISIT_CHECKED_IN', 'VISIT_COMPLETED', 'VISIT_CANCELLED',
];
const newEvents = [...oldEvents, 'VISIT_BEAT_RECONCILED'];
const visitGuard = "BEGIN IF (NEW.beatPlanId IS NULL) <> (NEW.beatPlanOccurrenceId IS NULL) OR " +
  "(NEW.beatPlanId IS NULL AND NEW.createdBy IS NULL) THEN " +
  "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid Visit Plan creator or Beat references'; END IF; END";
const revisionGuard = "BEGIN IF NEW.isInitial IS NULL AND NEW.createdBy IS NULL THEN " +
  "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Non-initial revision requires a creator'; END IF; END";
const anchorGuard = "BEGIN IF NEW.startDate <> OLD.startDate THEN " +
  "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Beat Plan schedule startDate is immutable'; END IF; END";
const initialRevision = `BEGIN INSERT INTO \`${revisions}\` ` +
  '(hostId, beatPlanId, scheduleId, effectiveDate, recurrenceType, dayOfWeek, intervalDays, ' +
  'endDate, scheduledTime, createdBy, isInitial, createdAt) ' +
  'VALUES (NEW.hostId, NEW.beatPlanId, NEW.id, NEW.startDate, NEW.recurrenceType, NEW.dayOfWeek, ' +
  'NEW.intervalDays, NEW.endDate, NEW.scheduledTime, NULL, 1, NEW.createdAt); END';
const triggers = [
  ['trg_visit_creator_insert', visits, 'BEFORE', 'INSERT', visitGuard],
  ['trg_visit_creator_update', visits, 'BEFORE', 'UPDATE', visitGuard],
  ['trg_beat_revision_creator_insert', revisions, 'BEFORE', 'INSERT', revisionGuard],
  ['trg_beat_revision_creator_update', revisions, 'BEFORE', 'UPDATE', revisionGuard],
  ['trg_beat_schedule_initial_revision', schedules, 'AFTER', 'INSERT', initialRevision],
  ['trg_beat_schedule_anchor_update', schedules, 'BEFORE', 'UPDATE', anchorGuard],
];

async function triggerExists(queryInterface, [name, table, timing, event, body]) {
  const [rows] = await queryInterface.sequelize.query(
    'SELECT EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT ' +
    'FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = :name',
    { replacements: { name } }
  );
  if (!rows.length) return false;
  const row = rows[0];
  if (row.EVENT_OBJECT_TABLE !== table || row.ACTION_TIMING !== timing ||
      row.EVENT_MANIPULATION !== event ||
      row.ACTION_STATEMENT.replace(/\s+/g, ' ').trim() !== body) {
    throw new Error(`Existing trigger ${name} does not match the Beat Plan prerequisite guard.`);
  }
  return true;
}

async function ensureTrigger(queryInterface, trigger) {
  if (!await triggerExists(queryInterface, trigger)) {
    const [name, table, timing, event, body] = trigger;
    await queryInterface.sequelize.query(
      `CREATE TRIGGER \`${name}\` ${timing} ${event} ON \`${table}\` FOR EACH ROW ${body}`
    );
  }
}

async function creatorForeignKey(queryInterface) {
  const [rows] = await queryInterface.sequelize.query(
    'SELECT k.CONSTRAINT_NAME, r.UPDATE_RULE, r.DELETE_RULE FROM information_schema.KEY_COLUMN_USAGE k ' +
    'JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA ' +
    'AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME ' +
    'WHERE k.TABLE_SCHEMA = DATABASE() AND k.TABLE_NAME = :table AND k.COLUMN_NAME = :column ' +
    'AND k.REFERENCED_TABLE_NAME = :parent AND k.REFERENCED_COLUMN_NAME = :parentColumn ' +
    'AND (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE parts ' +
    'WHERE parts.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND parts.TABLE_NAME = k.TABLE_NAME ' +
    'AND parts.CONSTRAINT_NAME = k.CONSTRAINT_NAME) = 1',
    { replacements: { table: visits, column: 'createdBy', parent: 'wd_users', parentColumn: 'id' } }
  );
  if (rows.length !== 1 || rows[0].UPDATE_RULE !== 'CASCADE' ||
      !['RESTRICT', 'NO ACTION'].includes(rows[0].DELETE_RULE)) {
    throw new Error('Visit Plan creator requires the existing CASCADE/RESTRICT user foreign key.');
  }
  return rows[0];
}

async function eventType(queryInterface) {
  const [rows] = await queryInterface.sequelize.query(
    'SELECT COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS ' +
    'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND COLUMN_NAME = :column',
    { replacements: { table: history, column: 'eventType' } }
  );
  if (!rows.length || rows[0].IS_NULLABLE !== 'NO' || rows[0].COLUMN_DEFAULT !== null) {
    throw new Error('Unexpected Visit Plan history eventType column definition.');
  }
  return rows[0].COLUMN_TYPE.toLowerCase();
}

function enumType(events) {
  return `enum(${events.map((event) => `'${event.toLowerCase()}'`).join(',')})`;
}

async function setEventType(queryInterface, events) {
  const values = events.map((event) => `'${event}'`).join(', ');
  await queryInterface.sequelize.query(
    `ALTER TABLE \`${history}\` MODIFY COLUMN \`eventType\` ENUM(${values}) NOT NULL`
  );
}

module.exports = {
  async up(queryInterface) {
    const tables = await queryInterface.showAllTables();
    if (tables.some((table) => (typeof table === 'string' ? table : table.tableName) === revisions)) {
      throw new Error('Beat Plan schedule revision table already exists; inspect the schema before retrying.');
    }
    const foreignKey = await creatorForeignKey(queryInterface);
    const visitColumns = await queryInterface.describeTable(visits);
    if (!visitColumns.beatPlanId || !visitColumns.beatPlanOccurrenceId ||
        !visitColumns.createdBy || String(visitColumns.createdBy.type).toUpperCase().replace(/\(\d+\)/g, '') !== 'BIGINT') {
      throw new Error('Expected Phase 1 Visit Plan references and signed BIGINT creator.');
    }
    const eventColumn = await eventType(queryInterface);
    if (![enumType(oldEvents), enumType(newEvents)].includes(eventColumn)) {
      throw new Error('Unexpected Visit Plan history event types.');
    }
    for (const trigger of triggers) await triggerExists(queryInterface, trigger);

    await ensureTrigger(queryInterface, triggers[0]);
    await ensureTrigger(queryInterface, triggers[1]);
    if (!visitColumns.createdBy.allowNull) {
      await queryInterface.sequelize.query(`ALTER TABLE \`${visits}\` MODIFY COLUMN \`createdBy\` BIGINT NULL`);
    }
    const afterForeignKey = await creatorForeignKey(queryInterface);
    if (JSON.stringify(foreignKey) !== JSON.stringify(afterForeignKey)) {
      throw new Error('Visit Plan creator foreign key changed during migration.');
    }

    const planColumns = await queryInterface.describeTable(plans);
    if (!planColumns.generationNotBefore) {
      await queryInterface.sequelize.query(`ALTER TABLE \`${plans}\` ADD COLUMN \`generationNotBefore\` BIGINT NULL`);
    }
    if (eventColumn === enumType(oldEvents)) await setEventType(queryInterface, newEvents);

    await queryInterface.sequelize.query(`CREATE TABLE \`${revisions}\` (
      \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      \`hostId\` BIGINT NOT NULL,
      \`beatPlanId\` BIGINT NOT NULL,
      \`scheduleId\` BIGINT NOT NULL,
      \`effectiveDate\` BIGINT NOT NULL,
      \`recurrenceType\` ENUM('WEEKLY', 'INTERVAL') NOT NULL,
      \`dayOfWeek\` TINYINT NULL,
      \`intervalDays\` INT NULL,
      \`endDate\` BIGINT NULL,
      \`scheduledTime\` VARCHAR(5) NULL,
      \`createdBy\` BIGINT NULL,
      \`isInitial\` TINYINT NULL,
      \`createdAt\` BIGINT NOT NULL,
      \`updatedAt\` BIGINT NULL,
      \`isDeleted\` TINYINT NOT NULL DEFAULT 0,
      \`deletedAt\` BIGINT NULL,
      UNIQUE KEY \`uq_beat_revision_initial\` (\`scheduleId\`, \`isInitial\`),
      KEY \`idx_beat_revision_effective\` (\`hostId\`, \`beatPlanId\`, \`scheduleId\`, \`effectiveDate\`, \`id\`),
      CONSTRAINT \`fk_beat_revision_host\` FOREIGN KEY (\`hostId\`) REFERENCES \`wd_hosts\` (\`id\`) ON UPDATE CASCADE ON DELETE RESTRICT,
      CONSTRAINT \`fk_beat_revision_creator\` FOREIGN KEY (\`createdBy\`) REFERENCES \`wd_users\` (\`id\`) ON UPDATE CASCADE ON DELETE RESTRICT,
      CONSTRAINT \`fk_beat_revision_schedule\` FOREIGN KEY (\`hostId\`, \`beatPlanId\`, \`scheduleId\`)
        REFERENCES \`${schedules}\` (\`hostId\`, \`beatPlanId\`, \`id\`) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT \`chk_beat_revision_initial\` CHECK (\`isInitial\` IS NULL OR \`isInitial\` = 1),
      CONSTRAINT \`chk_beat_revision_recurrence\` CHECK (
        (\`recurrenceType\` = 'WEEKLY' AND \`dayOfWeek\` IS NOT NULL AND \`dayOfWeek\` BETWEEN 1 AND 7 AND \`intervalDays\` IS NULL)
        OR (\`recurrenceType\` = 'INTERVAL' AND \`intervalDays\` IS NOT NULL AND \`intervalDays\` > 0 AND \`dayOfWeek\` IS NULL))
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await ensureTrigger(queryInterface, triggers[2]);
    await ensureTrigger(queryInterface, triggers[3]);
    await ensureTrigger(queryInterface, triggers[4]);
    await ensureTrigger(queryInterface, triggers[5]);
    await queryInterface.sequelize.query(
      `INSERT INTO \`${revisions}\` ` +
      '(hostId, beatPlanId, scheduleId, effectiveDate, recurrenceType, dayOfWeek, intervalDays, endDate, ' +
      'scheduledTime, createdBy, isInitial, createdAt) ' +
      `SELECT s.hostId, s.beatPlanId, s.id, s.startDate, s.recurrenceType, s.dayOfWeek, s.intervalDays, ` +
      `s.endDate, s.scheduledTime, NULL, 1, s.createdAt FROM \`${schedules}\` s ` +
      `WHERE NOT EXISTS (SELECT 1 FROM \`${revisions}\` r WHERE r.scheduleId = s.id AND r.isInitial = 1)`
    );
  },

  async down(queryInterface) {
    for (const trigger of triggers) await triggerExists(queryInterface, trigger);
    const [nullCreators] = await queryInterface.sequelize.query(`SELECT 1 FROM \`${visits}\` WHERE createdBy IS NULL LIMIT 1`);
    if (nullCreators.length) throw new Error('Cannot roll back while Visit Plans have no creator.');
    const [reconciled] = await queryInterface.sequelize.query(
      `SELECT 1 FROM \`${history}\` WHERE eventType = 'VISIT_BEAT_RECONCILED' LIMIT 1`
    );
    if (reconciled.length) throw new Error('Cannot roll back while Beat reconciliation history exists.');
    const planColumns = await queryInterface.describeTable(plans);
    if (planColumns.generationNotBefore) {
      const [floors] = await queryInterface.sequelize.query(`SELECT 1 FROM \`${plans}\` WHERE generationNotBefore IS NOT NULL LIMIT 1`);
      if (floors.length) throw new Error('Cannot roll back while generation effective dates exist.');
    }
    const tables = await queryInterface.showAllTables();
    if (tables.some((table) => (typeof table === 'string' ? table : table.tableName) === revisions)) {
      const [rows] = await queryInterface.sequelize.query(`SELECT 1 FROM \`${revisions}\` LIMIT 1`);
      if (rows.length) throw new Error('Cannot roll back while schedule revisions exist.');
    }
    const column = await eventType(queryInterface);
    if (![enumType(oldEvents), enumType(newEvents)].includes(column)) throw new Error('Unexpected Visit Plan history event types.');
    await creatorForeignKey(queryInterface);
    if ((await queryInterface.describeTable(visits)).createdBy.allowNull) {
      await queryInterface.sequelize.query(`ALTER TABLE \`${visits}\` MODIFY COLUMN \`createdBy\` BIGINT NOT NULL`);
    }
    if (column === enumType(newEvents)) await setEventType(queryInterface, oldEvents);
    for (const trigger of [...triggers].reverse()) {
      if (await triggerExists(queryInterface, trigger)) {
        await queryInterface.sequelize.query(`DROP TRIGGER \`${trigger[0]}\``);
      }
    }
    if (planColumns.generationNotBefore) {
      await queryInterface.sequelize.query(`ALTER TABLE \`${plans}\` DROP COLUMN \`generationNotBefore\``);
    }
    await queryInterface.sequelize.query(`DROP TABLE IF EXISTS \`${revisions}\``);
  },
};

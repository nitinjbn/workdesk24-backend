'use strict';

const plans = 'wd_beat_plans';
const schedules = 'wd_beat_plan_schedules';
const customers = 'wd_beat_plan_customers';
const occurrences = 'wd_beat_plan_occurrences';
const visits = 'wd_customer_visit_plans';
const history = 'wd_customer_visit_plan_history';
const newTables = [plans, schedules, customers, occurrences];
const actorTriggerBody = "BEGIN IF NEW.actorType IS NULL OR " +
  "(NEW.actorType = 'USER' AND NEW.performedBy IS NULL) OR " +
  "(NEW.actorType = 'SYSTEM' AND NEW.performedBy IS NOT NULL) OR " +
  "NEW.actorType NOT IN ('USER', 'SYSTEM') THEN " +
  "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid Visit Plan history actor'; END IF; END";
const actorTriggers = [
  ['trg_visit_history_actor_insert', 'INSERT'],
  ['trg_visit_history_actor_update', 'UPDATE'],
];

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
  const childColumns = await queryInterface.describeTable(table);
  const parentColumns = await queryInterface.describeTable(parent);
  for (let index = 0; index < fields.length; index += 1) {
    const childType = String(childColumns[fields[index]]?.type || '').toUpperCase().replace(/\(\d+\)/g, '');
    const parentType = String(parentColumns[parentFields[index]]?.type || '').toUpperCase().replace(/\(\d+\)/g, '');
    if (!childType || childType !== parentType) {
      throw new Error(`Incompatible foreign key types: ${table}.${fields[index]} and ${parent}.${parentFields[index]}`);
    }
  }
  const indexes = await queryInterface.showIndex(parent);
  const hasUniqueKey = indexes.some((index) => index.unique &&
    index.fields.length === parentFields.length &&
    index.fields.every((field, position) => field.attribute === parentFields[position]));
  if (!hasUniqueKey) {
    throw new Error(`Missing unique parent index for ${parent}(${parentFields.join(', ')})`);
  }
  await queryInterface.addConstraint(table, {
    fields, type: 'foreign key', name,
    references: { table: parent, fields: parentFields },
    onUpdate: 'RESTRICT', onDelete: 'RESTRICT',
  });
}

async function supportsChecks(queryInterface) {
  const [rows] = await queryInterface.sequelize.query('SELECT VERSION() AS version');
  const version = String(rows[0].version);
  const match = /mariadb/i.test(version)
    ? version.match(/(\d+)\.(\d+)\.(\d+)(?=[^0-9]*mariadb)/i)
    : version.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) throw new Error(`Cannot determine MySQL version: ${version}`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (/mariadb/i.test(version)) return major > 10 || (major === 10 && (minor > 2 || (minor === 2 && patch >= 1)));
  return major > 8 || (major === 8 && (minor > 0 || patch >= 16));
}

async function addCheck(queryInterface, table, name, expression) {
  if (!await hasConstraint(queryInterface, table, name)) {
    await queryInterface.sequelize.query(`ALTER TABLE \`${table}\` ADD CONSTRAINT \`${name}\` CHECK (${expression})`);
  }
}

async function removeConstraint(queryInterface, table, name, type) {
  if (await hasConstraint(queryInterface, table, name)) {
    await queryInterface.sequelize.query(`ALTER TABLE \`${table}\` DROP ${type} \`${name}\``);
  }
}

async function actorTriggerExists(queryInterface, name, event) {
  const [rows] = await queryInterface.sequelize.query(
    'SELECT EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT ' +
    'FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = :name',
    { replacements: { name } }
  );
  if (!rows.length) return false;
  const trigger = rows[0];
  if (trigger.EVENT_OBJECT_TABLE !== history || trigger.ACTION_TIMING !== 'BEFORE' ||
      trigger.EVENT_MANIPULATION !== event ||
      trigger.ACTION_STATEMENT.replace(/\s+/g, ' ').trim() !== actorTriggerBody) {
    throw new Error(`Existing trigger ${name} does not match the Visit Plan history actor guard.`);
  }
  return true;
}

async function ensureActorTriggers(queryInterface) {
  for (const [name, event] of actorTriggers) {
    if (!await actorTriggerExists(queryInterface, name, event)) {
      await queryInterface.sequelize.query(
        `CREATE TRIGGER \`${name}\` BEFORE ${event} ON \`${history}\` FOR EACH ROW ${actorTriggerBody}`
      );
    }
  }
}

async function legacyParentSupportsTenantKey(queryInterface, table) {
  const columns = await queryInterface.describeTable(table);
  const normalize = (column) => String(column?.type || '').toUpperCase().replace(/\(\d+\)/g, '');
  if (normalize(columns.id) !== 'BIGINT' || normalize(columns.hostId) !== 'BIGINT') return false;
  const indexes = await queryInterface.showIndex(table);
  return indexes.some((index) => index.unique && index.fields.length === 2 &&
    index.fields[0].attribute === 'hostId' && index.fields[1].attribute === 'id');
}

async function validateLegacySchema(queryInterface) {
  for (const [table, fields] of [
    ['wd_hosts', ['id']],
    ['wd_users', ['id']],
    ['wd_customers', ['id']],
    [visits, ['hostId']],
    [history, ['performedBy']],
  ]) {
    const columns = await queryInterface.describeTable(table);
    for (const field of fields) {
      const type = String(columns[field]?.type || '').toUpperCase().replace(/\(\d+\)/g, '');
      if (type !== 'BIGINT') throw new Error(`Expected signed BIGINT at ${table}.${field}; found ${type || 'missing column'}`);
    }
    if (fields[0] === 'id') {
      const indexes = await queryInterface.showIndex(table);
      if (!indexes.some((index) => index.unique && index.fields.length === 1 && index.fields[0].attribute === 'id')) {
        throw new Error(`Missing unique id index on ${table}`);
      }
    }
  }
  const historyColumns = await queryInterface.describeTable(history);
  const [userForeignKeys] = await queryInterface.sequelize.query(
    'SELECT k.CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE k ' +
      'JOIN information_schema.REFERENTIAL_CONSTRAINTS r ' +
      'ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME ' +
      'AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME ' +
      'WHERE k.TABLE_SCHEMA = DATABASE() AND k.TABLE_NAME = :table AND k.COLUMN_NAME = :column ' +
      'AND k.REFERENCED_TABLE_NAME = :parent AND k.REFERENCED_COLUMN_NAME = :parentColumn ' +
      "AND r.DELETE_RULE IN ('RESTRICT', 'NO ACTION') AND r.UPDATE_RULE IN ('CASCADE', 'RESTRICT', 'NO ACTION') " +
      'AND (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE parts ' +
      'WHERE parts.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND parts.TABLE_NAME = k.TABLE_NAME ' +
      'AND parts.CONSTRAINT_NAME = k.CONSTRAINT_NAME) = 1',
    { replacements: { table: history, column: 'performedBy', parent: 'wd_users', parentColumn: 'id' } }
  );
  if (!userForeignKeys.length) {
    throw new Error('Visit Plan history requires a non-nullifying performedBy foreign key to wd_users(id), with restricted deletion.');
  }
  if (!historyColumns.actorType) {
    const [rows] = await queryInterface.sequelize.query(
      `SELECT 1 FROM \`${history}\` WHERE \`performedBy\` IS NULL LIMIT 1`
    );
    if (rows.length) throw new Error('Legacy Visit Plan history contains rows without a user; migration cannot assign their actor type.');
  }
}

module.exports = {
  async up(queryInterface, Sequelize) {
    await validateLegacySchema(queryInterface);
    const existing = await tableNames(queryInterface);
    const options = { engine: 'InnoDB', charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' };
    const foreignKey = (model) => ({
      type: Sequelize.BIGINT, allowNull: false,
      references: { model, key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT',
    });
    const common = () => ({
      id: { type: Sequelize.BIGINT, autoIncrement: true, primaryKey: true },
      hostId: foreignKey('wd_hosts'),
      createdAt: { type: Sequelize.BIGINT, allowNull: false },
      updatedAt: { type: Sequelize.BIGINT, allowNull: true },
      isDeleted: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 0 },
      deletedAt: { type: Sequelize.BIGINT, allowNull: true, defaultValue: null },
    });
    const userTenantKey = await legacyParentSupportsTenantKey(queryInterface, 'wd_users');
    const customerTenantKey = await legacyParentSupportsTenantKey(queryInterface, 'wd_customers');
    const checksSupported = await supportsChecks(queryInterface);

    if (!existing.includes(plans)) {
      await queryInterface.createTable(plans, {
        ...common(),
        name: { type: Sequelize.STRING(100), allowNull: false },
        assignedUserId: foreignKey('wd_users'),
        createdBy: foreignKey('wd_users'),
        timeZone: { type: Sequelize.STRING(100), allowNull: false },
        status: { type: Sequelize.ENUM('ACTIVE', 'PAUSED', 'CANCELLED'), allowNull: false, defaultValue: 'ACTIVE' },
        isEnabled: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 1 },
      }, options);
    }
    await addIndex(queryInterface, plans, ['hostId', 'id'], 'uq_beat_plans_host_id', true);
    await addIndex(queryInterface, plans, ['hostId', 'status', 'isEnabled', 'isDeleted'], 'idx_beat_plans_host_status');
    await addIndex(queryInterface, plans, ['hostId', 'assignedUserId'], 'idx_beat_plans_host_assignee');

    if (!existing.includes(schedules)) {
      await queryInterface.createTable(schedules, {
        ...common(),
        beatPlanId: { type: Sequelize.BIGINT, allowNull: false },
        recurrenceType: { type: Sequelize.ENUM('WEEKLY', 'INTERVAL'), allowNull: false },
        dayOfWeek: { type: Sequelize.TINYINT, allowNull: true },
        intervalDays: { type: Sequelize.INTEGER, allowNull: true },
        startDate: { type: Sequelize.BIGINT, allowNull: false },
        endDate: { type: Sequelize.BIGINT, allowNull: true },
        scheduledTime: { type: Sequelize.STRING(5), allowNull: true },
        generationCursor: { type: Sequelize.BIGINT, allowNull: true },
        isEnabled: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 1 },
      }, options);
    }
    await addIndex(queryInterface, schedules, ['hostId', 'beatPlanId', 'id'], 'uq_beat_schedules_host_plan_id', true);
    await addIndex(queryInterface, schedules, ['hostId', 'beatPlanId', 'isEnabled', 'isDeleted'], 'idx_beat_schedules_host_status');
    await addForeignKey(queryInterface, schedules, ['hostId', 'beatPlanId'], plans, ['hostId', 'id'], 'fk_beat_schedule_plan');

    if (!existing.includes(customers)) {
      await queryInterface.createTable(customers, {
        ...common(),
        beatPlanId: { type: Sequelize.BIGINT, allowNull: false },
        scheduleId: { type: Sequelize.BIGINT, allowNull: false },
        customerId: foreignKey('wd_customers'),
        isEnabled: { type: Sequelize.TINYINT, allowNull: false, defaultValue: 1 },
      }, options);
    }
    await addIndex(queryInterface, customers, ['hostId', 'beatPlanId', 'customerId', 'isEnabled', 'isDeleted'], 'idx_beat_customers_plan_customer');
    await addIndex(queryInterface, customers, ['hostId', 'beatPlanId', 'scheduleId', 'isEnabled', 'isDeleted'], 'idx_beat_customers_schedule');
    await addForeignKey(queryInterface, customers, ['hostId', 'beatPlanId', 'scheduleId'], schedules,
      ['hostId', 'beatPlanId', 'id'], 'fk_beat_customer_schedule');

    if (!existing.includes(occurrences)) {
      await queryInterface.createTable(occurrences, {
        ...common(),
        beatPlanId: { type: Sequelize.BIGINT, allowNull: false },
        scheduleId: { type: Sequelize.BIGINT, allowNull: false },
        occurrenceDate: { type: Sequelize.BIGINT, allowNull: false },
        generationOutcome: { type: Sequelize.ENUM('GENERATED', 'SKIPPED'), allowNull: false },
        skipReason: { type: Sequelize.STRING(255), allowNull: true },
      }, options);
    }
    await addIndex(queryInterface, occurrences, ['scheduleId', 'occurrenceDate'], 'uq_beat_occurrence_cycle', true);
    await addIndex(queryInterface, occurrences, ['hostId', 'beatPlanId', 'id'], 'uq_beat_occurrence_host_plan_id', true);
    await addIndex(queryInterface, occurrences, ['hostId', 'beatPlanId', 'generationOutcome', 'occurrenceDate'], 'idx_beat_occurrence_host_status');
    await addForeignKey(queryInterface, occurrences, ['hostId', 'beatPlanId', 'scheduleId'], schedules,
      ['hostId', 'beatPlanId', 'id'], 'fk_beat_occurrence_schedule');

    if (userTenantKey) {
      await addForeignKey(queryInterface, plans, ['hostId', 'assignedUserId'], 'wd_users', ['hostId', 'id'], 'fk_beat_plan_host_assignee');
      await addForeignKey(queryInterface, plans, ['hostId', 'createdBy'], 'wd_users', ['hostId', 'id'], 'fk_beat_plan_host_creator');
    } else {
      console.warn('Beat Plan: wd_users has no compatible unique (hostId, id) key; user tenant ownership must be validated by services.');
    }
    if (customerTenantKey) {
      await addForeignKey(queryInterface, customers, ['hostId', 'customerId'], 'wd_customers', ['hostId', 'id'], 'fk_beat_customer_host_customer');
    } else {
      console.warn('Beat Plan: wd_customers has no compatible unique (hostId, id) key; customer tenant ownership must be validated by services.');
    }

    const visitColumns = await queryInterface.describeTable(visits);
    if (!visitColumns.beatPlanId) {
      await queryInterface.addColumn(visits, 'beatPlanId', { type: Sequelize.BIGINT, allowNull: true });
    }
    if (!visitColumns.beatPlanOccurrenceId) {
      await queryInterface.addColumn(visits, 'beatPlanOccurrenceId', { type: Sequelize.BIGINT, allowNull: true });
    }
    await addIndex(queryInterface, visits, ['beatPlanOccurrenceId', 'customerId'], 'uq_visit_beat_occurrence_customer', true);
    await addIndex(queryInterface, visits, ['hostId', 'beatPlanId', 'beatPlanOccurrenceId'], 'idx_visit_beat_plan');
    await addForeignKey(queryInterface, visits, ['hostId', 'beatPlanId', 'beatPlanOccurrenceId'], occurrences,
      ['hostId', 'beatPlanId', 'id'], 'fk_visit_beat_occurrence');

    const historyColumns = await queryInterface.describeTable(history);
    if (!historyColumns.actorType) {
      await queryInterface.addColumn(history, 'actorType', {
        type: Sequelize.ENUM('USER', 'SYSTEM'), allowNull: false, defaultValue: 'USER',
      });
    }
    await ensureActorTriggers(queryInterface);
    const [invalidActors] = await queryInterface.sequelize.query(
      `SELECT 1 FROM \`${history}\` WHERE \`actorType\` IS NULL OR ` +
      "(`actorType` = 'USER' AND `performedBy` IS NULL) OR " +
      "(`actorType` = 'SYSTEM' AND `performedBy` IS NOT NULL) OR " +
      "`actorType` NOT IN ('USER', 'SYSTEM') LIMIT 1"
    );
    if (invalidActors.length) throw new Error('Visit Plan history contains inconsistent actor attribution.');
    if (!historyColumns.performedBy.allowNull) {
      await queryInterface.changeColumn(history, 'performedBy', { type: Sequelize.BIGINT, allowNull: true });
    }
    if (checksSupported) {
      await addCheck(queryInterface, visits, 'chk_visit_beat_refs',
        '(`beatPlanId` IS NULL AND `beatPlanOccurrenceId` IS NULL) OR ' +
        '(`beatPlanId` IS NOT NULL AND `beatPlanOccurrenceId` IS NOT NULL)');
      await addCheck(queryInterface, schedules, 'chk_beat_recurrence',
        "(`recurrenceType` = 'WEEKLY' AND `dayOfWeek` IS NOT NULL AND `dayOfWeek` BETWEEN 1 AND 7 AND `intervalDays` IS NULL) OR " +
        "(`recurrenceType` = 'INTERVAL' AND `intervalDays` IS NOT NULL AND `intervalDays` > 0 AND `dayOfWeek` IS NULL)");
    } else {
      console.warn('Beat Plan: this database version does not enforce CHECK constraints; validate recurrence and paired references in services.');
    }
  },

  async down(queryInterface, Sequelize) {
    const existing = await tableNames(queryInterface);
    for (const [name, event] of actorTriggers) {
      await actorTriggerExists(queryInterface, name, event);
    }
    for (const table of newTables.filter((name) => existing.includes(name))) {
      const [rows] = await queryInterface.sequelize.query(`SELECT 1 FROM \`${table}\` LIMIT 1`);
      if (rows.length) throw new Error(`Cannot roll back Beat Plan schema while ${table} contains records.`);
    }
    const visitColumns = await queryInterface.describeTable(visits);
    if (visitColumns.beatPlanId || visitColumns.beatPlanOccurrenceId) {
      const conditions = ['beatPlanId', 'beatPlanOccurrenceId']
        .filter((name) => visitColumns[name]).map((name) => `\`${name}\` IS NOT NULL`);
      const [rows] = await queryInterface.sequelize.query(`SELECT 1 FROM \`${visits}\` WHERE ${conditions.join(' OR ')} LIMIT 1`);
      if (rows.length) throw new Error('Cannot roll back Beat Plan schema while visits reference Beat Plans.');
    }
    const historyColumns = await queryInterface.describeTable(history);
    if (historyColumns.actorType) {
      const [rows] = await queryInterface.sequelize.query(
        `SELECT 1 FROM \`${history}\` WHERE \`actorType\` = 'SYSTEM' OR \`performedBy\` IS NULL LIMIT 1`
      );
      if (rows.length) throw new Error('Cannot roll back Beat Plan schema while system history exists.');
    }

    const visitIndexes = await queryInterface.showIndex(visits);
    if (visitIndexes.some((index) => index.name === 'idx_visit_beat_plan') &&
        !visitIndexes.some((index) => index.name !== 'idx_visit_beat_plan' &&
          index.fields[0]?.attribute === 'hostId' &&
          !index.fields.some((field) => ['beatPlanId', 'beatPlanOccurrenceId'].includes(field.attribute)))) {
      const foreignKeys = await queryInterface.getForeignKeyReferencesForTable(visits);
      if (foreignKeys.some((key) => key.columnName === 'hostId' && key.constraintName !== 'fk_visit_beat_occurrence')) {
        // MySQL may have replaced the legacy FK's implicit hostId index with the Beat index.
        await queryInterface.sequelize.query(`ALTER TABLE \`${visits}\` ADD INDEX (\`hostId\`)`);
      }
    }
    await removeConstraint(queryInterface, visits, 'chk_visit_beat_refs', 'CHECK');
    await removeConstraint(queryInterface, visits, 'fk_visit_beat_occurrence', 'FOREIGN KEY');
    for (const name of ['uq_visit_beat_occurrence_customer', 'idx_visit_beat_plan']) {
      if (visitIndexes.some((index) => index.name === name)) await queryInterface.removeIndex(visits, name);
    }
    if (visitColumns.beatPlanOccurrenceId) await queryInterface.removeColumn(visits, 'beatPlanOccurrenceId');
    if (visitColumns.beatPlanId) await queryInterface.removeColumn(visits, 'beatPlanId');
    await removeConstraint(queryInterface, history, 'chk_visit_history_actor', 'CHECK');
    if (historyColumns.performedBy.allowNull) {
      await queryInterface.changeColumn(history, 'performedBy', { type: Sequelize.BIGINT, allowNull: false });
    }
    for (const [name] of actorTriggers) {
      await queryInterface.sequelize.query(`DROP TRIGGER IF EXISTS \`${name}\``);
    }
    if (historyColumns.actorType) await queryInterface.removeColumn(history, 'actorType');
    for (const table of [occurrences, customers, schedules, plans]) {
      if (existing.includes(table)) await queryInterface.dropTable(table);
    }
  },
};

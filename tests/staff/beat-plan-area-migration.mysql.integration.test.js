const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Sequelize = require('sequelize');
const initialMigration = require('../../src/migrations/20261209120000-add-beat-plan-areas');
const scheduleMigration = require('../../src/migrations/20261209130000-scope-beat-plan-areas-to-schedules');

test('migration copies existing areas to all schedules and remains retry-safe', {
  skip: !process.env.BEAT_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const database = `wd_beat_area_${randomUUID().replaceAll('-', '')}`;
  const options = { dialect: 'mysql', dialectOptions: { socketPath: process.env.BEAT_TEST_MYSQL_SOCKET }, logging: false };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  let fixture;
  let created = false;
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    created = true;
    fixture = new Sequelize.Sequelize(database, 'root', '', options);
    await fixture.query(`CREATE TABLE wd_beat_plans (
      id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, UNIQUE KEY (hostId, id)) ENGINE=InnoDB`);
    await fixture.query(`CREATE TABLE wd_areas (
      id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, UNIQUE KEY (hostId, id)) ENGINE=InnoDB`);
    await fixture.query(`CREATE TABLE wd_beat_plan_schedules (
      id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, beatPlanId BIGINT NOT NULL,
      isDeleted TINYINT NOT NULL DEFAULT 0, UNIQUE KEY (hostId, beatPlanId, id)) ENGINE=InnoDB`);
    const qi = fixture.getQueryInterface();
    await initialMigration.up(qi, Sequelize);
    await fixture.query('INSERT INTO wd_beat_plans (id, hostId) VALUES (10, 7)');
    await fixture.query('INSERT INTO wd_areas (id, hostId) VALUES (1, 7), (2, 7), (3, 8)');
    await fixture.query('INSERT INTO wd_beat_plan_schedules (id, hostId, beatPlanId, isDeleted) VALUES (20, 7, 10, 0), (21, 7, 10, 1)');
    await fixture.query(`INSERT INTO wd_beat_plan_areas
      (id, hostId, beatPlanId, areaId, isDeleted, createdAt, updatedAt, deletedAt)
      VALUES (100, 7, 10, 1, 0, 1000, 1001, NULL), (101, 7, 10, 2, 1, 1000, 1001, 1002)`);
    await scheduleMigration.up(qi, Sequelize);
    const [rows] = await fixture.query(`SELECT id, scheduleId, areaId, isDeleted, deletedAt
      FROM wd_beat_plan_areas ORDER BY scheduleId, areaId`);
    assert.deepEqual(rows.map((row) => [Number(row.scheduleId), Number(row.areaId), Number(row.isDeleted)]),
      [[20, 1, 0], [20, 2, 1], [21, 1, 0], [21, 2, 1]]);
    assert.deepEqual(rows.slice(0, 2).map((row) => Number(row.id)), [100, 101]);
    assert.equal(Number(rows[3].deletedAt), 1002);
    await fixture.query('INSERT INTO wd_beat_plan_schedules (id, hostId, beatPlanId) VALUES (22, 7, 10)');
    await scheduleMigration.up(qi, Sequelize);
    const [newScheduleRows] = await fixture.query('SELECT id FROM wd_beat_plan_areas WHERE scheduleId = 22');
    assert.equal(newScheduleRows.length, 0);
    await assert.rejects(fixture.query(`INSERT INTO wd_beat_plan_areas
      (hostId, beatPlanId, scheduleId, areaId, createdAt) VALUES (7, 10, 22, 3, 1)`));
    await assert.rejects(scheduleMigration.down(), /without losing associations/);
  } finally {
    if (fixture) await fixture.close();
    try {
      if (created) await connection.query(`DROP DATABASE \`${database}\``);
    } finally {
      await connection.close();
    }
  }
});

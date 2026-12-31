require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');

test('MySQL target history migration preserves tenant foreign keys and assignment indexes', {
  skip: !process.env.TARGET_HISTORY_TEST_DB_NAME
    ? 'Requires explicit TARGET_HISTORY_TEST_DB_* settings for an empty disposable test database'
    : false,
}, async () => {
  const Sequelize = require('sequelize');
  const targetMigration = require('../../src/migrations/20261217170000-create-employee-targets');
  const historyMigration = require('../../src/migrations/20261221170000-add-employee-target-history');
  const creatorMigration = require('../../src/migrations/20261226090000-rename-target-creator');
  const required = (key) => {
    const value = process.env[`TARGET_HISTORY_TEST_DB_${key}`];
    assert.ok(value, `TARGET_HISTORY_TEST_DB_${key} is required`);
    return value;
  };
  const name = required('NAME');
  assert.match(name, /(?:^|_)test(?:_|$)/i);
  const connection = new Sequelize.Sequelize(name, required('USER'), required('PASSWORD'), {
    host: required('HOST'), port: Number(required('PORT')), dialect: 'mysql',
    logging: false, pool: { min: 0, max: 2 },
  });
  const qi = connection.getQueryInterface();
  let owned = false;
  try {
    assert.equal((await qi.showAllTables()).length, 0, 'Use an empty dedicated test database');
    owned = true;
    await qi.createTable('wd_hosts', { id: { type: Sequelize.BIGINT, primaryKey: true } });
    await qi.createTable('wd_users', { id: { type: Sequelize.BIGINT, primaryKey: true } });
    await connection.query('INSERT INTO wd_hosts (id) VALUES (1), (2)');
    await connection.query('INSERT INTO wd_users (id) VALUES (1), (2)');
    await targetMigration.up(qi);
    await connection.query(
      `INSERT INTO wd_employee_targets
       (id, hostId, name, targetPeriod, applicableToAllUsers, startDate, timeZone,
        totalOrders, totalOrderAmount, totalVisits, totalNewCustomers, createdBy, createdAt, isDeleted)
       VALUES (1, 1, 'Target', 'DAILY', 0, 0, 'UTC', 10, 20, 30, 40, 1, 100, 0)`
    );
    await connection.query(
      'INSERT INTO wd_employee_target_assignments (hostId, targetId, userId, createdAt) VALUES (1, 1, 2, 100)'
    );
    await historyMigration.up(qi);
    await historyMigration.up(qi);
    await creatorMigration.up(qi);
    await creatorMigration.up(qi);
    await historyMigration.up(qi);
    const targets = await connection.query('SELECT createdByUserId FROM wd_employee_targets', { type: Sequelize.QueryTypes.SELECT });
    assert.equal(Number(targets[0].createdByUserId), 1);
    await assert.rejects(connection.query(
      'UPDATE wd_employee_targets SET createdByUserId = 999 WHERE id = 1'
    ), { name: 'SequelizeForeignKeyConstraintError' });
    await connection.query(
      `INSERT INTO wd_employee_targets
       (id, hostId, name, targetPeriod, applicableToAllUsers, startDate, timeZone,
        totalOrders, totalOrderAmount, totalVisits, totalNewCustomers, createdByUserId, createdAt, isDeleted)
       VALUES (2, 1, 'New target', 'DAILY', 0, 0, 'UTC', 1, 2, 3, 4, 2, 100, 0)`
    );
    const newTarget = await connection.query(
      'SELECT createdByUserId FROM wd_employee_targets WHERE id = 2',
      { type: Sequelize.QueryTypes.SELECT }
    );
    assert.equal(Number(newTarget[0].createdByUserId), 2);
    const revisions = await connection.query('SELECT * FROM wd_employee_target_revisions', { type: Sequelize.QueryTypes.SELECT });
    assert.equal(revisions.length, 1);
    assert.equal(Number(revisions[0].effectiveFrom), 0);
    assert.equal(Number(revisions[0].totalOrders), 10);
    const assignments = await connection.query('SELECT * FROM wd_employee_target_assignments', { type: Sequelize.QueryTypes.SELECT });
    assert.equal(assignments[0].effectiveFrom, null);
    await connection.query(
      'INSERT INTO wd_employee_target_assignments (hostId, targetId, userId, effectiveFrom, createdAt) VALUES (1, 1, 2, 10, 100), (1, 1, 2, 20, 100)'
    );
    await assert.rejects(connection.query(
      'INSERT INTO wd_employee_target_assignments (hostId, targetId, userId, effectiveFrom, createdAt) VALUES (1, 1, 2, 10, 100)'
    ), { name: 'SequelizeUniqueConstraintError' });
    await assert.rejects(connection.query(
      'INSERT INTO wd_employee_target_revisions (hostId, targetId, effectiveFrom, totalOrders, totalOrderAmount, totalVisits, totalNewCustomers, createdBy, createdAt) VALUES (2, 1, 0, 0, 0, 0, 0, 1, 100)'
    ), { name: 'SequelizeForeignKeyConstraintError' });
  } finally {
    try {
      if (owned) {
        const tables = await qi.showAllTables();
        for (const table of ['wd_employee_target_revisions', 'wd_employee_target_assignments', 'wd_employee_targets', 'wd_users', 'wd_hosts']) {
          if (tables.includes(table)) await qi.dropTable(table);
        }
      }
    } finally {
      await connection.close();
    }
  }
});

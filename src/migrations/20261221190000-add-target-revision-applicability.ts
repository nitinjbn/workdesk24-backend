import { DataTypes, QueryInterface, QueryTypes } from 'sequelize';

const table = 'wd_employee_target_revisions';

export async function up(queryInterface: QueryInterface): Promise<void> {
  let columns = await queryInterface.describeTable(table);
  if (!columns.applicableToAllUsers) {
    await queryInterface.addColumn(table, 'applicableToAllUsers', {
      type: DataTypes.BOOLEAN, allowNull: true,
    });
    columns = await queryInterface.describeTable(table);
  }
  if (!/^TINYINT(?:\(1\))?$/i.test(columns.applicableToAllUsers?.type ?? '')) {
    throw new Error('Unexpected target revision applicability column definition');
  }
  await queryInterface.sequelize.query(
    `UPDATE wd_employee_target_revisions r
     INNER JOIN wd_employee_targets t ON t.hostId = r.hostId AND t.id = r.targetId
     SET r.applicableToAllUsers = t.applicableToAllUsers
     WHERE r.applicableToAllUsers IS NULL`
  );
  const missing = await queryInterface.sequelize.query(
    'SELECT id FROM wd_employee_target_revisions WHERE applicableToAllUsers IS NULL OR applicableToAllUsers NOT IN (0, 1) LIMIT 1',
    { type: QueryTypes.SELECT }
  );
  if (missing.length) throw new Error('Target revisions have invalid or missing target applicability');
  await queryInterface.changeColumn(table, 'applicableToAllUsers', {
    type: DataTypes.BOOLEAN, allowNull: false,
  });
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove target revision applicability history');
}

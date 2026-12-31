import { DataTypes, QueryInterface } from 'sequelize';

const table = 'wd_customers';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const columns = await queryInterface.describeTable(table);
  if (!columns.distanceMeters) {
    await queryInterface.addColumn(table, 'distanceMeters', {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
    });
  }
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove customer distances');
}

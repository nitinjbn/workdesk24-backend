import { QueryInterface } from 'sequelize';
import { up as ensureCreatorColumns } from './20261226100000-add-user-designation-creator';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await ensureCreatorColumns(queryInterface);
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically rename creator audit data');
}

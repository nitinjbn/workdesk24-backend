import { QueryInterface } from 'sequelize';
import { whatsAppTransactionSenderHostIdColumn } from '../models/schemas/WhatsAppSchemaV2';

async function hasConstraint(queryInterface: QueryInterface, name: string): Promise<boolean> {
  const [rows] = await queryInterface.sequelize.query(
    'SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS ' +
      "WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='wd_whatsapp_transactions' AND CONSTRAINT_NAME=:name",
    { replacements: { name } }
  );
  return rows.length > 0;
}

async function addIndex(queryInterface: QueryInterface, fields: string[], name: string): Promise<void> {
  const indexes = await queryInterface.showIndex('wd_whatsapp_transactions');
  if (!Array.isArray(indexes)) throw new Error('Invalid WhatsApp transaction index metadata.');
  if (!indexes.some((index) => index.name === name)) await queryInterface.addIndex('wd_whatsapp_transactions', fields, { name });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const columns = await queryInterface.describeTable('wd_whatsapp_transactions');
  if (!columns.senderHostId) {
    await queryInterface.addColumn('wd_whatsapp_transactions', 'senderHostId', {
      ...whatsAppTransactionSenderHostIdColumn, allowNull: true,
    });
  }
  await queryInterface.sequelize.query('UPDATE wd_whatsapp_transactions SET senderHostId=hostId WHERE senderHostId IS NULL');
  await addIndex(queryInterface, ['senderHostId', 'configurationId'], 'idx_whatsapp_sender_configuration');
  await addIndex(queryInterface, ['senderHostId', 'templateId'], 'idx_whatsapp_sender_template');
  if (!await hasConstraint(queryInterface, 'fk_whatsapp_sender_configuration')) {
    await queryInterface.sequelize.query(
      'ALTER TABLE wd_whatsapp_transactions ADD CONSTRAINT fk_whatsapp_sender_configuration ' +
      'FOREIGN KEY (senderHostId,configurationId) REFERENCES wd_whatsapp_configurations (hostId,id) ON DELETE RESTRICT ON UPDATE CASCADE'
    );
  }
  if (!await hasConstraint(queryInterface, 'fk_whatsapp_sender_template')) {
    await queryInterface.sequelize.query(
      'ALTER TABLE wd_whatsapp_transactions ADD CONSTRAINT fk_whatsapp_sender_template ' +
      'FOREIGN KEY (senderHostId,templateId) REFERENCES wd_whatsapp_templates (hostId,id) ON DELETE RESTRICT ON UPDATE CASCADE'
    );
  }
  const current = await queryInterface.describeTable('wd_whatsapp_transactions');
  if (current.senderHostId.allowNull) {
    await queryInterface.changeColumn('wd_whatsapp_transactions', 'senderHostId', whatsAppTransactionSenderHostIdColumn);
  }
  for (const name of ['fk_whatsapp_transaction_configuration', 'fk_whatsapp_transaction_template']) {
    if (await hasConstraint(queryInterface, name)) await queryInterface.removeConstraint('wd_whatsapp_transactions', name);
  }
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically revert WhatsApp sender ownership while message history exists.');
}

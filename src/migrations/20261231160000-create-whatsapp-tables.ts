import { QueryInterface } from 'sequelize';
import {
  whatsAppConfigurationColumns,
  whatsAppTemplateColumns,
  whatsAppTransactionColumns,
  whatsAppWebhookEventColumns,
} from '../models/schemas/WhatsAppSchemaV1';

const tables = [
  ['wd_whatsapp_configurations', whatsAppConfigurationColumns],
  ['wd_whatsapp_templates', whatsAppTemplateColumns],
  ['wd_whatsapp_transactions', whatsAppTransactionColumns],
  ['wd_whatsapp_webhook_events', whatsAppWebhookEventColumns],
] as const;

async function addIndex(queryInterface: QueryInterface, table: string, fields: string[], name: string, unique = false) {
  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes)) throw new Error(`Invalid index metadata for ${table}.`);
  if (!indexes.some((item) => item.name === name)) await queryInterface.addIndex(table, fields, { name, unique });
}

async function addConstraint(queryInterface: QueryInterface, table: string, name: string, sql: string) {
  const [rows] = await queryInterface.sequelize.query(
    'SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS ' +
      'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND CONSTRAINT_NAME = :name',
    { replacements: { table, name } }
  );
  if (rows.length === 0) await queryInterface.sequelize.query(sql);
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const existing: unknown[] = await queryInterface.showAllTables();
  const names = new Set(existing.map((value) => {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && 'tableName' in value && typeof value.tableName === 'string') return value.tableName;
    throw new Error('Invalid table metadata.');
  }));
  if (!names.has('wd_hosts') || !names.has('wd_users')) throw new Error('WhatsApp migration requires wd_hosts and wd_users.');
  for (const [table, columns] of tables) {
    if (!names.has(table)) {
      await queryInterface.createTable(table, columns, { engine: 'InnoDB', charset: 'utf8mb4', collate: 'utf8mb4_bin' });
    } else {
      const actual = await queryInterface.describeTable(table);
      if (Object.keys(columns).some((column) => !actual[column])) {
        throw new Error(`Existing table ${table} has an incompatible WhatsApp schema.`);
      }
    }
  }
  await addIndex(queryInterface, tables[0][0], ['hostId'], 'uq_whatsapp_configuration_host', true);
  await addIndex(queryInterface, tables[0][0], ['phoneNumberId'], 'uq_whatsapp_configuration_phone', true);
  await addIndex(queryInterface, tables[0][0], ['hostId', 'id'], 'uq_whatsapp_configuration_host_id', true);
  await addIndex(queryInterface, tables[1][0], ['hostId', 'templateName', 'languageCode'], 'uq_whatsapp_template_name', true);
  await addIndex(queryInterface, tables[1][0], ['hostId', 'id'], 'uq_whatsapp_template_host_id', true);
  await addIndex(queryInterface, tables[2][0], ['hostId', 'createdAt'], 'idx_whatsapp_transaction_created');
  await addIndex(queryInterface, tables[2][0], ['phoneNumberId', 'metaMessageId'], 'uq_whatsapp_transaction_meta', true);
  await addIndex(queryInterface, tables[2][0], ['hostId', 'recipientPhone'], 'idx_whatsapp_transaction_recipient');
  await addIndex(queryInterface, tables[2][0], ['hostId', 'status'], 'idx_whatsapp_transaction_status');
  await addIndex(queryInterface, tables[2][0], ['hostId', 'referenceType', 'referenceId'], 'idx_whatsapp_transaction_reference');
  await addIndex(queryInterface, tables[3][0], ['eventKey'], 'uq_whatsapp_webhook_event', true);
  await addIndex(queryInterface, tables[3][0], ['hostId', 'metaMessageId'], 'idx_whatsapp_webhook_meta');
  await addIndex(queryInterface, tables[3][0], ['processedAt', 'createdAt'], 'idx_whatsapp_webhook_pending');
  await addConstraint(queryInterface, tables[1][0], 'fk_whatsapp_template_configuration',
    'ALTER TABLE wd_whatsapp_templates ADD CONSTRAINT fk_whatsapp_template_configuration ' +
    'FOREIGN KEY (hostId, configurationId) REFERENCES wd_whatsapp_configurations (hostId, id) ON DELETE RESTRICT ON UPDATE CASCADE');
  await addConstraint(queryInterface, tables[2][0], 'fk_whatsapp_transaction_configuration',
    'ALTER TABLE wd_whatsapp_transactions ADD CONSTRAINT fk_whatsapp_transaction_configuration ' +
    'FOREIGN KEY (hostId, configurationId) REFERENCES wd_whatsapp_configurations (hostId, id) ON DELETE RESTRICT ON UPDATE CASCADE');
  await addConstraint(queryInterface, tables[2][0], 'fk_whatsapp_transaction_template',
    'ALTER TABLE wd_whatsapp_transactions ADD CONSTRAINT fk_whatsapp_transaction_template ' +
    'FOREIGN KEY (hostId, templateId) REFERENCES wd_whatsapp_templates (hostId, id) ON DELETE RESTRICT ON UPDATE CASCADE');
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove WhatsApp configuration or message history.');
}

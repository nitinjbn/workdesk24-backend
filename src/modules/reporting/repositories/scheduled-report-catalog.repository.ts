import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../models';
import { createConfiguredError } from '../../../shared/utils/error.util';

export interface ScheduledReportCatalogEntry {
  id: number;
  reportType: string;
  templateName: string;
  languageCode: string;
  senderType: 'HOST' | 'WORKDESK24';
  isEnabled: boolean | number;
}

export type ScheduledReportCatalogInput = Omit<ScheduledReportCatalogEntry, 'id' | 'isEnabled'> & { isEnabled: boolean };

export class ScheduledReportCatalogRepository {
  async list(enabledOnly: boolean): Promise<ScheduledReportCatalogEntry[]> {
    return sequelize.query<ScheduledReportCatalogEntry>(
      'SELECT id,reportType,templateName,languageCode,senderType,isEnabled FROM wd_scheduled_report_types ' +
      `WHERE isDeleted=0${enabledOnly ? ' AND isEnabled=1' : ''} ORDER BY reportType`,
      { type: QueryTypes.SELECT }
    );
  }

  async save(input: ScheduledReportCatalogInput): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    await sequelize.query(
      'INSERT INTO wd_scheduled_report_types ' +
      '(reportType,templateName,languageCode,senderType,isEnabled,createdAt,updatedAt) ' +
      'VALUES (:reportType,:templateName,:languageCode,:senderType,:isEnabled,:now,:now) ' +
      'ON DUPLICATE KEY UPDATE templateName=VALUES(templateName),languageCode=VALUES(languageCode),' +
      'senderType=VALUES(senderType),isEnabled=VALUES(isEnabled),isDeleted=0,deletedAt=NULL,updatedAt=VALUES(updatedAt)',
      { replacements: { ...input, now } }
    );
  }

  async settings(): Promise<{ platformHostId: number } | null> {
    const rows = await sequelize.query<{ platformHostId: number }>(
      'SELECT platformHostId FROM wd_scheduled_report_settings WHERE id=1 AND isDeleted=0',
      { type: QueryTypes.SELECT }
    );
    return rows[0] ?? null;
  }

  async savePlatformHost(platformHostId: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const hosts = await sequelize.query<{ id: number }>(
        'SELECT id FROM wd_hosts WHERE id=:platformHostId AND isDeleted=0 FOR UPDATE',
        { replacements: { platformHostId }, type: QueryTypes.SELECT, transaction }
      );
      if (!hosts.length) throw createConfiguredError('SCHEDULED_REPORT_ERROR', 'Workdesk24 host not found.', 404, 'SCHEDULED_REPORT_ERROR');
      const now = Math.floor(Date.now() / 1000);
      await sequelize.query(
        'INSERT INTO wd_scheduled_report_settings (id,platformHostId,createdAt,updatedAt) VALUES (1,:platformHostId,:now,:now) ' +
        'ON DUPLICATE KEY UPDATE platformHostId=VALUES(platformHostId),isDeleted=0,deletedAt=NULL,updatedAt=VALUES(updatedAt)',
        { replacements: { platformHostId, now }, transaction }
      );
    });
  }
}

export default new ScheduledReportCatalogRepository();

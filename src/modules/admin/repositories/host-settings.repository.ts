import { Op } from 'sequelize';
import { Host, HostSettings, sequelize } from '../../../models';
import type HostSettingsModel from '../../../models/schemas/HostSettings';
import { createConfiguredError } from '../../../shared/utils/error.util';

export class HostSettingsRepository {
  async update(hostId: number, settings: Array<{ settingName: string; settingValue: string }>): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const host = await Host.findOne({
        attributes: ['id'],
        where: { id: hostId, isDeleted: 0 },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!host) {
        throw createConfiguredError('HOST_SETTINGS_HOST_NOT_FOUND', 'Host not found', 404, 'NOT_FOUND');
      }

      const existing = await HostSettings.findAll({
        where: {
          hostId,
          settingName: { [Op.in]: settings.map((setting) => setting.settingName) },
          isEnabled: 1,
          isDeleted: 0,
        },
        order: [['updatedAt', 'DESC'], ['createdAt', 'DESC'], ['id', 'DESC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const latest = new Map<string, HostSettingsModel>();
      for (const row of existing) {
        if (!latest.has(row.settingName)) latest.set(row.settingName, row);
      }

      const now = Math.floor(Date.now() / 1000);
      const missing: Array<{ hostId: number; settingName: string; settingValue: string; createdAt: number }> = [];
      for (const setting of settings) {
        const row = latest.get(setting.settingName);
        if (row) {
          await row.update({ settingValue: setting.settingValue, updatedAt: now }, { transaction });
        } else {
          missing.push({ hostId, ...setting, createdAt: now });
        }
      }
      if (missing.length) {
        await HostSettings.bulkCreate(missing, { transaction });
      }
    });
  }
}

export default new HostSettingsRepository();

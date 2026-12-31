import { Op, WhereOptions } from 'sequelize';
import HostSettings from '../../models/schemas/HostSettings';
import {
  APP_HOST_SETTINGS,
  CONFIG,
  DashboardQuickLink,
  DEFAULT_DASHBOARD_QUICK_LINKS,
} from '../../config/constants';
import { logger } from '../../config/database';
import { CommonUtil } from './common.util';

export interface HostSettingsMap {
  [settingName: string]: any;
}

export interface HostDateTimeSettings {
  timeZone: string;
  dateTimeFormat: string;
  dateFormat: string;
  timeFormat: string;
}

const DEFAULT_TIME_ZONE = CONFIG.REPORTING.TIMEZONE;
const DEFAULT_DATE_TIME_FORMAT = CONFIG.REPORTING.DATE_TIME_FORMAT;
const DEFAULT_DATE_FORMAT = CONFIG.REPORTING.DATE_FORMAT;
const DEFAULT_TIME_FORMAT = CONFIG.REPORTING.TIME_FORMAT;
const DASHBOARD_QUICK_LINKS_SETTING = 'dashboardQuickLinks';

export const getHostSettingsValues = async (
  hostId: number,
  settingNames: string[]
): Promise<HostSettingsMap> => {
  const normalizedHostId = Number(hostId);
  const normalizedSettingNames = settingNames
    .map((settingName) => settingName?.trim())
    .filter((settingName): settingName is string => !!settingName);

  const values: HostSettingsMap = Object.fromEntries(
    normalizedSettingNames.map((settingName) => [settingName, null])
  );
  if (!Number.isFinite(normalizedHostId) || normalizedHostId <= 0 || !normalizedSettingNames.length) {
    return values;
  }

  const assignedKeyValueSettings = new Set<string>();

  const rows = await HostSettings.findAll({
    where: {
      hostId: normalizedHostId,
      settingName: {
        [Op.in]: normalizedSettingNames,
      },
      isEnabled: 1,
      isDeleted: 0,
    } as WhereOptions<HostSettings>,
    attributes: ['settingName', 'settingValue', 'updatedAt', 'createdAt', 'id'],
    order: [
      ['updatedAt', 'DESC'],
      ['createdAt', 'DESC'],
      ['id', 'DESC'],
    ],
    raw: true,
  });

  rows.forEach((row) => {
    const settingName = row.settingName;
    if (
      settingName &&
      normalizedSettingNames.includes(settingName) &&
      !assignedKeyValueSettings.has(settingName)
    ) {
      values[settingName] = row.settingValue ?? null;
      assignedKeyValueSettings.add(settingName);
    }
  });

  return CommonUtil.convertSettingsToObject(
    normalizedSettingNames.map((settingName) => ({
      settingName,
      settingValue: values[settingName],
    }))
  );
};

export const getAppHostSettings = async (
  hostId: number
): Promise<HostSettingsMap & { quickLinks: DashboardQuickLink[] }> => {
  const settings = await getHostSettingsValues(hostId, [
    ...APP_HOST_SETTINGS,
    DASHBOARD_QUICK_LINKS_SETTING,
  ]);
  const { dashboardQuickLinks, ...otherSettings } = settings;
  const storedConfig: unknown = dashboardQuickLinks;
  const quickLinks = DEFAULT_DASHBOARD_QUICK_LINKS.quickLinks.map((link) => ({ ...link }));

  if (storedConfig != null) {
    const config = typeof storedConfig === 'object' && !Array.isArray(storedConfig)
      ? storedConfig as Record<string, unknown>
      : null;
    if (
      !config ||
      !Array.isArray(config.quickLinks)
    ) {
      logger.warn('Invalid dashboard quick links setting; using defaults', { hostId });
    } else {
      const supported = new Map<string, DashboardQuickLink>(
        quickLinks.map((link) => [link.actionKey, link])
      );
      const seen = new Set<string>();
      for (const entry of config.quickLinks) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          logger.warn('Invalid dashboard quick link entry; ignoring it', { hostId });
          continue;
        }
        const values = entry as Record<string, unknown>;
        if (typeof values.actionKey !== 'string') {
          logger.warn('Invalid dashboard quick link action; ignoring it', { hostId });
          continue;
        }
        const actionKey = values.actionKey;
        const link = supported.get(actionKey);
        if (!link) continue;
        if (seen.has(actionKey)) {
          logger.warn('Duplicate dashboard quick link action; ignoring it', { hostId, actionKey });
          continue;
        }
        seen.add(actionKey);

        if (values.label !== undefined) {
          if (typeof values.label === 'string' && values.label.trim()) link.label = values.label;
          else logger.warn('Invalid dashboard quick link label; using default', { hostId, actionKey });
        }
        if (values.isVisible !== undefined) {
          if (typeof values.isVisible === 'boolean') link.isVisible = values.isVisible;
          else logger.warn('Invalid dashboard quick link visibility; using default', { hostId, actionKey });
        }
        if (values.displayOrder !== undefined) {
          if (typeof values.displayOrder === 'number' && Number.isSafeInteger(values.displayOrder) && values.displayOrder > 0) {
            link.displayOrder = values.displayOrder;
          } else {
            logger.warn('Invalid dashboard quick link order; using default', { hostId, actionKey });
          }
        }
      }
    }
  }

  quickLinks.sort((a, b) => a.displayOrder - b.displayOrder);
  return { ...otherSettings, quickLinks };
};

export const getHostDateTimeSettings = async (hostId: number): Promise<HostDateTimeSettings> => {
  const settings = await getHostSettingsValues(hostId, ['timezone', 'dateTimeFormat', 'dateFormat', 'timeFormat']);

  return {
    timeZone: settings.timezone || DEFAULT_TIME_ZONE,
    dateTimeFormat: settings.dateTimeFormat || DEFAULT_DATE_TIME_FORMAT,
    dateFormat: settings.dateFormat || DEFAULT_DATE_FORMAT,
    timeFormat: settings.timeFormat || DEFAULT_TIME_FORMAT,
  };
};

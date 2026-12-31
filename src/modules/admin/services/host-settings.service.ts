import { z } from 'zod';
import { CommonUtil } from '../../../shared/utils/common.util';
import { createConfiguredError } from '../../../shared/utils/error.util';
import hostSettingsRepository, { HostSettingsRepository } from '../repositories/host-settings.repository';

const visitActions = z.array(z.enum(['IMAGE', 'ORDER', 'FEEDBACK', 'PAYMENT']));
const updateSchema = z.strictObject({
  allowOrderEdit: z.union([z.literal(0), z.literal(1)]).optional(),
  orderShareHeaderText: z.string().optional(),
  orderShareFooterText: z.string().optional(),
  visitRequiredActions: visitActions.optional(),
  visitAtLeastOneRequiredActions: visitActions.optional(),
});

export class HostSettingsService {
  constructor(private readonly repository: HostSettingsRepository = hostSettingsRepository) {}

  async update(hostId: number, body: unknown): Promise<z.infer<typeof updateSchema>> {
    const result = updateSchema.safeParse(body);
    if (!result.success) {
      const issue = result.error.issues[0];
      const field = issue.path.length ? `${issue.path.join('.')}: ` : '';
      throw createConfiguredError('HOST_SETTINGS_VALIDATION', `${field}${issue.message}`, 400, 'VALIDATION_ERROR');
    }
    if (!Object.keys(result.data).length) {
      throw createConfiguredError('HOST_SETTINGS_VALIDATION', 'At least one setting is required', 400, 'VALIDATION_ERROR');
    }

    const settings = Object.entries(result.data).map(([settingName, value]) => {
      let settingValue = typeof value === 'string' ? value : JSON.stringify(value);
      if (
        typeof value === 'string' &&
        CommonUtil.convertSettingsToObject([{ settingName, settingValue }])[settingName] !== value
      ) {
        settingValue = JSON.stringify(value);
      }
      return { settingName, settingValue };
    });
    await this.repository.update(hostId, settings);
    return result.data;
  }
}

export default new HostSettingsService();

import { DataTypes, Model, ModelStatic, Optional, Sequelize } from 'sequelize';

export type BeatRecurrenceType = 'WEEKLY' | 'INTERVAL';

export interface BeatPlanScheduleAttributes {
  id: number;
  hostId: number;
  beatPlanId: number;
  recurrenceType: BeatRecurrenceType;
  dayOfWeek?: number | null;
  intervalDays?: number | null;
  startDate: number;
  endDate?: number | null;
  scheduledTime?: string | null;
  remarks?: string | null;
  generationCursor?: number | null;
  isEnabled: number;
  isDeleted: number;
  createdAt: number;
  updatedAt?: number | null;
  deletedAt?: number | null;
}

type BeatPlanScheduleCreationAttributes = Optional<BeatPlanScheduleAttributes,
  'id' | 'dayOfWeek' | 'intervalDays' | 'endDate' | 'scheduledTime' | 'remarks' | 'generationCursor' |
  'isEnabled' | 'isDeleted' | 'updatedAt' | 'deletedAt'>;

class BeatPlanSchedule extends Model<BeatPlanScheduleAttributes, BeatPlanScheduleCreationAttributes>
  implements BeatPlanScheduleAttributes {
  public id!: number;
  public hostId!: number;
  public beatPlanId!: number;
  public recurrenceType!: BeatRecurrenceType;
  public dayOfWeek?: number | null;
  public intervalDays?: number | null;
  public startDate!: number;
  public endDate?: number | null;
  public scheduledTime?: string | null;
  public remarks?: string | null;
  public generationCursor?: number | null;
  public isEnabled!: number;
  public isDeleted!: number;
  public createdAt!: number;
  public updatedAt?: number | null;
  public deletedAt?: number | null;

  public static associate(models: Record<string, ModelStatic<Model>>): void {
    BeatPlanSchedule.belongsTo(models.Host, { foreignKey: 'hostId', as: 'host', onUpdate: 'CASCADE', onDelete: 'RESTRICT' });
    BeatPlanSchedule.belongsTo(models.BeatPlan, { foreignKey: 'beatPlanId', as: 'beatPlan', constraints: false });
    BeatPlanSchedule.hasMany(models.BeatPlanCustomer, { foreignKey: 'scheduleId', as: 'customers', constraints: false });
    BeatPlanSchedule.hasMany(models.BeatPlanArea, { foreignKey: 'scheduleId', as: 'areas', constraints: false });
    BeatPlanSchedule.hasMany(models.BeatPlanOccurrence, { foreignKey: 'scheduleId', as: 'occurrences', constraints: false });
    BeatPlanSchedule.hasMany(models.BeatPlanScheduleRevision, { foreignKey: 'scheduleId', as: 'revisions', constraints: false });
  }
}

export function initBeatPlanSchedule(sequelize: Sequelize): typeof BeatPlanSchedule {
  BeatPlanSchedule.init({
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    hostId: { type: DataTypes.BIGINT, allowNull: false },
    beatPlanId: { type: DataTypes.BIGINT, allowNull: false },
    recurrenceType: { type: DataTypes.ENUM('WEEKLY', 'INTERVAL'), allowNull: false },
    dayOfWeek: { type: DataTypes.TINYINT, allowNull: true },
    intervalDays: { type: DataTypes.INTEGER, allowNull: true },
    startDate: { type: DataTypes.BIGINT, allowNull: false },
    endDate: { type: DataTypes.BIGINT, allowNull: true },
    scheduledTime: { type: DataTypes.STRING(5), allowNull: true },
    remarks: { type: DataTypes.TEXT, allowNull: true },
    generationCursor: { type: DataTypes.BIGINT, allowNull: true },
    isEnabled: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
    isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
    createdAt: { type: DataTypes.BIGINT, allowNull: false },
    updatedAt: { type: DataTypes.BIGINT, allowNull: true },
    deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
  }, {
    sequelize, tableName: 'wd_beat_plan_schedules', timestamps: false,
    validate: {
      validRecurrence(this: BeatPlanSchedule) {
        const weekly = this.recurrenceType === 'WEEKLY' && typeof this.dayOfWeek === 'number' &&
          Number.isInteger(this.dayOfWeek) && this.dayOfWeek >= 1 &&
          this.dayOfWeek <= 7 && this.intervalDays == null;
        const interval = this.recurrenceType === 'INTERVAL' && typeof this.intervalDays === 'number' &&
          Number.isInteger(this.intervalDays) && this.intervalDays > 0 && this.dayOfWeek == null;
        if (!weekly && !interval) throw new Error('Invalid Beat Plan recurrence');
      },
    },
    indexes: [
      { name: 'uq_beat_schedules_host_plan_id', unique: true, fields: ['hostId', 'beatPlanId', 'id'] },
      { name: 'idx_beat_schedules_host_status', fields: ['hostId', 'beatPlanId', 'isEnabled', 'isDeleted'] },
    ],
  });
  return BeatPlanSchedule;
}

export default BeatPlanSchedule;

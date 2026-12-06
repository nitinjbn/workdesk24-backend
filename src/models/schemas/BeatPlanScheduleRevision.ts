import { DataTypes, Model, ModelStatic, Optional, Sequelize } from 'sequelize';
import type { BeatRecurrenceType } from './BeatPlanSchedule';

export interface BeatPlanScheduleRevisionAttributes {
  id: number;
  hostId: number;
  beatPlanId: number;
  scheduleId: number;
  effectiveDate: number;
  recurrenceType: BeatRecurrenceType;
  dayOfWeek?: number | null;
  intervalDays?: number | null;
  endDate?: number | null;
  scheduledTime?: string | null;
  createdBy: number | null;
  isInitial?: number | null;
  createdAt: number;
  updatedAt?: number | null;
  isDeleted: number;
  deletedAt?: number | null;
}

type BeatPlanScheduleRevisionCreationAttributes = Optional<BeatPlanScheduleRevisionAttributes,
  'id' | 'dayOfWeek' | 'intervalDays' | 'endDate' | 'scheduledTime' | 'isInitial' |
  'updatedAt' | 'isDeleted' | 'deletedAt'>;

class BeatPlanScheduleRevision extends Model<BeatPlanScheduleRevisionAttributes, BeatPlanScheduleRevisionCreationAttributes>
  implements BeatPlanScheduleRevisionAttributes {
  public id!: number;
  public hostId!: number;
  public beatPlanId!: number;
  public scheduleId!: number;
  public effectiveDate!: number;
  public recurrenceType!: BeatRecurrenceType;
  public dayOfWeek?: number | null;
  public intervalDays?: number | null;
  public endDate?: number | null;
  public scheduledTime?: string | null;
  public createdBy!: number | null;
  public isInitial?: number | null;
  public createdAt!: number;
  public updatedAt?: number | null;
  public isDeleted!: number;
  public deletedAt?: number | null;

  public static associate(models: Record<string, ModelStatic<Model>>): void {
    BeatPlanScheduleRevision.belongsTo(models.Host, { foreignKey: 'hostId', as: 'host', onUpdate: 'CASCADE', onDelete: 'RESTRICT' });
    BeatPlanScheduleRevision.belongsTo(models.User, { foreignKey: 'createdBy', as: 'creator', onUpdate: 'CASCADE', onDelete: 'RESTRICT' });
    BeatPlanScheduleRevision.belongsTo(models.BeatPlanSchedule, { foreignKey: 'scheduleId', as: 'schedule', constraints: false });
  }
}

export function initBeatPlanScheduleRevision(sequelize: Sequelize): typeof BeatPlanScheduleRevision {
  BeatPlanScheduleRevision.init({
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    hostId: { type: DataTypes.BIGINT, allowNull: false },
    beatPlanId: { type: DataTypes.BIGINT, allowNull: false },
    scheduleId: { type: DataTypes.BIGINT, allowNull: false },
    effectiveDate: { type: DataTypes.BIGINT, allowNull: false },
    recurrenceType: { type: DataTypes.ENUM('WEEKLY', 'INTERVAL'), allowNull: false },
    dayOfWeek: { type: DataTypes.TINYINT, allowNull: true },
    intervalDays: { type: DataTypes.INTEGER, allowNull: true },
    endDate: { type: DataTypes.BIGINT, allowNull: true },
    scheduledTime: { type: DataTypes.STRING(5), allowNull: true },
    createdBy: { type: DataTypes.BIGINT, allowNull: true },
    isInitial: { type: DataTypes.TINYINT, allowNull: true },
    createdAt: { type: DataTypes.BIGINT, allowNull: false },
    updatedAt: { type: DataTypes.BIGINT, allowNull: true },
    isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
    deletedAt: { type: DataTypes.BIGINT, allowNull: true },
  }, {
    sequelize,
    tableName: 'wd_beat_plan_schedule_revisions',
    timestamps: false,
    validate: {
      validRevision() {
        const weekly = this.recurrenceType === 'WEEKLY' && typeof this.dayOfWeek === 'number' &&
          Number.isInteger(this.dayOfWeek) && this.dayOfWeek >= 1 && this.dayOfWeek <= 7 && this.intervalDays == null;
        const interval = this.recurrenceType === 'INTERVAL' && typeof this.intervalDays === 'number' &&
          Number.isInteger(this.intervalDays) && this.intervalDays > 0 && this.dayOfWeek == null;
        if (!weekly && !interval) throw new Error('Invalid Beat Plan revision recurrence');
        if (this.isInitial !== null && this.isInitial !== undefined && this.isInitial !== 1) {
          throw new Error('Invalid initial revision marker');
        }
        if (this.isInitial !== 1 && this.createdBy == null) {
          throw new Error('Non-initial revisions require a creator');
        }
      },
    },
    indexes: [
      { name: 'uq_beat_revision_initial', unique: true, fields: ['scheduleId', 'isInitial'] },
      { name: 'idx_beat_revision_effective', fields: ['hostId', 'beatPlanId', 'scheduleId', 'effectiveDate', 'id'] },
    ],
  });
  return BeatPlanScheduleRevision;
}

export default BeatPlanScheduleRevision;

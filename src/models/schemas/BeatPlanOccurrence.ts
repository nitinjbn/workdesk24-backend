import { DataTypes, Model, ModelStatic, Optional, Sequelize } from 'sequelize';

export type BeatOccurrenceOutcome = 'GENERATED' | 'SKIPPED';

export interface BeatPlanOccurrenceAttributes {
  id: number;
  hostId: number;
  beatPlanId: number;
  scheduleId: number;
  occurrenceDate: number;
  generationOutcome: BeatOccurrenceOutcome;
  skipReason?: string | null;
  isDeleted: number;
  createdAt: number;
  updatedAt?: number | null;
  deletedAt?: number | null;
}

type BeatPlanOccurrenceCreationAttributes = Optional<BeatPlanOccurrenceAttributes,
  'id' | 'skipReason' | 'isDeleted' | 'updatedAt' | 'deletedAt'>;

class BeatPlanOccurrence extends Model<BeatPlanOccurrenceAttributes, BeatPlanOccurrenceCreationAttributes>
  implements BeatPlanOccurrenceAttributes {
  public id!: number;
  public hostId!: number;
  public beatPlanId!: number;
  public scheduleId!: number;
  public occurrenceDate!: number;
  public generationOutcome!: BeatOccurrenceOutcome;
  public skipReason?: string | null;
  public isDeleted!: number;
  public createdAt!: number;
  public updatedAt?: number | null;
  public deletedAt?: number | null;

  public static associate(models: Record<string, ModelStatic<Model>>): void {
    BeatPlanOccurrence.belongsTo(models.Host, { foreignKey: 'hostId', as: 'host', onUpdate: 'CASCADE', onDelete: 'RESTRICT' });
    BeatPlanOccurrence.belongsTo(models.BeatPlan, { foreignKey: 'beatPlanId', as: 'beatPlan', constraints: false });
    BeatPlanOccurrence.belongsTo(models.BeatPlanSchedule, { foreignKey: 'scheduleId', as: 'schedule', constraints: false });
    BeatPlanOccurrence.hasMany(models.VisitPlan, { foreignKey: 'beatPlanOccurrenceId', as: 'visits', constraints: false });
  }
}

export function initBeatPlanOccurrence(sequelize: Sequelize): typeof BeatPlanOccurrence {
  BeatPlanOccurrence.init({
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    hostId: { type: DataTypes.BIGINT, allowNull: false },
    beatPlanId: { type: DataTypes.BIGINT, allowNull: false },
    scheduleId: { type: DataTypes.BIGINT, allowNull: false },
    occurrenceDate: { type: DataTypes.BIGINT, allowNull: false },
    generationOutcome: { type: DataTypes.ENUM('GENERATED', 'SKIPPED'), allowNull: false },
    skipReason: { type: DataTypes.STRING(255), allowNull: true },
    isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
    createdAt: { type: DataTypes.BIGINT, allowNull: false },
    updatedAt: { type: DataTypes.BIGINT, allowNull: true },
    deletedAt: { type: DataTypes.BIGINT, allowNull: true, defaultValue: null },
  }, {
    sequelize, tableName: 'wd_beat_plan_occurrences', timestamps: false,
    indexes: [
      { name: 'uq_beat_occurrence_cycle', unique: true, fields: ['scheduleId', 'occurrenceDate'] },
      { name: 'uq_beat_occurrence_host_plan_id', unique: true, fields: ['hostId', 'beatPlanId', 'id'] },
      { name: 'idx_beat_occurrence_host_status', fields: ['hostId', 'beatPlanId', 'generationOutcome', 'occurrenceDate'] },
    ],
  });
  return BeatPlanOccurrence;
}

export default BeatPlanOccurrence;

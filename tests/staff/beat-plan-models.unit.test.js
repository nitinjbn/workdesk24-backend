const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3306';
process.env.DB_NAME_TEST = 'wd_beat_model_unit_test';
const models = require('../../src/models');

test.after(() => models.sequelize.close());

test('Beat Plan models are registered with occurrence and Visit Plan associations', () => {
  assert.equal(models.BeatPlan.associations.schedules.target, models.BeatPlanSchedule);
  assert.equal(models.BeatPlanSchedule.associations.occurrences.target, models.BeatPlanOccurrence);
  assert.equal(models.BeatPlanSchedule.associations.revisions.target, models.BeatPlanScheduleRevision);
  assert.equal(models.BeatPlanScheduleRevision.associations.schedule.target, models.BeatPlanSchedule);
  assert.equal(models.BeatPlanCustomer.associations.schedule.target, models.BeatPlanSchedule);
  assert.equal(models.BeatPlanOccurrence.associations.visits.target, models.VisitPlan);
  assert.equal(models.VisitPlan.associations.beatPlanOccurrence.target, models.BeatPlanOccurrence);
  for (const [model, association] of [
    ['BeatPlan', 'schedules'], ['BeatPlan', 'customers'], ['BeatPlan', 'occurrences'], ['BeatPlan', 'visits'],
    ['BeatPlanSchedule', 'beatPlan'], ['BeatPlanSchedule', 'customers'], ['BeatPlanSchedule', 'occurrences'],
    ['BeatPlanSchedule', 'revisions'], ['BeatPlanScheduleRevision', 'schedule'],
    ['BeatPlanCustomer', 'beatPlan'], ['BeatPlanCustomer', 'schedule'],
    ['BeatPlanOccurrence', 'beatPlan'], ['BeatPlanOccurrence', 'schedule'], ['BeatPlanOccurrence', 'visits'],
    ['VisitPlan', 'beatPlan'], ['VisitPlan', 'beatPlanOccurrence'],
  ]) {
    assert.equal(models[model].associations[association].options.constraints, false, `${model}.${association}`);
  }
  for (const [model, field] of [
    ['BeatPlanSchedule', 'beatPlanId'], ['BeatPlanCustomer', 'beatPlanId'], ['BeatPlanCustomer', 'scheduleId'],
    ['BeatPlanOccurrence', 'beatPlanId'], ['BeatPlanOccurrence', 'scheduleId'],
    ['BeatPlanScheduleRevision', 'scheduleId'],
    ['VisitPlan', 'beatPlanId'], ['VisitPlan', 'beatPlanOccurrenceId'],
  ]) {
    assert.equal(models[model].rawAttributes[field].references, undefined, `${model}.${field}`);
  }
  for (const [model, field] of [
    ['BeatPlan', 'hostId'], ['BeatPlan', 'assignedUserId'], ['BeatPlan', 'createdByUserId'],
    ['BeatPlanSchedule', 'hostId'], ['BeatPlanScheduleRevision', 'hostId'], ['BeatPlanScheduleRevision', 'createdBy'],
    ['BeatPlanCustomer', 'hostId'], ['BeatPlanCustomer', 'customerId'],
    ['BeatPlanOccurrence', 'hostId'], ['VisitPlan', 'hostId'], ['VisitPlan', 'customerId'],
    ['VisitPlan', 'assignedUserId'], ['VisitPlan', 'createdByUserId'], ['VisitPlan', 'checkInVisitId'], ['VisitPlanHistory', 'visitId'],
  ]) {
    const attribute = models[model].rawAttributes[field];
    assert.equal(attribute.onDelete, 'RESTRICT', `${model}.${field} onDelete`);
    assert.equal(attribute.onUpdate, 'CASCADE', `${model}.${field} onUpdate`);
  }
});

test('manual Visit Plans and existing user history can still be constructed', async () => {
  const visit = models.VisitPlan.build({
    hostId: 7, customerId: 10, assignedUserId: 1, scheduledDate: 1000,
    status: 'SCHEDULED', createdByUserId: 1, createdAt: 1000, isDeleted: 0,
  });
  const history = models.VisitPlanHistory.build({
    hostId: 7, visitId: 1, customerId: 10, eventType: 'VISIT_SCHEDULED',
    performedBy: 1, eventAt: 1000, createdAt: 1000, isDeleted: 0,
  });
  await visit.validate();
  await history.validate();
  assert.equal(history.actorType, 'USER');
  assert.equal(visit.beatPlanId, undefined);
  assert.equal(visit.beatPlanOccurrenceId, undefined);
  visit.beatPlanId = null;
  visit.beatPlanOccurrenceId = null;
  assert.equal('beatPlanId' in visit.toJSON(), false);
  assert.equal('beatPlanOccurrenceId' in visit.toJSON(), false);
  assert.equal(visit.toJSON().createdBy, 1);
  assert.equal(visit.toJSON().createdByUserId, 1);
  assert.equal(models.VisitPlan.rawAttributes.createdBy, undefined);
  assert.equal('actorType' in history.toJSON(), false);
  assert.equal(visit.get('beatPlanId'), null);
  assert.equal(history.get('actorType'), 'USER');
  const systemHistory = models.VisitPlanHistory.build({
    hostId: 7, visitId: 1, customerId: 10, eventType: 'VISIT_SCHEDULED',
    performedBy: null, actorType: 'SYSTEM', eventAt: 1000, createdAt: 1000, isDeleted: 0,
  });
  await systemHistory.validate();
  systemHistory.performedBy = 1;
  await assert.rejects(systemHistory.validate(), /SYSTEM history must not have a user/);
  history.performedBy = null;
  await assert.rejects(history.validate(), /USER history requires a user/);
  visit.beatPlanId = 100;
  await assert.rejects(visit.validate(), /references must both be present or absent/);
});

test('Visit Plan creator validation distinguishes manual and generated visits', async () => {
  const data = { hostId: 7, customerId: 10, assignedUserId: 1, scheduledDate: 1000, createdAt: 1000 };
  await assert.rejects(models.VisitPlan.build({ ...data, createdByUserId: null }).validate(), /Manual Visit Plans require a creator/);
  await models.VisitPlan.build({ ...data, createdByUserId: null, beatPlanId: 100, beatPlanOccurrenceId: 102 }).validate();
  await assert.rejects(
    models.VisitPlan.build({ ...data, createdByUserId: null, beatPlanId: 100 }).validate(),
    /references must both be present or absent/
  );
  const history = models.VisitPlanHistory.build({
    hostId: 7, visitId: 1, customerId: 10, eventType: 'VISIT_BEAT_RECONCILED',
    actorType: 'SYSTEM', performedBy: null, eventAt: 1000, createdAt: 1000,
  });
  await history.validate();
});

test('schedule models reject invalid recurrence and accept valid weekly and interval configurations', async () => {
  const data = { hostId: 7, beatPlanId: 100, startDate: 1000, createdAt: 1000 };
  await models.BeatPlanSchedule.build({ ...data, recurrenceType: 'WEEKLY', dayOfWeek: 7 }).validate();
  await models.BeatPlanSchedule.build({ ...data, recurrenceType: 'INTERVAL', intervalDays: 15 }).validate();
  await assert.rejects(
    models.BeatPlanSchedule.build({ ...data, recurrenceType: 'WEEKLY', dayOfWeek: 0 }).validate(),
    /Invalid Beat Plan recurrence/
  );
  await assert.rejects(
    models.BeatPlanSchedule.build({ ...data, recurrenceType: 'INTERVAL', intervalDays: 0 }).validate(),
    /Invalid Beat Plan recurrence/
  );
  const revision = { ...data, scheduleId: 101, effectiveDate: 1000, recurrenceType: 'INTERVAL', intervalDays: 15 };
  await models.BeatPlanScheduleRevision.build({ ...revision, isInitial: 1, createdBy: null }).validate();
  await models.BeatPlanScheduleRevision.build({ ...revision, createdBy: 1 }).validate();
  await assert.rejects(
    models.BeatPlanScheduleRevision.build({ ...revision, createdBy: null }).validate(),
    /Non-initial revisions require a creator/
  );
  await assert.rejects(
    models.BeatPlanScheduleRevision.build({ ...revision, createdBy: 1, intervalDays: 0 }).validate(),
    /Invalid Beat Plan revision recurrence/
  );
});

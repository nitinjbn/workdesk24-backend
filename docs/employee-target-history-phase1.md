# Employee target history: phase 1

Revision and assignment intervals are half-open: `[effectiveFrom, effectiveTo)`.
Boundaries are Unix seconds at the start of a calendar day or month in the
target's stored timezone, represented in UTC. A null `effectiveTo` is open-ended.
The target's own start and inclusive end still limit its applicability.

The migration copies each non-deleted target's existing start timestamp and
metrics into one initial revision. It validates that the existing start is a
day/month boundary in the stored timezone; invalid data stops the migration.
The initial revision has no scheduled end, even for a target with an end date.
The target's existing end date/month must therefore be applied separately.
Existing main-table metric columns remain unchanged.

Assignment creation and removal times cannot be reconstructed reliably.
The migration leaves both new assignment fields null for all existing rows,
including soft-deleted rows. Null `effectiveFrom` means **unknown**, not an
actual start timestamp; no historical date or removal is inferred. Revision-aware
reports return an integrity error when an unknown assignment start could affect
a selected-user period. Before reporting is deployed, an owner must approve how
unknown starts and deleted assignments are reconciled. Treating an active legacy
assignment as applicable since target start is an assumption, not recovered
history.

The create API writes an initial revision and, for individual targets,
assignments with the target's start boundary in the same transaction. Repository
writes lock the host-scoped target row, then use locking reads to reject
overlapping non-deleted intervals. Adjacent half-open intervals are allowed.
A non-deleted assignment with an unknown start blocks new assignments for that
target and user until it is reconciled. Soft-deleted history does not block.
All future history writers must use the same parent-lock protocol; direct SQL
and other writers can otherwise bypass overlap checks.

The forward index migration replaces the old uniqueness indexes with unique
indexes on a generated `activeEffectiveFrom`, which is null for soft-deleted
rows. It allows deleted starts to be reused. MySQL still permits multiple null
starts, so repository validation remains necessary. The migration rejects
duplicate non-null active starts but does not repair existing overlaps or
unknown starts. It adds and verifies replacement indexes before dropping old
ones. MySQL DDL may lock tables and is not transactional; test on the deployed
MySQL version and verify indexes, foreign keys and data after deployment.

The migration is restartable after partial DDL. Pause target writes while
applying and verifying the migration. Before switching reports to revisions,
backfill targets created between the migration and deployment of the updated
create flow, reconcile metric changes, and verify coverage. Rollback is
intentionally blocked because dropping the history columns or table could
discard history.

The Phase 1 migration's deployment status is unknown and its original automatic
backfill is unchanged. The forward index migration cannot prevent that backfill
if Phase 1 has not yet run. Do not run pending migrations until an operator has
reviewed the migration history and approved the Phase 1 backfill for that
environment. Never rerun the original migration manually after replacing its
indexes: it can recreate the old uniqueness constraints.

## Manual reconciliation of missing revisions

The following read-only query identifies non-deleted targets without a
non-deleted revision. It does not modify any data:

```sql
SELECT t.hostId, t.id, t.targetPeriod, t.startDate, t.startMonth, t.timeZone,
       t.totalOrders, t.totalOrderAmount, t.totalVisits, t.totalNewCustomers,
       (SELECT COUNT(*) FROM wd_employee_target_revisions r
        WHERE r.hostId = t.hostId AND r.targetId = t.id) AS allRevisionCount
FROM wd_employee_targets t
WHERE t.isDeleted = 0 AND NOT EXISTS (
  SELECT 1 FROM wd_employee_target_revisions r
  WHERE r.hostId = t.hostId AND r.targetId = t.id AND r.isDeleted = 0
);
```

Separately audit targets with a revision that does not cover the target start,
and intervals with gaps or overlaps. A deleted revision or an existing later
revision requires individual investigation; this query alone is not sufficient.

For each candidate, obtain independent evidence of the original metric values
and applicability and an owner's explicit approval. Current target values alone do not prove
historical values. If evidence is insufficient, leave the record unresolved.
After a separately approved deployment procedure pauses all history writers,
lock the tenant-scoped target in a transaction, recheck all active revisions
and overlap constraints, validate the target-timezone start boundary, insert
only the verified revision values and applicability, and verify coverage before committing. Do
not modify legacy assignment boundaries. Keep an audit of approvals and changes.

## Update endpoint and applicability snapshots

The update endpoint's feature gate is currently commented out in the controller.
Do not deploy updates until reporting data is reconciled and target
list/detail compatibility is addressed. List/detail show unique non-deleted
assignments effective at the request time; unknown starts are excluded. Their
employee filter uses the same interval. They still use current target columns:
updates write the latest requested metrics and applicability immediately, even
when a monthly revision is scheduled for next month. Thus list/detail can display
scheduled metrics or all-user applicability early. The gate does not alter those reads.

The forward applicability migration adds `applicableToAllUsers` to revisions.
It fills null snapshots from each matching target's current flag; that is an
explicit approximation, **not** evidence of historical applicability. Already
populated snapshots are never overwritten. Orphan revisions stop the migration.
Record this uncertainty and obtain approval before historical reporting.
Automatic rollback is blocked because it would discard applicability history.

Review deployed migration state first, especially the original Phase 1
migration's unknown status. In a tested maintenance window, pause all target
and history writers, apply and verify the prerequisite history/index migrations
and the new applicability migration, deploy the compatible create/update code,
then resume writes. The new non-null column and updated create code cannot be
deployed independently while creation is active. MySQL DDL is non-transactional;
test restart and locking behaviour on the actual MySQL version. Do not enable
the update feature until history reconciliation and list/detail compatibility
are resolved.

The update accepts `targetId` and optional name, metrics, applicability, the
complete selected `userIds` list, and period-appropriate start and end fields.
Fields for the other period may be omitted, empty strings or null and are
ignored; nonblank values for the other period are rejected. The target's own
start field must be valid when supplied; an empty or null end clears its end.
Period type, timezone and host cannot be changed. An upcoming target's start
may move to the current or a future period only if its initial revision and
assignments can be safely moved together; unknown or non-initial history blocks
the move. Current means today for DAILY or this month for MONTHLY in the target's
saved timezone. Once running, its start cannot change, including to a future
period; resending the unchanged start remains allowed.
An end can be set to the current or a future period, or cleared, provided the
target has not completed and no scheduled history falls beyond the new end.
Dates use the target's saved timezone and the end remains inclusive.

Name and end changes take effect immediately. A future target's configuration
history starts at its start, a running daily change starts at today's local
day boundary, and a running monthly change starts at the next local month
boundary. Completed targets and changes scheduled beyond an inclusive end are
rejected. The response `effectiveFrom` is the history boundary, including for
date-only, name-only and no-op requests.

The parent target is locked before checking or changing history. Revisions and
assignments are changed in that transaction, with existing overlap validation
used for inserts. A not-yet-effective revision can be updated in place; a
future scheduled revision reverted to the preceding snapshot is soft-deleted
and the preceding revision reopened. A not-yet-effective assignment can be
removed at its start by soft-deleting it. A DAILY assignment starting today can
also be removed by soft-deleting it, so it does not apply to any part of today.
Repeated DAILY metric/applicability
edits update today's revision in place, even after it becomes effective, subject
to assignment protections. Reports use the latest configuration for the whole
day; earlier same-day values are not preserved. Revisions for earlier days
remain unchanged. Date columns are written only when their parsed values change.
An already-effective MONTHLY assignment cannot be removed at its start boundary,
and re-adding an employee whose MONTHLY assignment ended at that boundary is
rejected. DAILY employees can be re-added on the same day: a new interval
starts at today's boundary, adjacent to any earlier interval and leaving
soft-deleted assignments unchanged. Other removed assignments are closed, and
re-additions create new intervals.
For a selected-user list replacement, any non-deleted unknown assignment start
blocks the membership change because its membership at the boundary cannot be
established. Resending the identical selected-user set with unchanged applicability
is a no-op when unknown-start rows are open-ended; those rows remain untouched
with their starts still NULL. Known intervals are compared at the update boundary,
and soft-deleted rows are ignored. Unknown-start rows with an end still require
reconciliation. It does not block name or metric-only changes. Missing, invalid,
overlapping or inconsistent revision history must be reconciled separately.
Cancellation is not modeled and soft deletion is not interpreted as cancellation.

The four target reports resolve metrics and all-user mode from revisions and
selected employees from assignment intervals at each reporting boundary. They
use Asia/Kolkata calendar boundaries for eligibility, revision selection and
daily-summary achievements, regardless of the target or current host
timezone. Stored UTC interval timestamps are compared directly with those
boundaries; a timestamp after a Kolkata boundary is not effective for that
reporting period. The target's inclusive end still limits applicability.
When several targets of the report's period type apply to an employee, all four
metric values are summed across their effective revisions. All-user and
selected-user targets both contribute when applicable. Each employee appears
once per reporting period and their achieved summary is counted once, not once
per target. Remaining values and percentages use the summed targets. History
rows and charts use the same aggregation, and charts are calculated before
pagination.

Reports return `TARGET_HISTORY_INTEGRITY` (409) for missing or overlapping
revisions, missing applicability, unknown relevant assignment starts,
overlapping assignments, or a selected-user period with no assignment.
This does not reconstruct missing revisions, pre-migration metric or
applicability changes, unknown legacy assignment periods, or historical
host-user eligibility for all-user targets. In particular, the applicability
backfill's approximate values have no provenance marker: the runtime cannot
distinguish them from verified values. Reconcile or explicitly approve those
values before deployment.
The existing user model's current status and last status update are not a full
employment or eligibility history. A target created with a past start also
uses that start as its initial effective boundary, not a recovered creation
history. These cases need explicit reporting policy and reconciliation.

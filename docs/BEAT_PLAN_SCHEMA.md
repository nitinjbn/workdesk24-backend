# Beat Plan schema

Phase 1 adds Beat Plan, schedule, customer membership and schedule occurrence
tables. An occurrence identifies one schedule cycle; its generated customer
visits remain ordinary Visit Plans. Occurrence dates use Unix seconds at local
midnight in the Beat Plan's timezone snapshot. `startDate` is the interval
anchor; `generationCursor` is reserved for generation progress.

The database uniquely identifies a cycle by `(scheduleId, occurrenceDate)` and
a generated visit by `(beatPlanOccurrenceId, customerId)`, including cancelled
and soft-deleted records. Manual Visit Plans have both Beat references null.
Generation, membership locking, lifecycle and timezone-aware queries are not
implemented in Phase 1.

Composite foreign keys bind schedules, memberships, occurrences and generated
visits to the same host and plan. Sequelize associations for these relationships
use `constraints: false`: they join by globally unique IDs, but the migration
alone defines the composite foreign keys and their RESTRICT actions. Model sync
is not a substitute for migrations and does not reproduce those constraints.
Single-column host, customer and user associations reflect the corresponding
legacy or new single-column foreign-key actions.

The creator column in `wd_beat_plans` is `createdByUserId`. Apply
[20261226150000-rename-beat-plan-creator.ts](../src/migrations/20261226150000-rename-beat-plan-creator.ts)
before deploying the updated model. It renames the existing column without
backfilling or discarding creator data; the schedule revision `createdBy`
column is unchanged.

The Visit Plan creator column is also named `createdByUserId`. Apply
[20261226160000-rename-visit-plan-creator.ts](../src/migrations/20261226160000-rename-visit-plan-creator.ts)
with Visit Plan writes paused before deploying the updated model. It renames
the existing column and updates its creator guards. API responses retain
`createdBy` as a compatibility alias; it is not a second database column.

Existing users and customers only receive composite tenant foreign keys when
their existing schema already provides a compatible unique `(hostId, id)` index.
The migration logs a warning otherwise and does not alter legacy parent tables.
Existing Visit Plan customer and assignee foreign keys remain unchanged, even
when those indexes exist. Future write services must validate, in the same
transaction as each write:

- The assigned employee and each customer belong to the same host.
- The schedule belongs to that host and Beat Plan.
- The occurrence belongs to that host, Beat Plan and schedule.
- A generated Visit Plan has both references and belongs to that host and valid
  occurrence; its customer and assigned employee also belong to that host.

These are ownership checks, not Team Assignment eligibility restrictions.
The future management service must lock the parent Beat Plan row before checking
or changing active membership, including schedule/plan activation, membership
reactivation, removal and moves. It must check that a customer is in at most one
active schedule of the same active plan while holding that lock. All concurrent
writers must follow the same locking protocol; test concurrent competing writes
when that service is implemented.

MySQL versions before 8.0.16 and MariaDB versions before 10.2.1 do not enforce
the new paired-reference and recurrence checks. Sequelize model validation
provides an additional guard, but direct SQL and bulk operations that bypass
validation require equivalent checks. Visit Plan History uses BEFORE INSERT and
BEFORE UPDATE triggers to enforce USER/non-null and SYSTEM/null pairing even
when Sequelize validation is bypassed. Its existing `performedBy` foreign key
continues to require an existing user for USER events. Existing rows default to
USER without changing their attribution. MySQL CHECK constraints cannot safely
reference this column with its existing cascading foreign key. Migration requires
an existing single-column foreign key to `wd_users(id)` with restricted delete
and non-nullifying update, trigger creation/drop
privileges and support for these triggers and SIGNAL; it fails rather than
weakening audit integrity when these prerequisites are missing. Writers must not
disable foreign-key checks. Legacy response serialization excludes the new Beat
references and actor type; model attributes remain available internally.

The migration checks for incompatible same-named actor triggers and can resume
after committed DDL steps. Rollback refuses to remove
Beat Plan records, linked visits or system history. Remove or migrate such data
explicitly before rollback; never disable the guard to discard it. Since MySQL
DDL is not transactional, run migration and rollback without concurrent writes.
MySQL may replace the Visit Plan host foreign key's implicit `hostId` index
with the Beat Plan index; rollback restores a host-leading index when needed
before removing the Beat Plan index, without changing the existing foreign key.
Deploy schema before application code and keep the existing user foreign key
and trigger privileges available throughout. Verify the target version and
legacy schema before deployment; MySQL 8.4.9 was tested, not production.

The full unmodified fresh migration chain currently fails before reaching Beat
Plan because `wd_tasks` is missing when the task-category migration runs. The
unmodified legacy Visit Plan migration also attempts an index name longer than
MySQL's 64-character limit. These pre-existing prerequisites must be addressed
separately; the Beat Plan integration test uses an explicit minimal legacy
fixture for its general integrity checks. The rollback regression uses the
original Visit Plan table definitions and foreign-key indexes, observes the
overlong index failure, and separately checks the other original index
definitions. It does not rename the failing index. Run the opt-in fresh chain
checks with `BEAT_TEST_FRESH_CHAIN=1` and `BEAT_TEST_MYSQL_SOCKET` set.

## Phase 2A prerequisites

The prerequisite migration makes the original Visit Plan `createdBy` nullable while
retaining its existing user foreign key and actions. BEFORE INSERT and UPDATE
triggers require a creator for manual visits and require Beat references to be
both null or both present; the existing paired-reference check and composite
occurrence foreign key remain in place. The user foreign key requires every
non-null creator to exist. The later creator rename preserves these rules using
`createdByUserId`. Existing USER/SYSTEM history actor guards remain
unchanged; `VISIT_BEAT_RECONCILED` is added without changing the meaning of
`VISIT_RESCHEDULED`.

Plans have a nullable `generationNotBefore`. Schedule revisions record the
effective date, recurrence type, weekday or interval, end date and time, plus
tenant and audit fields. The schedule's original `startDate` remains the
interval anchor; an update trigger prevents changes to it. A schedule insert
trigger creates its initial revision, and
the migration backfills existing schedules. These revisions use `startDate` as
their effective date and a null creator because the schedule does not record its
creator; no user is impersonated. Their `isInitial` marker is 1, unique per
schedule. Later revisions use a null marker and require a creator through
triggers and the user foreign key. Multiple revisions can have the same
effective date; future readers must order them by effective date and ID.
Future services must validate revision creator ownership within the write
transaction, since legacy users need not have a composite tenant key.

Deploy without concurrent writers. MySQL DDL commits implicitly. An existing
revision table causes migration preflight to stop rather than assuming it has
the expected constraints; inspect and recover a partially applied migration
before retrying. Rollback refuses while any revisions exist, including initial
revisions, or when null Visit Plan creators, reconciliation history, or
generation effective dates exist. Data must be explicitly preserved or
migrated before rollback; rollback does not discard it. Test the migration on
the target MySQL version and schema before deployment.

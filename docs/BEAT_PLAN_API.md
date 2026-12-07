# Beat Plan management API

All endpoints are POST and require authentication. Admin endpoints are under
`/api/v1/admin/beat-plans` and require the existing admin role and CSRF
protection. App endpoints are under `/api/v1/app/beat-plans`; employees can
only read plans assigned to their authenticated user ID. Host and actor come
from authentication, never the request body. Responses use
`{ "success": true, "message": "...", "data": { ... } }`.

The standalone [Beat Plan Postman collection](../Beat_Plan.postman_collection.json)
contains all admin and app requests. Set its `BASE_URL`, `ADMIN_TOKEN`, `TOKEN`
and `ADMIN_CSRF_TOKEN` collection variables; set `ADMIN_CSRF_COOKIE_NAME` if the
server uses a non-default CSRF cookie name. Replace example IDs and dates.
Returned plans, schedules, revisions and customers are plain JSON records,
without Sequelize instance metadata.

| Admin endpoint | Body | Data |
| --- | --- | --- |
| `/create` | `{name, assignedUserId, schedules}` | `{beatPlan}` |
| `/list` | `{page?, limit?, filters?: {status?, assignedUserId?, search?}}` | `{beatPlans, pagination}` |
| `/detail` | `{beatPlanId}` | `{beatPlan}` |
| `/update` | `{beatPlanId, name?, assignedUserId?}` | `{beatPlan, affectedVisitCount}` |
| `/pause` | `{beatPlanId}` | `{beatPlan}` |
| `/resume` | `{beatPlanId, effectiveDate}` | `{beatPlan, generationNotBefore}` |
| `/cancel` | `{beatPlanId, remarks?}` | `{beatPlan, affectedVisitCount}` |
| `/schedules/add` | `{beatPlanId, schedule}` | `{schedule}` |
| `/schedules/update` | `{beatPlanId, scheduleId, effectiveDate?, recurrenceType?, dayOfWeek?, intervalDays?, endDate?, scheduledTime?, remarks?}` | `{schedule, revision, affectedVisitCount}` |
| `/schedules/set-enabled` | `{beatPlanId, scheduleId, isEnabled}` | `{schedule, affectedVisitCount}` |
| `/schedules/delete` | `{beatPlanId, scheduleId}` | `{schedule, affectedVisitCount}` |
| `/customers/add` | `{beatPlanId, scheduleId, customerIds}` | `{customers}` |
| `/customers/remove` | `{beatPlanId, scheduleId, customerIds}` | `{customers, affectedVisitCount}` |
| `/customers/list` | `{beatPlanId, scheduleId, page?, limit?}` | `{schedule, customers, pagination}` |

App exposes only `/list`, `/detail` and `/customers/list`, with the same
request shapes. Admin `/list` and `/detail` return the creator's name in
`createdBy`, or null if unavailable; app responses and other admin operations
retain the creator ID. They also return `assignedUserName` alongside
`assignedUserId`; the name is null if unavailable. An app list's assignee is always the
authenticated employee, regardless of any supplied assignee filter. Detail
includes non-deleted schedules and their non-deleted revisions in effective
date/ID order. Admin detail includes a `customers` array on each schedule,
containing `{id, customerName}` for enabled, non-deleted memberships whose
same-host customer is not deleted; schedules without customers have an empty
array. App detail is unchanged. Customer lists include the relevant `schedule` and membership
records with a `customer` object. Plan lists do not include schedules.
Each admin list item includes `scheduleCount`, the number of non-deleted
schedules, including disabled schedules. Use `/detail` for the schedules.
The app list is unchanged.
In admin `/list` and `/detail`, `createdAt` and `updatedAt` are formatted
using the host's current timezone and date-time format, including on nested
schedules and revisions. Null timestamps remain null. App responses and other
admin operations retain Unix timestamps.
Pagination is `{page, limit, total, totalPages}`; page defaults to 1,
limit to 20, and limit is at most 100. IDs must be positive JSON integers.

A schedule is `{recurrenceType, dayOfWeek?, intervalDays?, startDate,
endDate?, scheduledTime?, remarks?, customerIds}`. WEEKLY requires ISO weekday 1–7 and
no interval; INTERVAL requires a positive integer interval and no weekday.
Changing recurrence type requires clearing the old type's field with `null`.
Each schedule requires 1–500 distinct same-host customers; a create request
requires 1–50 schedules. End date cannot precede start date. Date inputs are
strict `YYYY-MM-DD` in the Beat Plan timezone snapshot; times are `HH:mm` or
null. Stored dates and date fields in responses are Unix seconds at local
midnight, except for the admin audit timestamps described above. `isEnabled` is a JSON boolean.

Recurrence updates create a complete revision; they do not overwrite the
original schedule configuration or immutable `startDate` anchor. Effective
dates cannot be in the past and dates before the schedule start are normalized
to its start. When revisions share an effective date, the higher ID wins.
Recurrence updates require `effectiveDate`; a remarks-only update does not and
returns `revision: null` with `affectedVisitCount: 0`. Optional schedule
remarks are trimmed; null or whitespace clears them. They are limited to
65,535 UTF-8 bytes, matching Visit Plan's MySQL TEXT capacity. Remarks apply
immediately as defaults only for newly generated Visit Plans, including those
created by later customer additions or daily generation. Existing Visit Plan
remarks are never synchronized or overwritten.
Resume also requires a non-past effective date. Pause preserves existing visits.
The parent plan is locked for membership changes and activation checks. A
customer can belong to multiple enabled schedules in the same Beat Plan only
when they do not generate visits on the same calendar date. This considers
weekly and interval cycles, their anchors, date ranges and effective revisions,
including dates beyond the generation window; scheduled times do not distinguish
same-day visits. Validation starts today (or the plan's later generation floor).
Different Beat Plans remain independent. Reactivating a paused plan, enabling a
schedule, adding customers or changing recurrence fails if that would violate
the rule. Removing and re-adding a
customer creates a new membership and never reactivates a cancelled visit.

## Generation and reconciliation

Creating an active Beat Plan or adding an enabled schedule to one immediately
generates eligible visits for the rolling window in the same transaction.
Adding a schedule while the plan is paused defers generation until resume.

The maintenance scheduler registers `generate-beat-plans` daily at 04:00
Asia/Kolkata. A running scheduler, maintenance worker and Redis are required.
It generates today and the next 29 calendar days in each plan's timezone;
missed past dates are not backfilled. Failures are retried by BullMQ.

Schedule changes apply from their effective date. Eligible generated visits
are reconciled, except individually rescheduled visits, whose dates and times
are preserved. Disabling or deleting a schedule cancels eligible generated
visits except individually rescheduled visits. Adding customers generates
eligible visits; removing customers cancels their eligible generated visits,
including individually rescheduled ones. Previously cancelled combinations
are never reactivated; later recurrence dates can generate normally.
Employee reassignment updates eligible generated visits without changing
individual dates or times. Pause stops generation and preserves visits;
resume starts no earlier than its required effective date. Cancellation stops
generation and cancels eligible generated visits, including individually
rescheduled ones. Manual, historical, completed and in-progress visits are
not modified. Timed visits remain eligible until their scheduled local time;
untimed visits remain eligible through their local day.

`affectedVisitCount` counts existing visits changed by that operation, not
newly generated visits. Reconciliation writes SYSTEM history and sends
applicable notifications after commit without inventing a user actor.

## Generated Visit Plan timezone and sync

Manual visits retain the host's current timezone. Generated visits use the
linked Beat Plan's timezone snapshot for dates, times, rescheduling, history,
list labels and dashboard counts. A generated visit row includes `timeZone`;
the existing top-level `hostTimeZone` remains the host's current timezone.
Dashboard date filters apply in each visit's effective timezone, while
`todayPerformance.date` remains the host-local date. Generated rescheduling
rejects local times that do not exist because of a timezone transition.
Ambiguous repeated local times use their first occurrence.

For reliable Android sync, include the selected `visitPlanId` on check-in and
completion records. Without it, check-in links only when exactly one scheduled
candidate matches the check-in instant in its own timezone; zero or multiple
matches remain unlinked. Completion without an explicit ID uses an existing
linked check-in. An invalid explicit ID does not fall back to implicit matching.
Omit `visitPlanId` when no visit is selected; an explicitly supplied `null`
is treated as invalid rather than as an implicit-match request.

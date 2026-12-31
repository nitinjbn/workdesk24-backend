# Beat Plan management API

All endpoints are POST and require authentication. Admin endpoints are under
`/api/v1/admin/beat-plans` and require the existing admin role and CSRF
protection. App endpoints are under `/api/v1/app/beat-plans`; employees can
only read plans assigned to their authenticated user ID. Host and actor come
from authentication, never the request body. Responses use
`{ "success": true, "message": "...", "data": { ... } }`.
The Beat Plan creator is stored as `createdByUserId`; request-supplied creator
fields are ignored.

Admin users retain host-wide access. Team leaders can list and manage only plans
assigned to their allowed users and can create or reassign plans only to those
users. An empty scope returns an empty list; inaccessible plans or assignees
return 404. Changes that would reconcile scheduled visits assigned to users
outside the scope are rejected and rolled back. App access is unchanged.

The standalone [Beat Plan Postman collection](../Beat_Plan.postman_collection.json)
contains all admin and app requests. Set its `BASE_URL`, `ADMIN_TOKEN`, `TOKEN`
and `ADMIN_CSRF_TOKEN` collection variables; set `ADMIN_CSRF_COOKIE_NAME` if the
server uses a non-default CSRF cookie name. Replace example IDs and dates.
Returned plans, schedules, revisions and customers are plain JSON records,
without Sequelize instance metadata.

| Admin endpoint | Body | Data |
| --- | --- | --- |
| `/create` | `{name, assignedUserId, selectionType?, schedules}` | `{beatPlan}` |
| `/list` | `{page?, limit?, filters?: {status?, assignedUserId?, search?}}` | `{beatPlans, pagination}` |
| `/detail` | `{beatPlanId}` | `{beatPlan}` |
| `/update` | `{beatPlanId, name?, assignedUserId?, selectionType?, schedules?}` | `{beatPlan, affectedVisitCount}` |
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
| `/areas/add` | `{beatPlanId, scheduleId, areaIds}` | `{areas}` |
| `/areas/remove` | `{beatPlanId, scheduleId, areaIds}` | `{areas, affectedVisitCount}` |
| `/areas/list` | `{beatPlanId, scheduleId, page?, limit?}` | `{schedule, areas, pagination}` |

App exposes only `/list`, `/detail`, `/customers/list` and `/areas/list`, with the same
request shapes. Admin `/list` and `/detail` return the creator's name in
`createdBy`, or null if unavailable; app responses and other admin operations
retain the creator ID in `createdBy` for compatibility. All return the creator
ID in `createdByUserId`. Admin list/detail also return `assignedUserName` alongside
`assignedUserId`; the name is null if unavailable. An app list's assignee is always the
authenticated employee, regardless of any supplied assignee filter. Detail
includes non-deleted schedules and their non-deleted revisions in effective
date/ID order. Admin detail returns schedule `startDate` and `endDate`, and
revision `endDate`, as `YYYY-MM-DD` in the Beat Plan timezone snapshot; null
end dates stay null. Revision `effectiveDate` remains Unix seconds. App detail
retains Unix date fields. Admin detail includes a `customers` array on each schedule,
containing `{id, customerName}` for enabled, non-deleted memberships whose
same-host customer is not deleted; schedules without customers have an empty
array. AREA detail includes each schedule's `areas` array for both admin and app.
Customer lists include the relevant `schedule` and membership
records with a `customer` object. List and detail items include `selectionType`,
`customers` and `areas`: customers are distinct `{id, customerName}` records
across non-deleted schedules, and areas are distinct `{id, name, isEnabled}` records
across non-deleted schedules without
polygon data. The array for the other selection mode is empty. Area associations
remain visible even if an area is later disabled or soft-deleted. Plan lists do
not include schedules.
Each admin list item includes `scheduleCount`, the number of non-deleted
schedules, including disabled schedules. Use `/detail` for the schedules.
The app list retains its existing fields and adds the selection arrays.
In admin `/list` and `/detail`, `createdAt` and `updatedAt` are formatted
using the host's current timezone and date-time format, including on nested
schedules and revisions. Null timestamps remain null. App responses and other
admin operations retain Unix timestamps.
Pagination is `{page, limit, total, totalPages}`; page defaults to 1,
limit to 20, and limit is at most 100. IDs must be positive JSON integers.

A schedule is `{id?, recurrenceType, dayOfWeek?, intervalDays?, startDate,
endDate?, scheduledTime?, remarks?, customerIds?, areaIds?, effectiveDate?}`. WEEKLY requires ISO weekday 1–7 and
no interval; INTERVAL requires a positive integer interval and no weekday.
Changing recurrence type requires clearing the old type's field with `null`.
Each schedule requires its mode's selection array. New CUSTOMER schedules require
1–500 distinct same-host customers; an existing schedule can be updated to an
empty membership list. A create or schedule replacement request requires 1–50
schedules. End date cannot precede start date. Date inputs are
strict `YYYY-MM-DD` in the Beat Plan timezone snapshot; times are `HH:mm` or
null. Stored dates and date fields in responses are Unix seconds at local
midnight, except for admin detail dates and audit timestamps described above.
`isEnabled` is a JSON boolean.

Selection mode is immutable. On create, an explicitly supplied `selectionType` takes
priority; otherwise, schedule `areaIds` select AREA and schedule `customerIds`
select CUSTOMER. The selected mode must match every schedule's IDs. On update,
omitting `selectionType` retains the saved mode; a different mode is rejected.
New AREA schedules require 1–500 unique, enabled, non-deleted same-host area IDs;
an existing schedule can be updated to an empty area list. AREA forbids schedule
`customerIds`; CUSTOMER forbids `areaIds`.
If `schedules` is included in `/update`, it is the complete schedule list:
existing schedules must include their numeric `id`, while an omitted or `null`
`id` creates a schedule. Existing schedules not included are soft-deleted, and
each included schedule's `customerIds` or `areaIds` replaces its current
memberships. An existing CUSTOMER schedule's `startDate` is immutable; AREA
schedules can change it because they do not generate visits. Recurrence changes
create a revision from `effectiveDate`; if omitted, the current date in the
Beat Plan timezone is used (but not earlier than the schedule's `startDate`).
Omitting `schedules` leaves the schedule list unchanged. The response includes
the resulting non-deleted schedules.
The existing customer-remove and schedule-delete behavior can leave a CUSTOMER
plan with no active customer memberships; this remains unchanged for backward
compatibility. Use the schedule/customer/area endpoints for changes; plan-level
`areaIds` are not accepted. Area removal can also leave a schedule empty, like
customer removal.

Example AREA create:

```json
{
  "name": "Indirapuram Area Beat",
  "assignedUserId": 47,
  "selectionType": "AREA",
  "schedules": [{
    "recurrenceType": "WEEKLY",
    "dayOfWeek": 1,
    "startDate": "2030-01-15",
    "areaIds": [1, 2],
    "scheduledTime": "10:00",
    "remarks": "Territory coverage"
  }]
}
```

Add or remove areas using `{ "beatPlanId": 10, "scheduleId": 20, "areaIds": [2, 3] }`
with `/areas/add` or `/areas/remove`. Use a separate WEEKLY schedule per
weekday; `WEEKDAY` and arrays of weekdays are not supported.

Recurrence updates create a complete revision; they do not overwrite the
original schedule configuration. CUSTOMER schedule anchors are immutable. AREA
schedule start dates can change because they do not generate Visit Plans.
Effective dates cannot be in the past and dates before the schedule start are
normalized to its start. When revisions share an effective date, the higher ID wins.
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
The same overlap rule applies to areas; area membership additions, schedule
enabling, resuming and recurrence changes reject overlapping coverage dates.
The schedule-area migration copies each prior plan-level area association to
every existing schedule, including deleted schedules for history. Existing
overlapping schedules must be resolved before operations that check conflicts.
Stop Beat Plan writes while running the migration; MySQL DDL is not transactional.

## Generation and reconciliation

Creating an active CUSTOMER Beat Plan or adding an enabled schedule to one immediately
generates eligible visits for the rolling window in the same transaction.
Adding a schedule while the plan is paused defers generation until resume.

The maintenance scheduler registers `generate-beat-plans` daily at 04:00
Asia/Kolkata. A running scheduler, maintenance worker and Redis are required.
It generates today and the next 29 calendar days in each plan's timezone;
missed past dates are not backfilled. Failures are retried by BullMQ.
AREA plans persist schedules and area associations but never create occurrences
or Visit Plans, including through lifecycle operations and the daily job.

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
When supplied, `visitPlanId` is also stored on the synced visit. Omitting it
on a subsequent sync leaves the stored value unchanged.

The existing visit sync also accepts optional nullable `beatPlanId` on a
record. A supplied ID must belong to the authenticated host. Omitting it or
sending null leaves an existing Beat Plan link unchanged. `visitPlanId` remains
independent, and host and employee IDs come from authentication.

`POST /api/v1/app/beat-plans/customers` includes `visitStatus` for each
customer, for example:

```json
{ "visitId": 701, "status": "IN_PROGRESS", "isOutsideBeatPlan": false }
```

`POST /api/v1/app/areas/list` returns all enabled, non-deleted areas for the
authenticated user's host, without pagination. Each area contains only `id`,
`hostId`, `name`, and `boundaryType`. Radius areas also contain `latitude`,
`longitude`, and `radiusMeters`. Polygon areas contain `polygons`, ordered by
sequence and ID, with each polygon's `id`, `sequence`, and GeoJSON `boundary`.
Send `{}`; legacy pagination and filter fields are ignored.
The admin area-list API includes boundary type and radius fields. Area-based
customer matching includes customers inside a radius area (including its edge),
while explicit customer area assignments retain priority. Customers without
coordinates are ordered by distance to their assigned area's boundary. As with
polygon changes, cached applicable-customer results can remain until their TTL
expires; use `force: true` to refresh them.

Each returned Beat Plan includes its `frequency` for the report date. When
`frequency` is `INTERVAL`, it also includes the numeric `intervalDays` for
that date's effective schedule revision; weekly plans omit `intervalDays`.
When `frequency` is `WEEKLY`, it includes numeric `dayOfWeek` from the effective
revision (Monday is 1 and Sunday is 7) and the English `dayName`, such as
`"Thursday"`; interval plans omit both fields.
Each schedule also has `areaName`, a comma-separated string of its assigned,
enabled, non-deleted area names. Schedules without assigned areas return `""`.
Its `areas` array contains `{ "areaId": 3, "areaName": "North" }` objects for
the same schedule memberships, ordered by area ID. It is empty for schedules
without assigned areas, including customer-selection schedules.

When a customer's `lastVisit.feedback` exists, its `mediaUrl` contains the
feedback attachment URL or `null` if there is no attachment.

Status uses the authenticated employee's visits on the report date in the
plan's timezone, preferring the latest open visit over the latest completed
visit. An unlinked visit, including a Visit Plan visit without `beatPlanId`,
is outside the Beat Plan. With no visit the status is `PENDING`, the ID is null,
and `isOutsideBeatPlan` is false. Use `force: true` to bypass the cached result.

# Employee target creation

`POST /api/v1/admin/targets/create` requires admin authentication and the
existing admin CSRF policy. It returns HTTP 201 with
`{ success, message, data: { target } }`.

Send `name`, `targetPeriod` (`DAILY` or `MONTHLY`), boolean
`applicableToAllUsers`, and numeric non-negative `totalOrders`,
`totalOrderAmount`, `totalVisits`, and `totalNewCustomers`.

For `DAILY`, send `startDate` as `YYYY-MM-DD` and optionally `endDate`. For
`MONTHLY`, send `startMonth` as `YYYY-MM` and optionally `endMonth`. Empty,
null, or omitted end values mean no end. End dates and months are inclusive
calendar periods. Irrelevant date fields are stored as null. The response and
database store period fields as Unix seconds at the start of the specified day
or the first day of the specified month in the host timezone. The timezone is
snapshotted in `timeZone` so future consumers can interpret those boundaries.

When `applicableToAllUsers` is true, `userIds` is ignored and no assignment
rows are created. The flag represents all host users, including future users;
this create API does not calculate eligibility or achievements. Otherwise
provide a non-empty `userIds` array of positive integer IDs for non-deleted
users in the authenticated host. Duplicate IDs are deduplicated.
Inactive users are allowed. The response returns the effective IDs in `userIds`.
Tenant and creator IDs come from authentication.

Metrics are stored as MySQL DOUBLE values, matching JSON number semantics.
Future financial calculations must handle floating-point precision explicitly.
Apply the employee target migration before deploying this endpoint.

## Listing targets

`POST /api/v1/admin/targets/list` uses the same admin authentication and CSRF
policy. Send optional `page` (default 1), `limit` (default 20, maximum 100),
and `filters`:

```json
{
  "page": 1,
  "limit": 20,
  "filters": {
    "targetPeriod": "DAILY",
    "search": "",
    "userId": null,
    "startDate": "",
    "endDate": "",
    "startMonth": "",
    "endMonth": ""
  }
}
```

The response contains `data.targets` and
`data.pagination: { page, limit, total, totalPages }`, ordered by ID descending.
Omit `targetPeriod` to include both periods. Empty or null date/month filters
are ignored. Date and month ranges overlap inclusive target periods; null
target end values are open-ended. Each target's stored timezone determines its
calendar boundaries, even if the host timezone has since changed. Daily filters
do not restrict monthly targets and monthly filters do not restrict daily
targets.

Filtering by `userId` includes both all-user targets and targets explicitly
assigned to that user. Returned `userIds` contains all non-deleted explicit
assignments for each selected target, or `[]` for all-user targets. Host scope
comes from authentication, never the request body. Response period dates use
`YYYY-MM-DD` and months use `YYYY-MM`, recovered using the target's stored
timezone. The corresponding `formattedStartDate` and `formattedEndDate` use
the host's current date format; `formattedStartMonth` and `formattedEndMonth`
use `MMM YYYY` (for example, `Dec 2026`). Absent or non-applicable period
fields and their formatted counterparts are empty strings. `createdAt` and
`updatedAt` use the authenticated host's current timezone and date-time format;
a missing `updatedAt` remains null. Create responses and database values
continue to use Unix seconds for period fields.

## Target details

`POST /api/v1/admin/targets/detail` uses the same authentication and CSRF
policy. Send `{ "targetId": 1 }`, where `targetId` is a positive integer.
The response contains `data.target`, with the same configuration, period fields,
`userIds` and formatted audit timestamps as the list API, plus `users`:

```json
{
  "success": true,
  "message": "Target retrieved successfully",
  "data": {
    "target": {
      "id": 1,
      "name": "Daily target",
      "targetPeriod": "DAILY",
      "applicableToAllUsers": true,
      "startDate": "2026-12-17",
      "endDate": "",
      "startMonth": "",
      "endMonth": "",
      "formattedStartDate": "17/12/2026",
      "formattedEndDate": "",
      "formattedStartMonth": "",
      "formattedEndMonth": "",
      "totalOrders": 0,
      "totalOrderAmount": 0,
      "totalVisits": 0,
      "totalNewCustomers": 0,
      "userIds": [],
      "createdAt": "2026-12-17 00:00:00",
      "updatedAt": null,
      "users": [{ "userId": 42, "name": "Alex" }]
    }
  }
}
```

For all-user targets, `users` contains the host's current non-deleted users,
including inactive and admin users, and `userIds` remains empty. For explicitly
assigned targets, `users` contains users with non-deleted assignments, including
users subsequently soft-deleted, consistent with the list's assignment IDs.
Users are ordered by name, then ID. Missing, deleted and other-host targets all
return 404.

## Delete target

`POST /api/v1/admin/targets/delete` uses the same admin authentication and CSRF
policy. Send `{ "targetId": 1 }`, where `targetId` is a positive integer.
On success it returns:

```json
{ "success": true, "message": "Target deleted successfully", "data": { "targetId": 1 } }
```

The target is soft-deleted, with `deletedAt` and `updatedAt` set to the current
Unix time in seconds. Assignment records are retained for history; the deleted
target no longer appears in list or detail. Missing, already-deleted and
other-host targets all return 404. Read-only support sessions cannot delete.

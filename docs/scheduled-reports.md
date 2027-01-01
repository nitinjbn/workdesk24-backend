# Scheduled WhatsApp reports

This guide describes the scheduled-report implementation in this branch and
how to configure, operate, and troubleshoot it.

> **Release status:** The module is not complete. `BUSINESS_SUMMARY`,
> `ATTENDANCE`, `VISITS`, and `ORDERS` have handlers; `TARGETS` does not.
> Target schedules may be configured but are not discovered or sent.
> Report-specific filters are not supported. Do not treat this branch as a
> completed production release without reviewing and testing the remaining work.

## 1. What the module does

A full administrator configures a host's report schedules and recipients. At
the configured local time, a background job discovers each due occurrence,
creates one execution per enabled recipient, generates the report, and submits
an approved WhatsApp template through the existing WhatsApp integration.

```text
Super admin: report type + template + sender
                     |
Host admin: schedule + recipients
                     |
Redis/BullMQ report job (every 15 minutes)
                     |
MySQL discovery -> one execution per recipient -> report worker
                     |                              |
                     |                      Existing WhatsApp service
                     |                              |
                     +---- execution status <- transaction + webhook
```

The report's **data host** and WhatsApp **sender host** can differ. The report
always uses the data host's records and company name; the sender host owns the
WhatsApp configuration and template.

| Report type | Current result |
| --- | --- |
| `BUSINESS_SUMMARY` | Attendance, completed visits, new customers, order count and order amount. |
| `ATTENDANCE` | Present employees. |
| `VISITS` | Completed visits. |
| `ORDERS` | Order count and total amount. |
| `TARGETS` | Catalog entry only; no report is generated or sent. |

Only WhatsApp template messages are supported. There is no email, PDF, Excel,
attachment, or arbitrary SQL report delivery in this module.

## 2. Access and API conventions

All scheduled-report endpoints are `POST` requests with JSON bodies.

- Super-admin endpoints require the existing super-admin authentication,
  super-admin role and CSRF protection.
- Admin endpoints require the existing admin authentication and CSRF
  protection, and full administrator access. Team leaders and read-only
  support sessions cannot manage these reports.
- Host and acting-user IDs come from the authenticated context, not from the
  request body. IDs in the example bodies are JSON numbers, not strings.
- Responses follow `{ "success": true, "message": "...", "data": ... }`.
- Import the dedicated [scheduled reports Postman collection](../Scheduled_Reports_API.postman_collection.json).
  Configure separate admin and super-admin tokens and CSRF values in a local
  Postman environment, then set the relevant numeric IDs and authorized
  recipient phone. The existing [main collection](../Workdesk24_API.postman_collection.json)
  also has requests, but its scheduled-report folder descriptions may lag
  behind the implementation.

For the dedicated collection:

1. Import it into Postman and select a local environment. Set `BASE_URL` to
   the API origin.
2. Log in using the appropriate existing admin or super-admin login API. The
   login response provides `data.csrfToken`; the JWT is in the HTTP-only
   access cookie, not the response JSON. Copy the applicable access-cookie
   value from Postman's cookie manager into `ADMIN_TOKEN` or
   `SUPER_ADMIN_TOKEN`, and copy the CSRF value into `ADMIN_CSRF` or
   `SUPER_ADMIN_CSRF`. Repeat for the other role if needed.
3. If the server customizes CSRF cookie names, set `ADMIN_CSRF_COOKIE_NAME`
   and/or `SUPER_ADMIN_CSRF_COOKIE_NAME` to match. The collection sends a
   bearer token and explicitly sets the CSRF cookie and header; it does not
   rely on an access cookie being sent by Postman. If stale cookies interfere,
   clear them for the API origin.
4. Set ID variables to actual positive numbers without quotation marks, and
   `RECIPIENT_PHONE` to an authorized E.164 number. Replace the template name
   with the approved, locally enabled template name. Schedule creation requires
   an enabled catalog type; the example catalog-save request defaults to
   **disabled** and can disable an existing entry.

Keep tokens and CSRF values in the local environment, not shared collection
exports. Re-login or refresh the values when they expire. Examples create
disabled schedules; enabling schedules or recipients and retrying executions
can cause real WhatsApp messages when processing is active.

See [WhatsApp setup](./whatsapp.md) for the existing integration, authentication
details, webhook configuration, and credential-handling precautions.

## 3. Scheduling and report periods

Each schedule has a `frequency`, local `scheduleTime` in 24-hour `HH:mm`
format, and an IANA `timeZone`, for example `Asia/Kolkata`. `nextRunAt`,
`scheduledFor`, and report boundaries are stored as Unix **seconds**.

| Frequency | Additional field | Report period |
| --- | --- | --- |
| `DAILY` | None | From local midnight through the scheduled time, inclusive. |
| `WEEKLY` | `dayOfWeek`: Sunday `0` through Saturday `6` | Previous completed ISO week, Monday through Sunday, in the schedule timezone. |
| `MONTHLY` | `dayOfMonth`: `1` through `31` | Previous completed calendar month in the schedule timezone. |

For example, a daily report scheduled for 18:00 in Kolkata covers that day
from 00:00 through 18:00, even if the worker runs late. A weekly report sent on
Friday covers the **previous** Monday-Sunday week, not the current partial
week. Monthly dates that do not exist in a shorter month run on its last day;
the original requested day is used again in a later month.

The recurrence calculation uses the configured timezone, including daylight
saving transitions. An occurrence is identified by its scheduled time, not
the time a worker happens to start. When a disabled schedule is re-enabled,
its next occurrence is recalculated from the current time; the disabled period
is not backfilled. Updating a schedule also recalculates its next occurrence.

**Data freshness:** Report queries use records available when generation runs,
filtered by their event timestamps. A delayed or retried generation can include
late-synced or edited records. Once generated, the message parameters are
snapshotted and reused for retries; the first generation is not a historical
database snapshot of exactly what was known at the scheduled time.

The report job checks for due schedules every 15 minutes, at minutes 00, 15,
30, and 45 of each UTC hour. A schedule whose local time falls between those
checks is normally picked up at the next check, up to 15 minutes later; worker
delays or backlog can make it later still. The report period remains based on
the configured scheduled time, not the processing time.

## 4. Metrics and template variables

All metrics are scoped to the report's host and exclude soft-deleted source
records. The period boundaries are inclusive.

| Variable | Calculation |
| --- | --- |
| `company_name` | The report host's `wd_hosts.companyName`. |
| `report_date` | The local period date, or start and end dates for a multi-day period. |
| `employees_present` | Distinct attendance `userId` values marked `Present`, by `attendanceTime`. |
| `visits_completed` | Visits with `checkOutTime` in the period. |
| `new_customers` | Customers with `createdAt` in the period. |
| `orders_taken` | Orders with `orderTime` in the period. |
| `order_amount` | Sum of those orders' `totalAmount`, formatted to two decimal places. |

For weekly or monthly reports, `employees_present` is the number of **distinct
employees across the whole period**, not the sum of daily attendance counts.
Visits are counted by checkout time, not check-in time.

The approved template BODY must contain **all and only** the variables for its
report type. Use either named placeholders or numbered placeholders, never a
mixture. For numbered templates, this table defines the exact order:

| Report type | Variables in positional order |
| --- | --- |
| `BUSINESS_SUMMARY` | `company_name`, `report_date`, `employees_present`, `visits_completed`, `new_customers`, `orders_taken`, `order_amount` |
| `ATTENDANCE` | `company_name`, `report_date`, `employees_present` |
| `VISITS` | `company_name`, `report_date`, `visits_completed` |
| `ORDERS` | `company_name`, `report_date`, `orders_taken`, `order_amount` |

Named placeholders must use the exact lowercase names shown, such as
`{{company_name}}`; camelCase names such as `{{companyName}}` are not
supported by this sender. Numbered placeholders must be consecutive, starting
at `{{1}}`. Parameters are text and each is limited to 1,024 characters.
Dynamic headers, media headers, and dynamic buttons are not supported.

### Example business-summary BODY

Submit a template like this in Meta WhatsApp Manager, with appropriate sample
values, then wait for Meta approval:

```text
Hi {{company_name}},

Here is your business report for {{report_date}}:

Employees present: {{employees_present}}
Visits completed: {{visits_completed}}
New customers: {{new_customers}}
Orders taken: {{orders_taken}}
Total order amount: {{order_amount}}
```

For a numbered template, replace those placeholders, in order, with `{{1}}`
through `{{7}}`. Meta determines template approval and category; this example
does not guarantee approval. The stored `messageText` is an audit summary and
may not be identical to the approved BODY rendered by Meta.

## 5. Sender and WhatsApp template setup

The report-type catalog is shared across hosts. A super admin chooses one
template name, language, and sender mode **per report type**, not per schedule:

- `WORKDESK24`: use the designated Workdesk24 host's WhatsApp account.
- `HOST`: use the report host's own WhatsApp account.

For `HOST`, every participating host must have the same catalog template name
and language approved, synced, and locally enabled on its own account. For
`WORKDESK24`, those requirements apply to the designated platform host. Template
names and languages are not automatically copied between Meta accounts.

1. Complete [WhatsApp setup](./whatsapp.md), including Meta permissions,
   callback verification, webhook subscription, and the sender's connected and
   enabled WhatsApp configuration.
2. Create and obtain approval for the desired template in the **sender's**
   Meta account. Use the exact parameter set from section 4.
3. As a full admin of the sender host, call
   `POST /api/v1/admin/whatsapp/templates/sync`, then `/templates/list`, and
   enable the intended template using `/templates/update`:

   ```json
   { "templateId": 1, "isEnabled": true }
   ```

4. If using `WORKDESK24`, as super admin call
   `POST /api/v1/superadmin/report-schedules/settings/save` with the actual
   platform host ID:

   ```json
   { "platformHostId": 1 }
   ```

5. As super admin, save the catalog entry at
   `POST /api/v1/superadmin/report-schedules/report-types/save`:

   ```json
   {
     "reportType": "BUSINESS_SUMMARY",
     "templateName": "daily_business_report",
     "languageCode": "en_US",
     "senderType": "WORKDESK24",
     "isEnabled": true
   }
   ```

   Choose `HOST` instead if each tenant will send from its own account. The
   template name must contain only lowercase letters, digits, or underscores.
6. Confirm the entry appears to host admins through
   `POST /api/v1/admin/report-schedules/report-types/list`.

The selected sender host, template name, language, destination, and period
are captured when an occurrence is discovered. Updating the catalog later
does not change those execution snapshots. The selected sender's current
configuration and template approval/local enablement are checked again at
submission time.

## 6. Schedule setup and APIs

Paths in this section are relative to `/api/v1/admin/report-schedules`.

| Endpoint | Body / purpose |
| --- | --- |
| `/report-types/list` | `{}`; list enabled catalog entries. |
| `/save` | Create or update a schedule, including optional recipients. |
| `/list` | Optional `reportType`, `frequency`, `isEnabled`, `page`, `limit`, `sort`. |
| `/get` | `{ "id": 1 }`; schedule and recipients. |
| `/updateStatus` | `{ "id": 1, "isEnabled": false }`. |
| `/delete` | `{ "id": 1 }`; soft-delete the schedule. |
| `/recipients/save` | `scheduleId` and a `recipient` object. |
| `/recipients/updateStatus` | `scheduleId`, `recipientId`, `isEnabled`. |
| `/recipients/delete` | `scheduleId`, `recipientId`; soft-delete the recipient. |

### Create a daily business report

`POST /api/v1/admin/report-schedules/save`

```json
{
  "reportType": "BUSINESS_SUMMARY",
  "frequency": "DAILY",
  "scheduleTime": "18:00",
  "timeZone": "Asia/Kolkata",
  "reportFilters": {},
  "isEnabled": true,
  "recipients": [
    {
      "recipientName": "Operations",
      "recipientPhone": "+12025550123",
      "isEnabled": true
    }
  ]
}
```

Replace the example phone with an authorized recipient's valid international
E.164 number. Add `recipientUserId` only for an existing user belonging to the
authenticated host; the phone remains required. A recipient can instead be a
custom number. A save request can include up to 100 recipients.

The response `data.scheduleId` identifies the schedule. If `isEnabled` is
omitted on schedule save, it defaults to `false`; recipient `isEnabled`
defaults to `true`. `reportFilters` can currently only be `{}`.

For a weekly schedule, use `"frequency": "WEEKLY"` and add
`"dayOfWeek": 1` for Monday. For a monthly schedule, use
`"frequency": "MONTHLY"` and add `"dayOfMonth": 31`. Do not send those fields
for other frequencies.

To update, submit the complete schedule data with its numeric `id`. Supplied
recipient entries with an `id` are updated and entries without an `id` are
created; omitted recipients are **not** removed. Manage them explicitly using
the recipient endpoints. For example:

```json
{
  "scheduleId": 1,
  "recipient": {
    "recipientPhone": "+12025550123",
    "recipientName": "Operations",
    "isEnabled": true
  }
}
```

Disabling a schedule or recipient prevents unsent executions from being
claimed or submitted. It cannot retract a WhatsApp request already submitted.
Deletion is soft and execution history is retained.

### Super-admin catalog APIs

All paths are relative to `/api/v1/superadmin/report-schedules`.

| Endpoint | Body / purpose |
| --- | --- |
| `/report-types/list` | `{}`; list catalog entries. |
| `/report-types/save` | `reportType`, `templateName`, `languageCode`, `senderType`, `isEnabled`. |
| `/settings/get` | `{}`; retrieve the platform sender host setting. |
| `/settings/save` | `{ "platformHostId": 1 }`; select an existing host. |

## 7. Execution history and retry APIs

Paths are relative to `/api/v1/admin/report-schedules/executions`; all data is
scoped to the authenticated host.

| Endpoint | Body / purpose |
| --- | --- |
| `/list` | Optional `scheduleId`, `reportType`, `status`, `recipientId`, `recipientPhone`, `startDate`, `endDate`, `page`, `limit`, `sort`. |
| `/get` | `{ "id": 1 }`; execution, current linked Meta message ID, and attempt history. |
| `/retry` | `{ "id": 1 }`; queue an eligible definite failure. |

For `/list`, `startDate` and `endDate` are inclusive Unix-second filters on
`scheduledFor`; `sort` is `ASC` or `DESC` by ID. Default page and limit are
`1` and `20`; the maximum limit is `100`.

Example:

```json
{
  "scheduleId": 1,
  "status": "FAILED",
  "page": 1,
  "limit": 20,
  "sort": "DESC"
}
```

The retry endpoint only schedules work for a future worker pass. It does not
send synchronously. An execution must be `FAILED`, below the three-attempt
limit, and have an enabled schedule, recipient, and catalog type. If it has a
WhatsApp transaction, that transaction must also be a definite retryable
failure. `SENT`, `DELIVERED`, `READ`, and `UNKNOWN` cannot be retried through
this endpoint. Generic WhatsApp message retry is also blocked for scheduled
report transactions.

For failures before submission, `/executions/get` and the attempt history expose
the processing stage and safe, recognized failure reason in `errorMessage`.
Worker logs contain the same reason under `errorReason`. Database errors include
the MySQL error code when available, but not raw SQL. Unexpected exception
details are withheld because they can contain credentials or customer data;
the stage is still recorded. Meta rejection codes remain available on the linked
WhatsApp transaction. Historical generic failures cannot be reconstructed.

## 8. Processing, statuses, and recovery

Every 15 minutes, the registered report job:

1. Discovers up to 100 due schedules of implemented report types. Each
   discovery locks and rechecks a schedule, snapshots the enabled recipients,
   creates executions, and advances `nextRunAt` in one database transaction.
   A schedule with no enabled recipients still advances.
2. Recovers up to 100 stale sends and claims up to 100 eligible executions.
   Claims use a worker ID and a five-minute lease.
3. Generates and stores the text and template parameters. It then atomically
   links a new WhatsApp transaction before making the external request.
4. Uses the existing webhook processor to synchronize later delivery events
   and attempt history.

The `(scheduleId, scheduledFor, recipientId)` unique constraint prevents
duplicate occurrence records. Database locking, worker fencing, unique
execution/transaction links, and retry eligibility checks reduce duplicate
submissions across workers. They do **not** guarantee exactly-once delivery
across a network failure.

| Execution status | Meaning / expected action |
| --- | --- |
| `PENDING` | Created and waiting for an eligible worker. |
| `PROCESSING` | Claimed for generation; an expired claim can be reclaimed. |
| `SENDING` | Linked to a WhatsApp transaction; submission may be in progress. |
| `SENT` | Meta accepted the request; this does not mean delivered. |
| `DELIVERED` | Meta reported delivery through the existing webhook. |
| `READ` | Meta reported that the message was read. |
| `FAILED` | Processing or a definite delivery attempt failed; retry only if eligible. |
| `UNKNOWN` | A stale send has an unresolved outcome; do not blindly resend. |

Eligible definite failures have a minimum backoff of one minute after the
first attempt and two minutes after the second, with at most three total
attempts. They are processed on a subsequent 15-minute report job run, and
worker delays or backlog may extend the wait. Generation failures also consume
attempts. A disabled schedule, recipient, or report type is not eligible for
processing.

If the worker crashes or times out after Meta might have accepted a message,
the stale `SENDING` record is reconciled from the linked transaction where
possible; otherwise it becomes `UNKNOWN`. A late matching transaction or
webhook update can resolve it. If the Meta message ID was never saved, webhook
matching may be impossible. Investigate with Meta and an operator; there is
currently **no API to force-retry an `UNKNOWN` execution**. Do not manually
change its database status merely to trigger a resend.

An event for an earlier attempt is recorded against that attempt and does not
replace a newer linked transaction's status. An earlier delivery received
before a retry is submitted fences that retry. Out-of-order and duplicate
events are handled by the existing WhatsApp status processing.

## 9. Database and migrations

Schema definitions are under `src/models/schemas/`; the tagged
[`ScheduledReportExecutionSchemaV1.ts`](../src/models/schemas/ScheduledReportExecutionSchemaV1.ts)
defines the original schedule, recipient, execution, and attempt fields.
`ScheduledReportExecutionSchemaV2.ts` adds the persisted `messageParameters`
snapshot.

| Table | Purpose |
| --- | --- |
| `wd_scheduled_report_types` | Shared report-type/template/sender catalog. |
| `wd_scheduled_report_settings` | The designated Workdesk24 sender host. |
| `wd_report_schedules` | Host schedules, recurrence, state, and next occurrence. |
| `wd_report_schedule_recipients` | Host-owned schedule recipients. |
| `wd_report_executions` | One recipient/occurrence, period, snapshots, status, and current WhatsApp link. |
| `wd_report_execution_attempts` | Claim and send attempt history. |
| `wd_whatsapp_transactions` | Existing WhatsApp transactions, including report metadata and sender ownership. |

The new migrations are:

1. `20270101090000-create-scheduled-report-catalog`
2. `20270101091000-create-scheduled-report-executions`
3. `20270101092000-add-whatsapp-sender-host`
4. `20270101093000-add-scheduled-report-message-parameters`

Review the **complete** existing migration chain before running migrations.
MySQL DDL is not transactional, and automatic rollback of report history is
intentionally blocked. The sender-host migration changes WhatsApp transaction
foreign keys and makes `senderHostId` mandatory. It requires a coordinated
maintenance deployment: old application instances cannot insert transactions
after that change. Back up the database, test the migration and recovery plan
on a representative non-production copy, and coordinate all API and worker
instances before applying it.

## 10. Running and monitoring

Prerequisites include the existing MySQL configuration, a shared Redis
connection, and the WhatsApp environment and secrets described in
[WhatsApp setup](./whatsapp.md). Do not put credentials in the collection,
source code, or logs.

The report scheduler and processor both check:

```text
WHATSAPP_ENABLED=true
SCHEDULED_REPORTS_ENABLED=true
```

Use the correct environment for the API, scheduler, and worker. The scheduler
and worker both need the two flags; the WhatsApp API and webhook processing
also require the existing WhatsApp settings. The scheduler and worker must use
the intended shared Redis, and the worker must use the intended MySQL database.
Set the flags in the process environment or secret manager, not in source.
For local use, the scheduler and worker also load `.env`. The scheduler logs
whether it registered `process-scheduled-reports` or removed it because a flag
was not enabled. A successful registration command alone does not mean the
report scheduler was enabled. `REDIS_URL`, when set, takes precedence over
the individual Redis host, port, and database settings.

After deployment and migration review:

```bash
npm run build
npm run scheduler
npm run worker
```

`npm run scheduler` registers the repeatable jobs and exits; `npm run worker`
is the long-running worker process. Run them according to the deployment
platform's process configuration. Re-run scheduler registration after deploying
the 15-minute interval or changing the flags: when either flag is not `true`,
it removes the report job scheduler.
Disabling the flags does not delete schedules or history.

Monitor the report queue, worker errors, `FAILED` and `UNKNOWN` executions,
WhatsApp transactions, and pending webhook events. The worker's
`/api/health/live` endpoint reports worker, Redis, and database health. Logs
include report identifiers and transaction status; do not log phone numbers,
access tokens, decrypted credentials, or message contents. Execution snapshots
and WhatsApp payloads remain in the database and need appropriate access and
retention controls.

### Troubleshooting

| Symptom | Checks |
| --- | --- |
| No execution exists | Report type is implemented and enabled; schedule is enabled and due; recipient is enabled; platform sender host is set when required; both flags, scheduler registration, worker, Redis, and MySQL are healthy. |
| Execution stays `PENDING` | Confirm a report worker is running, both flags are set on it, and schedule, recipient, and catalog entry are enabled. |
| Processing failed | Inspect execution attempt history and worker logs; verify host data, sender configuration, template name/language/parameters, Meta approval, local template enablement, and token validity. |
| `SENT` but not `DELIVERED` | `SENT` means accepted, not delivered. Check Meta, webhook subscription, signed webhook processing, and the worker's webhook job. |
| `UNKNOWN` | Investigate the original transaction and Meta outcome; do not resend automatically. |
| Unexpected totals | Check the timezone and period, late sync or edits, deleted records, and the metric definitions in section 4. |

## 11. Validation and outstanding work

Useful repository checks include:

```bash
npm run build
npm run test:reporting
node --test --require ts-node/register/transpile-only \
  tests/notifications/whatsapp-service.unit.test.js \
  tests/notifications/whatsapp-routes.unit.test.js \
  tests/notifications/whatsapp-webhook.unit.test.js
```

The MySQL integration tests use mocked Meta calls and require an explicitly
configured **isolated disposable MySQL socket**. They create and drop test
databases; do not point them at production or a shared database. The report
tests use `SCHEDULED_REPORT_TEST_MYSQL_SOCKET`; the WhatsApp tests use
`WHATSAPP_TEST_MYSQL_SOCKET`. See the test files under `tests/reporting/` and
`tests/notifications/` for the precise prerequisites.

Existing tests cover discovery concurrency, tenant isolation, message snapshots,
retry and webhook ordering, and a business-summary flow with mocked Meta. A
live Redis deployment, Meta approval, real message delivery, production
configuration, and the complete migration chain require separate environment
validation.

Outstanding work includes the `TARGETS` handler and accurate scheduled-cutoff
target calculations, report-specific filters if required, and full production
verification. Do not enable target schedules expecting delivery until that
handler is implemented and tested.

# WhatsApp Business Cloud API

The integration is disabled unless `WHATSAPP_ENABLED=true`. Set the same value
on the API and worker services; worker startup registers or removes the webhook
processing scheduler. Only full tenant administrators can use the admin APIs.
Team leaders and read-only support sessions cannot use them.

## Deployment

1. Review the existing migration state and deployment instructions before
   applying `20261231160000-create-whatsapp-tables`. In particular, follow the
   existing employee-target migration precautions. MySQL DDL is not
   transactional; test the migration and its restart behavior on the deployed
   MySQL version. Automatic rollback is blocked to protect message history.
2. Set `WHATSAPP_ENCRYPTION_KEY` to a secret, base64-encoded random 32-byte key.
   Keep it stable and backed up securely: losing or changing it makes existing
   stored credentials unreadable. Key rotation is not automated.
3. Configure `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN` and optionally
   `META_GRAPH_API_VERSION` using your secret manager. The version must be
   supported by Meta; it can also be supplied per host configuration.
4. Deploy the API and worker, enable `WHATSAPP_ENABLED` on both, and confirm the
   worker scheduler registered `process-whatsapp-webhooks`. Monitor failed jobs
   and pending webhook events. Use the same Redis and database as the API.
5. In the Meta Developer Console, configure the WhatsApp product and webhook
   callback `https://<backend>/api/v1/webhooks/whatsapp` with the verification
   token, subscribe to message status updates, and ensure the app, business
   account, phone number and permissions are correctly associated.

Use credentials with access only to the intended business account. Never place
them in source control or Postman collections. A credential previously present
in the standalone test script must be revoked and rotated; removing it from the
current file does not remove it from Git history.

## Admin API

All paths below are under `/api/v1/admin/whatsapp`, use POST, and require the
existing admin authentication and CSRF cookie/header. The host is taken from
the authenticated session, not the request body. See the WhatsApp folder in
`Workdesk24_API.postman_collection.json` or import the standalone
`WhatsApp_API.postman_collection.json`, organized into configuration,
templates, messages, and public webhooks. Set its variables using a local
Postman environment; keep credentials and tokens out of shared exports.

| Endpoint | Body |
| --- | --- |
| `/configuration/save` | `businessAccountId`, `phoneNumberId`, `displayPhoneNumber`, `apiVersion`, optional `accessToken`, `tokenExpiresAt` and `isEnabled` |
| `/configuration/get` | `{}` |
| `/configuration/test` | `{}` |
| `/configuration/disconnect` | `{}` |
| `/templates/sync` | `{}` |
| `/templates/list` | Optional `templateName`, `metaStatus`, `isEnabled`, `languageCode`, `templateCategory` |
| `/templates/get` | `templateId` |
| `/templates/update` | `templateId`, boolean `isEnabled` |
| `/messages/send` | `recipientPhone`, `templateName`, `languageCode`, `parameters` array or named object, `purpose`; optional `referenceType`, `referenceId` |
| `/messages/list` | Optional Unix-second `startDate`/`endDate`, `recipientPhone`, `recipientUserId`, `templateId`, `status`, `purpose`, `referenceType`, `referenceId`, `page`, `limit`, `sort` (`ASC`/`DESC` by ID) |
| `/messages/get` | `transactionId` |
| `/messages/retry` | `transactionId` |

Save a configuration with a token, test it, then save again with
`isEnabled: true` and no token to preserve the existing token. The other
configuration fields remain required. Disconnecting preserves templates and
transactions. A phone number ID can belong to only one host at a time. Changing
the business account disables existing templates and marks their Meta status
unknown until they are synchronized again. An explicit Meta authorization
failure during a configuration test marks it `ERROR` and disables it; a
transient provider failure does not.

Sync templates, then explicitly enable those intended for use. Sending requires
both `APPROVED` Meta status and local enablement. Recipients use international
E.164 format. BODY parameters support positional text arrays and named text
objects. Templates requiring dynamic headers, media, or dynamic buttons are
rejected. Do not pass credentials or other secrets as message parameters:
payloads are stored for audit and troubleshooting.

For a positional BODY such as `Hi {{1}}, report for {{2}}`, send:

```json
{ "parameters": ["Example Ltd", "31 December"] }
```

For a named BODY such as `Hi {{company_name}}, report for {{report_date}}`, send:

```json
{ "parameters": { "company_name": "Example Ltd", "report_date": "31 December" } }
```

These are fragments of the `/messages/send` request; include the other
required fields from the API table. Names must match the Meta template exactly;
missing, extra, mixed-format, and non-text parameters are rejected. Templates
without BODY parameters continue to use an empty array `[]`. Manually retrying
a definite failure preserves its original parameter format and values.

An accepted message is recorded as `SENT`, not delivered. The webhook updates
delivery and read status asynchronously. A definite failure can be retried
manually, creating a new transaction. A timeout, server failure, malformed
provider response or local persistence failure can leave an outcome unknown and
the transaction in `PROCESSING`: **do not automatically retry**. Investigate
the provider and logs before any manual action. A crash between Meta acceptance
and saving its message ID can require manual reconciliation.

Other modules can call `notificationFacade.sendWhatsAppTemplateMessage` with a
trusted host ID and the typed payload, or use the centralized WhatsApp service.
No automatic business notifications are enabled by this integration.

## Webhooks and operational limits

The public GET endpoint performs Meta challenge verification; public POST
requires an `X-Hub-Signature-256` signature over the exact raw request bytes.
Accepted status events are stored in MySQL before responding. The worker
processes matching transactions every minute, up to 1,000 per run. Events
without a matching phone-number/message-ID pair remain pending for later
reconciliation; status events are deduplicated and older events do not regress
newer status. The worker must be running for statuses to advance.

WhatsApp admin request and response bodies are omitted from API logs. Message
payload snapshots and webhook events are nevertheless stored in the database
for troubleshooting and require suitable database access and retention
controls. Non-status webhook payloads are not processed.

Automated tests use mocked Meta calls. Live Meta permissions, subscription,
template approval, delivery, and the deployed database/worker configuration
must be checked separately with authorized test credentials and recipients.

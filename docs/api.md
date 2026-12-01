# API reference

Every route the backend serves is written down here with an example request and response, so the website and the iOS app can be built against it.

The base URL for local development is `http://localhost:3000`. Every request and response body is JSON (`application/json`). Routes that take a body say so in their **Request** part; routes that take none say "No body".

Dynamic path segments keep the name of their Next.js folder, for example `/api/tasks/[id]`.

Sign up, log in, forgot password, and log out are handled by Supabase Auth in the browser, which issues the access token every protected route expects. There are no sign up, log in, password reset, or refresh routes here. (Requesting a reset link and choosing a new password both happen in the browser through `/forgot-password` and `/reset-password`; Supabase emails the link with `/reset-password` as its redirect target.)

When a route is added, removed, or changed, update this file in the same pull request. `src/app/api/api-doc.test.ts` reads the route files under `src/app/api` and fails when they disagree with this file, so the doc cannot drift silently.

## Routes

### `GET /api/health`

Reports whether the app can reach its PostgreSQL database, and whether the Supabase Auth project it talks to still requires email confirmation. Clients can use it as a readiness probe before calling any other route; releases check `emailConfirmationRequired` here (see the README's authentication section).

- **Method**: `GET`
- **Path**: `/api/health`

**Request**

No body.

```bash
curl http://localhost:3000/api/health
```

**Response**

`200` — the database answered the query. `emailConfirmationRequired` — whether the Supabase project enforces confirming the email address at sign up — is `true` when Supabase answers without autoconfirming, `false` when it signs users up without a confirmation email, and `null` when the check could not be made. Release checks expect `true` before real students sign up:

```json
{
  "status": "ok",
  "emailConfirmationRequired": true
}
```

`503` — the database is unreachable:

```json
{
  "status": "error"
}
```

Note: the confirmation check is read from Supabase's public auth settings endpoint and cached in memory for five minutes, so a freshly flipped dashboard switch can take up to five minutes to show.

### `GET /api/auth/me`

Returns the currently authenticated user from the Supabase Auth bearer token in `Authorization`. The first request from a new Supabase account also creates the app's own user row for it.

- **Method**: `GET`
- **Path**: `/api/auth/me`

**Request**

No body. Send an `Authorization` header with the access token Supabase Auth issued at sign up or log in.

```bash
curl -i http://localhost:3000/api/auth/me \
  -H "Authorization: ******"
```

**Response**

`200` — token verified:

```json
{
  "id": 1,
  "email": "student@example.com"
}
```

`401` — token missing, malformed, invalid, or expired:

```json
{
  "error": "Unauthorized"
}
```

`401` — a student who has turned two factor on sent a password-only token (they have not answered the code yet). Every protected route answers this with the plain body above and passes no data; this route is the one that also says what is missing, so the website and the iOS app can show the code screen instead of a dead session:

```json
{
  "error": "Two factor code required",
  "code": "mfa_required"
}
```

### `POST /api/ask`

Answers a question about the student's classes using only the passages Priority retrieves from the student's saved syllabi, Canvas assignments (including their scores), and grade setup class details. For each question, the question and up to 8 retrieved passages from the student's own data are sent to the AI provider. When the AI can support an answer from those passages, each source it cites is built server-side from the matched passage: the source identifies the passage, and the `quote` is an excerpt the AI copied from it, verified to appear in the passage before being returned. A `found: false` response is a best effort: it means the AI could not support an answer from the matched data, not a guarantee that the data lacks it.

Logging: every question that reaches the answering step is stored against the student's account for the team's accuracy study. Each row keeps the question, the outcome (`found`, `not-found`, `failed`, or `cap-reached`), the answer when the outcome is `found`, the exact sources shown to the student for that answer, the course the question was scoped to, and the time. Rows are deleted with the account. Questions that produce a 502 or 503 response are recorded too; validation errors and questions for a course that is not the student's current course are not.

Daily limit: each student can ask at most 30 `Ask my classes` questions per day, counted in `America/New_York` campus time so the limit resets at midnight there. Both a supported answer and a `found: false` response count as a use; a failed or monthly-cap-blocked call is refunded and costs nothing; a question that fails validation — a blank or over-length one answers `400` before the limit is even touched — or names a course that is not the student's current course never consumes a use. (The app-wide monthly AI budget is separate and still applies.)

- **Method**: `POST`
- **Path**: `/api/ask`

**Request**

JSON body with:

- `question` (string, 1–500 characters) — the student's question.
- `courseId` (string, optional) — when given, only that course's data is searched.

```bash
curl -i -X POST http://localhost:3000/api/ask \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "Content-Type: application/json" \
  -d '{"question":"When is homework 3 due?","courseId":"course-id"}'
```

**Response**

`200` — the AI supported an answer from the retrieved passages; every source is one of the passages Priority retrieved and its `quote` is a verified excerpt of that passage, possibly from anywhere inside it:

```json
{
  "found": true,
  "answer": "Homework 3 is due Friday, October 23 at 11:59 PM.",
  "sources": [
    {
      "n": 2,
      "kind": "assignment",
      "courseId": "course-id",
      "courseName": "Data Structures",
      "source": {
        "assignmentId": "assignment-id",
        "title": "Homework 3",
        "htmlUrl": "https://canvas.example.edu/courses/1/assignments/3"
      },
      "quote": "due Fri Oct 23, 2026 11:59 PM"
    }
  ]
}
```

The `kind` is `syllabus`, `assignment`, or `class-details`. The `source` object for a syllabus is `{ "fileName": "syllabus.pdf", "start": 0, "end": 45 }`, for an assignment `{ "assignmentId": "assignment-id", "title": "Homework 3", "htmlUrl": "https://..." }`, and for class details `{ "fields": ["instructor"] }`. If any cited excerpt had not appeared in its passage, the whole reply is rejected and the request returns `502`.

`200` — the AI could not support an answer from the syllabus and Canvas data Priority retrieved; this is a best effort, not a guarantee the data lacks it:

```json
{
  "found": false,
  "message": "Priority couldn't find that in your syllabus or Canvas data."
}
```

`400` — invalid body or a question outside the 1–500 character bound:

```json
{
  "error": "Invalid body"
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the given `courseId` is not a current course belonging to the student:

```json
{
  "error": "Current course not found."
}
```

`429` — the student's 30 `Ask my classes` questions for this New York day are used up; the `Retry-After` header carries the number of seconds until the next midnight in New York, after which a question can be asked again:

```json
{
  "error": "You've used today's 30 Ask my classes questions. You can ask again after midnight New York time.",
  "limit": 30
}
```

`503` — the AI budget cap for this month has been reached:

```json
{
  "error": "Priority's AI budget for this month is used up, so it couldn't answer. Try again later."
}
```

`502` — any other AI failure, including a retrieved-data read failure, a reply the strict parser rejected, or a cited excerpt that did not appear in its passage:

```json
{
  "error": "Priority couldn't answer that right now. Try again."
}
```

### `POST /api/account/delete`

Deletes the currently authenticated account after confirming its password. The password is checked against Supabase Auth, and the Supabase auth user is deleted along with the app's own user row so the email can sign up again.

- **Method**: `POST`
- **Path**: `/api/account/delete`

**Request**

Send an `Authorization` bearer token and the account password in the JSON body.

```json
{
  "password": "your-password"
}
```

**Response**

`200` — account deleted:

```json
{
  "deleted": true
}
```

`400` — password is missing or invalid:

```json
{
  "error": "Password is required."
}
```

`401` — token missing, invalid, expired, or account no longer exists:

```json
{
  "error": "Unauthorized"
}
```

`403` — password is incorrect:

```json
{
  "error": "Password is incorrect."
}
```

`429` — too many wrong passwords for this account; the `Retry-After` header carries the seconds remaining:

```json
{
  "error": "Too many password attempts."
}
```

`500` — the deletion could not be finished. Either the app's own row could not be removed (nothing was deleted):

```json
{
  "error": "Could not delete your account. Try again."
}
```

or the row was removed but the Supabase auth account could not be deleted, so the data is gone while the login remains:

```json
{
  "error": "Your data was deleted, but your account is still there. Try again."
}
```

### `GET /api/account/two-factor/status`

Reports whether the student has two factor sign in on and how many unused recovery codes remain. Two factor is optional: every student who never turned it on is verified with the password alone and is unaffected by the gate this feature adds.

- **Method**: `GET`
- **Path**: `/api/account/two-factor/status`

**Request**

No body. Send an `Authorization` header with the Priority bearer token.

```bash
curl -i http://localhost:3000/api/account/two-factor/status \
  -H "Authorization: Bearer supabase-access-token"
```

**Response**

`200` — current two factor state. `recoveryCodesLeft` counts the codes that have not been used yet, and is `0` whenever two factor is off:

```json
{
  "enabled": true,
  "recoveryCodesLeft": 8
}
```

`401` — token missing, invalid, or expired, or a two factor student with a password-only token (see the note under `GET /api/auth/me`):

```json
{
  "error": "Unauthorized"
}
```

### `POST /api/account/two-factor/enable`

Turns two factor sign in on after the student scanned the QR code and verified a six digit code from their authenticator app. Requires an `aal2` token — the session that verified the factor at Supabase — and confirms a verified TOTP factor exists there before switching the flag on. Answers with the ten recovery codes exactly once in plaintext; only SHA-256 hashes of the normalized codes are stored, and nothing is logged.

- **Method**: `POST`
- **Path**: `/api/account/two-factor/enable`

**Request**

No body. Send an `Authorization` header with the `aal2` token the browser held after the code check.

```bash
curl -i -X POST http://localhost:3000/api/account/two-factor/enable \
  -H "Authorization: Bearer supabase-aal2-access-token"
```

**Response**

`200` — two factor is on. The ten codes are shown once; each works a single time as a sign-in path when the authenticator app is lost:

```json
{
  "recoveryCodes": [
    "m7vj-m4l2-q5",
    "3xlw-bhnp-6k",
    "…9 more…"
  ]
}
```

`401` — no valid session, or the token has not been through the second factor:

```json
{
  "error": "Unauthorized"
}
```

`400` — no verified TOTP factor exists at Supabase:

```json
{
  "error": "No verified authenticator app was found. Scan the QR code and verify it first."
}
```

`409` — two factor is already on:

```json
{
  "error": "Two factor sign in is already on."
}
```

### `POST /api/account/two-factor/recover`

The one route a student may call with a password-only token: it accepts one of the recovery codes instead of the authenticator code, for when the app is lost. Acceptance turns two factor off for the whole account. The code is normalized (lowercase, spaces and dashes ignored) and claimed atomically under a per-user lock, and the account must still have two factor on at the moment of the claim, so codes left over from an earlier setup can never act. A used code answers `400` forever. On success the TOTP factors are deleted at Supabase, the two factor flag is cleared, and the remaining codes are discarded, so the student continues the log in without the second factor and can set it up again later. Five wrong codes in 15 minutes per account rate-limit the route.

- **Method**: `POST`
- **Path**: `/api/account/two-factor/recover`

**Request**

JSON body with one recovery code exactly as a student could type it:

- `code` (string) — e.g. `m7vj-m4l2-q5`

```bash
curl -i -X POST http://localhost:3000/api/account/two-factor/recover \
  -H "Authorization: Bearer supabase-password-only-access-token" \
  -H "Content-Type: application/json" \
  -d '{"code":"m7vj-m4l2-q5"}'
```

**Response**

`200` — the code was accepted and two factor is now off entirely:

```json
{
  "recovered": true
}
```

`400` — the code is wrong, already used, from an earlier setup, belongs to another account, was not part of the body, or the body is not valid JSON:

```json
{
  "error": "That recovery code is not right."
}
```

`401` — no valid token (the Supabase token is still required even here):

```json
{
  "error": "Unauthorized"
}
```

`429` — more than five wrong codes in 15 minutes; the `Retry-After` header carries the seconds remaining:

```json
{
  "error": "Too many recovery code attempts. Try again later."
}
```

`500` — the factors could not be deleted at Supabase; nothing was consumed, so the same code still works for a retry:

```json
{
  "error": "Two factor could not be turned off right now. Try again shortly."
}
```

### `POST /api/account/two-factor/disable`

Turns two factor sign in off from Settings. Requires an `aal2` token and a current six digit code: Supabase is asked once more, acting as the student with their own token, whether the code passes, so only the person who can still answer the authenticator turns it off. Only then are the TOTP factors deleted at Supabase through the admin API, the two factor flag cleared, and any remaining recovery codes removed — all of it serialized per account under one lock.

- **Method**: `POST`
- **Path**: `/api/account/two-factor/disable`

**Request**

Send an `Authorization` header with the `aal2` token the browser already holds (it was issued after the last code check) and one current code in the JSON body:

- `code` (string) — exactly six digits, from the authenticator app

```bash
curl -i -X POST http://localhost:3000/api/account/two-factor/disable \
  -H "Authorization: Bearer supabase-aal2-access-token" \
  -H "Content-Type: application/json" \
  -d '{"code":"123456"}'
```

**Response**

`200` — two factor is off:

```json
{
  "disabled": true
}
```

`400` — the code is missing, not six digits, or wrong (nothing was changed):

```json
{
  "error": "That code is not right. Try again."
}
```

`401` — no valid session, or the token has not been through the second factor:

```json
{
  "error": "Unauthorized"
}
```

`500` — the code could not be checked with Supabase, or Supabase refused to delete the factors; nothing was changed:

```json
{
  "error": "Could not check the code with the authenticator service. Try again."
}
```

```json
{
  "error": "Could not turn two factor off. Try again."
}
```

### `GET /api/notifications/preferences`

Returns the authenticated student's notification toggles and the nightly reminder time. Times and days are in New York time.

- **Method**: `GET`
- **Path**: `/api/notifications/preferences`

**Request**

No body. Send an `Authorization` header with the Priority bearer token.

```bash
curl -i http://localhost:3000/api/notifications/preferences \
  -H "Authorization: Bearer opaque-bearer-token"
```

**Response**

`200` — the saved preferences. `notifyTonight` controls the "Tonight" nudge, `notifyGradePosted` the "Grade posted" message, and `notifyDueTomorrow` the "Due tomorrow" message; each is delivered on one channel per student as described under "Notification delivery: one channel per student". `nightlyReminderTime` is a zero-padded `HH:MM` string used by the nightly reminder job:

```json
{
  "notifyTonight": true,
  "notifyGradePosted": true,
  "notifyDueTomorrow": true,
  "nightlyReminderTime": "20:00"
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `PATCH /api/notifications/preferences`

Updates some or all of the notification preferences. Only the fields present in the body are changed; the others are left as they are.

- **Method**: `PATCH`
- **Path**: `/api/notifications/preferences`

**Request**

JSON body with any subset of:

- `notifyTonight` (boolean) — whether the student gets the "Tonight" nudge
- `notifyGradePosted` (boolean) — whether the student gets the "Grade posted" message
- `notifyDueTomorrow` (boolean) — whether the student gets the "Due tomorrow" message
- `nightlyReminderTime` (string) — `HH:MM` between `00:00` and `23:59`, New York time

```bash
curl -i -X PATCH http://localhost:3000/api/notifications/preferences \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "Content-Type: application/json" \
  -d '{"notifyTonight":false,"nightlyReminderTime":"21:30"}'
```

**Response**

`200` — the preferences after the update, same shape as `GET`:

```json
{
  "notifyTonight": false,
  "notifyGradePosted": true,
  "notifyDueTomorrow": true,
  "nightlyReminderTime": "21:30"
}
```

`400` — an unknown field, a non-boolean toggle, or an invalid `nightlyReminderTime` (wrong format or outside `00:00`–`23:59`):

```json
{
  "error": "Send notifyTonight, notifyGradePosted and notifyDueTomorrow as true or false, and nightlyReminderTime as HH:MM from 00:00 to 23:59."
}
```

`400` — the body is not valid JSON or not an object:

```json
{
  "error": "Invalid JSON body."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### Notification delivery: one channel per student

Every automatic notification — the "Tonight" and "Due tomorrow" nightly reminders and the "Grade posted" message — reaches a student on exactly one channel. Apple push comes first: when the server has Apple push configured and the student has at least one registered device, the message goes to all of their registered devices (an iPhone and an iPad both get it; that still counts as one channel) and their web subscriptions receive nothing. The website is only the fallback: it is used when Apple push is not configured on the server, when the student has no registered device, or when in the same send every registered device turned out to be gone (Apple reported each token dead, so the rows were removed and no Apple send could still arrive). A transient Apple failure never falls back to the website, because a timed-out push may still be delivered — a duplicate push is worse than a missed one, so that message is simply lost for that student. Turning notifications off in iOS Settings does not change the channel: the app is still registered, so the student stays on the Apple channel and Apple still accepts the push, whether or not the operating system shows it. `sent` always means the push service accepted the message for delivery — never that the student saw or was shown it. The test routes `POST /api/push/test` and `POST /api/devices/test` are explicit checks of one channel and always send to their own channel only. See `POST /api/push/subscriptions` and `POST /api/devices` for how each channel is registered.

### `GET /api/push/public-key`

Returns the server's VAPID public key, for the browser to subscribe against (the website fetches this in Settings instead of baking the key into the bundle).

- **Method**: `GET`
- **Path**: `/api/push/public-key`

**Request**

No body. Send an `Authorization` header with the Priority bearer token — every route the app serves needs a session unless it is deliberately public.

```bash
curl -i http://localhost:3000/api/push/public-key \
  -H "Authorization: Bearer opaque-bearer-token"
```

**Response**

`200` — signing key material the browser needs for `PushManager.subscribe`'s `applicationServerKey`:

```json
{
  "publicKey": "BEl62iLg1Lt1uQ2bQMBM81DiZHt8_XdJNXt6FJH4zI2g..."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `POST /api/push/subscriptions`

Saves the browser's web push subscription for the authenticated student. Repeating the request updates the saved subscription for that endpoint. When the endpoint belongs to another account, it is moved to the caller only if `p256dh` and `auth` are unchanged — those keys prove it is literally the same browser subscription; otherwise the request is refused so nobody can silently disown another student's device. The endpoint must point at one of Priority's supported push services (Google, Mozilla, Apple, Windows). Each user keeps at most ten subscriptions; the one least recently delivered is dropped, never the row just saved.

- **Method**: `POST`
- **Path**: `/api/push/subscriptions`

**Request**

JSON body with the subscription the browser made (the whole body must be under 4 KB):

- `endpoint` (string) — the push service URL, `https` only, no port other than 443, no embedded credentials, at most 1000 characters
- `keys.p256dh` (string) — base64url uncompressed P-256 public key (65 bytes starting with `0x04`), checked as a real curve point
- `keys.auth` (string) — base64url auth secret, exactly 16 bytes

```bash
curl -i -X POST http://localhost:3000/api/push/subscriptions \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "Content-Type: application/json" \
  -d '{"endpoint":"https://fcm.googleapis.com/fcm/send/abc","keys":{"p256dh":"BPk_1...","auth":"aB_1..."}}'
```

**Response**

`200` — the subscription is saved:

```json
{
  "subscribed": true
}
```

`400` — the body is not valid JSON, not an object, over 4 KB, the endpoint is missing or not an `https` URL, it is over 1000 characters, a key is missing or malformed, or the endpoint does not point at a supported push service:

```json
{
  "error": "Send endpoint as the https push service URL your browser gave you (at most 1000 characters), keys.p256dh as its uncompressed P-256 public key, and keys.auth as its 16-byte secret."
}
```

`400` — the endpoint is fine `https` but names another host:

```json
{
  "error": "Only Priority's supported push services (Google, Mozilla, Apple or Windows) can be used."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`409` — the endpoint currently belongs to another account and its stored keys differ from the request's, so it cannot be taken over:

```json
{
  "error": "This browser subscription belongs to another account. Turn notifications off there first."
}
```

### `DELETE /api/push/subscriptions`

Removes the authenticated student's own subscription for an endpoint. Endpoints that belong to another account are never touched.

- **Method**: `DELETE`
- **Path**: `/api/push/subscriptions`

**Request**

JSON body with:

- `endpoint` (string) — the push service URL of the subscription to remove

```bash
curl -i -X DELETE http://localhost:3000/api/push/subscriptions \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "Content-Type: application/json" \
  -d '{"endpoint":"https://fcm.googleapis.com/fcm/send/abc"}'
```

**Response**

`200` — whether a saved subscription of the caller's was removed:

```json
{
  "removed": true
}
```

`200` — nothing was removed (the endpoint is unknown or belongs to another account):

```json
{
  "removed": false
}
```

`400` — the body is not valid JSON, not an object, or `endpoint` is missing:

```json
{
  "error": "Send endpoint as the subscription to remove."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `POST /api/push/test`

Sends one fixed test message ({ "title": "Priority", "body": "Notifications are on.", "url": "/today" }) to each of the caller's saved subscriptions and reports the counts. `removed` counts subscriptions deleted because the push service answered 404 or 410 — the only statuses that say the browser subscription is gone; everything else (transport errors, timeouts, rate limits, server errors) is counted under `failed` and the subscription stays. The limit of three calls per user per 10 minutes is counted per server instance (in memory), so it resets on deploy/restart; `Retry-After` carries the seconds remaining.

- **Method**: `POST`
- **Path**: `/api/push/test`

**Request**

No body. Send an `Authorization` header with the Priority bearer token.

```bash
curl -i -X POST http://localhost:3000/api/push/test \
  -H "Authorization: Bearer opaque-bearer-token"
```

**Response**

`200` — the sends went out; `sent` counts deliveries the push service accepted, `failed` the ones it rejected or that errored, and `removed` the subscriptions deleted because the push service said they no longer exist:

```json
{
  "sent": 2,
  "failed": 0,
  "removed": 0
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the caller has no saved subscriptions yet:

```json
{
  "error": "No saved browser subscription. Turn notifications on first."
}
```

`429` — more than three test sends in 10 minutes; `Retry-After` carries the seconds remaining:

```json
{
  "error": "Too many test notifications. Try again later."
}
```

### `POST /api/canvas/token`

Saves the student's Canvas personal access token. The token is checked against Canvas first and only stored if Canvas accepts it. It is encrypted before it is written and is never returned by any route.

- **Method**: `POST`
- **Path**: `/api/canvas/token`

**Request**

JSON body with:

- `token` (string) — a Canvas personal access token
- `baseUrl` (string, optional) — the Canvas origin, for example `https://njit.instructure.com`. Defaults to `CANVAS_BASE_URL`. Must be `https` with no path.

```bash
curl -i -X POST http://localhost:3000/api/canvas/token \
  -H "Authorization: ******" \
  -H "Content-Type: application/json" \
  -d '{"token":"******","baseUrl":"https://njit.instructure.com"}'
```

**Response**

`200` — Canvas accepted the token and it was stored:

```json
{
  "connected": true,
  "canvasUser": {
    "id": 69783,
    "name": "Jacob Moawad"
  }
}
```

`400` — the body was invalid, the Canvas URL was not a valid `https` origin, Canvas rejected the token, or Canvas answered with a redirect (redirects are never followed; the message names the redirect target so the student can paste that address instead):

```json
{
  "error": "Canvas redirected to https://canvas.njit.edu. Use that address instead."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`502` — Canvas could not be reached (including an address that resolves to a private IP):

```json
{
  "error": "Could not reach Canvas"
}
```

### `GET /api/canvas/token`

Reports whether the student has connected Canvas. Never returns the token itself.

- **Method**: `GET`
- **Path**: `/api/canvas/token`

**Request**

No body.

```bash
curl -i http://localhost:3000/api/canvas/token \
  -H "Authorization: ******"
```

**Response**

`200` — current connection state:

```json
{
  "connected": true,
  "baseUrl": "https://njit.instructure.com",
  "checkedAt": "2026-10-07T18:30:00.000Z"
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `DELETE /api/canvas/token`

Disconnects Canvas by clearing the stored credentials.

- **Method**: `DELETE`
- **Path**: `/api/canvas/token`

**Request**

No body.

```bash
curl -i -X DELETE http://localhost:3000/api/canvas/token \
  -H "Authorization: ******"
```

**Response**

`200` — credentials cleared:

```json
{
  "connected": false
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `POST /api/canvas/token/test`

Re-checks the stored Canvas token against Canvas. On success the stored "last checked" time is updated. A rejected token is reported but left in place, so the student can replace it rather than silently losing the connection.

- **Method**: `POST`
- **Path**: `/api/canvas/token/test`

**Request**

No body.

```bash
curl -i -X POST http://localhost:3000/api/canvas/token/test \
  -H "Authorization: ******"
```

**Response**

`200` — Canvas still accepts the stored token:

```json
{
  "ok": true,
  "canvasUser": {
    "id": 69783,
    "name": "Jacob Moawad"
  }
}
```

`400` — Canvas rejected the stored token, or Canvas answered with a redirect (redirects are never followed; the message names the redirect target so the student can correct the stored address):

```json
{
  "error": "Canvas redirected to https://canvas.njit.edu. Use that address instead."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`409` — the student has not connected Canvas:

```json
{
  "error": "Canvas not connected"
}
```

`502` — Canvas could not be reached:

```json
{
  "error": "Could not reach Canvas"
}
```

`500` — the check failed for a reason that is not Canvas, for example the database was unreachable:

```json
{
  "error": "Token check failed"
}
```

### `GET /api/canvas/courses`

Returns the current-term courses imported for the authenticated student. Courses are returned only while Canvas is connected.

- **Method**: `GET`
- **Path**: `/api/canvas/courses`

**Request**

No body. Send an `Authorization` header with the Supabase access token.

```bash
curl -i http://localhost:3000/api/canvas/courses \
  -H "Authorization: ******"
```

**Response**

`200` — current connection state and imported current-term courses:

```json
{
  "connected": true,
  "courses": [
    {
      "id": "course-id",
      "name": "Introduction to Computer Science",
      "courseCode": "CS-100",
      "term": "Fall 2026",
      "termEndsAt": "2026-12-22T05:00:00.000Z"
    }
  ]
}
```

When Canvas is not connected, the response is `{"connected":false,"courses":[]}`.

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `GET /api/canvas/calendar-feed`

Reports whether a private Canvas calendar feed link is saved for the authenticated student. The feed URL is never returned because it grants access to calendar data.

- **Method**: `GET`
- **Path**: `/api/canvas/calendar-feed`

**Request**

No body.

```bash
curl -i http://localhost:3000/api/canvas/calendar-feed \
  -H "Authorization: ******"
```

**Response**

`200` — feed configuration state:

```json
{
  "configured": true
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `POST /api/canvas/calendar-feed`

Saves or replaces the student's Canvas calendar feed link. Only public HTTPS links are accepted. The private link is encrypted at rest and is not returned after saving.

- **Method**: `POST`
- **Path**: `/api/canvas/calendar-feed`

**Request**

JSON body with `feedUrl` (string), copied from Canvas Calendar:

```bash
curl -i -X POST http://localhost:3000/api/canvas/calendar-feed \
  -H "Authorization: ******" \
  -H "Content-Type: application/json" \
  -d '{"feedUrl":"https://canvas.example.edu/feeds/calendar.ics?token=******"}'
```

**Response**

`200` — link saved:

```json
{
  "configured": true
}
```

`400` — invalid request body or an invalid/non-HTTPS feed link:

```json
{
  "error": "Use a public HTTPS Canvas calendar feed link."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`502` — feed link is unavailable or does not return valid iCalendar data:

```json
{
  "error": "Could not read the Canvas calendar feed. Check that the link is current and publicly accessible."
}
```

### `DELETE /api/canvas/calendar-feed`

Removes the saved Canvas calendar feed link.

- **Method**: `DELETE`
- **Path**: `/api/canvas/calendar-feed`

**Request**

No body.

```bash
curl -i -X DELETE http://localhost:3000/api/canvas/calendar-feed \
  -H "Authorization: ******"
```

**Response**

`200` — feed link removed:

```json
{
  "configured": false
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `GET /api/canvas/sync`

Reports when the student's Canvas data was last fully synced, so clients can show a "last synced" time without triggering a sync.

- **Method**: `GET`
- **Path**: `/api/canvas/sync`

**Request**

No body.

```bash
curl -i http://localhost:3000/api/canvas/sync \
  -H "Authorization: ******"
```

**Response**

`200` — the stored last-synced time, `null` when Canvas has never been synced:

```json
{
  "lastSyncedAt": "2026-10-07T18:30:00.000Z"
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `POST /api/canvas/sync`

Runs the Canvas import for the student right away. When the Canvas API is available, it imports courses, assignment groups, assignments, and grades. If no token is saved, or Canvas is unreachable or returns a server error, and a calendar feed is saved, it instead imports dated assignment events from that feed for the student's already imported current courses. A token that Canvas rejects is never hidden behind the feed: it returns `400` so the student knows to reconnect. All writes are idempotent upserts. After a complete successful Canvas listing per course, assignments and assignment groups Canvas no longer returns are removed from that course, along with the grades of removed assignments. A failed listing removes nothing, and an empty listing for a course that holds 20 or more is treated as a Canvas glitch and skipped for that sync. The last-synced time is saved only when the selected import completes successfully.

With the Canvas API, the sync also looks for each course's syllabus on Canvas: a file linked from the Syllabus tab, the Syllabus tab's own text, a course file named like a syllabus, a module item named like one, then a page named like one. "Named like a syllabus" includes "course outline" and "course info". Only file links that point at the Canvas site itself are followed. A syllabus can be a PDF, a Word `.docx`, or a Google Docs or Drive file that a module item, link, or embed points to. Google files are fetched without any Canvas or Google credentials, so only files shared publicly (anyone with the link) can be read; one shared only inside the school is skipped, and the student can still upload it by hand. Courses with a setup the student saved, a setup built from Canvas weights, or a syllabus the student uploaded are skipped. A found syllabus is sent to the AI provider to read its grading rules, every class on each sync, four at a time, and only when it changed since the last read or the rules for applying a read changed since (each saved fingerprint records the rules version); its text is saved as the course syllabus (the PDF itself is not stored). When the syllabus states every category weight, they total 100, no Canvas group drops scores, there is no separate final exam weight, and at least one Canvas assignment matches a category, the sync saves that setup confirmed with `source` `"syllabus"`. An assignment that matches no syllabus category (an "Absences" tracker, a survey) is left out and doesn't count toward the grade; the Weights page lists how many, and the student can place them by hand. When a later sync finds the same syllabus, assignments posted since are placed in the saved categories without another AI read. An assignment matches by a title that names a category (the most specific wins), then by a Canvas group the professor named for a category, then by a title that shares the most words with exactly one category, and last by Canvas's default "Assignments" group. A rule that changes how scores combine (dropping the lowest, best N of M, a curve, one score replacing another) leaves the class for the student to confirm. Other rules the grade engine can't calculate, such as an absence penalty or extra credit, don't stop the setup: they are saved in `classDetails.gradingNotes` (one per line) and shown on the Weights page for the student to account for. Otherwise nothing is confirmed and the student sets weights by hand as before. Weights the professor sets in Canvas later replace a syllabus setup. A syllabus that can't be found or read never fails the sync. The daily background sync does not read syllabi.

- **Method**: `POST`
- **Path**: `/api/canvas/sync`

**Request**

No body.

```bash
curl -i -X POST http://localhost:3000/api/canvas/sync \
  -H "Authorization: ******"
```

**Response**

`200` — the import completed; every count is the number of records written for that stage, and `gradesPosted` is the number of newly Canvas-posted grades detected during this sync (scores that went from absent to a number, recorded once per assignment in `GradePostedEvent`). After the sync finishes, a "Grade posted" push goes out for each grade detected in the last 12 hours, at most 3 per sync, once per grade, delivered on one channel per student as described under "Notification delivery: one channel per student" above (with no registered device and no Apple push configuration this is the saved browser subscriptions); turning `notifyGradePosted` off discards the pending grades. When the letter the course's stored grades earn differs from the letter with that grade's assignment left ungraded — both computed with the class page's saved setup and cutoffs, with no unsupported rule standing in the way — the push adds one clause stating only the letter that stands now ("Your letter is now a B+."), and only when the whole body still fits the push cap; a stored score that no longer matches the event, a non-current course, or a course without a saved setup leaves the body as before. A push failure never changes this response:

```json
{
  "lastSyncedAt": "2026-10-07T18:30:00.000Z",
  "courses": 4,
  "assignmentGroups": 7,
  "assignments": 62,
  "grades": 58,
  "gradesPosted": 3
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`409` — the student has not connected Canvas:

```json
{
  "error": "Canvas not connected"
}
```

`409` — a sync (this one or the daily job) is already running for the account. The sync lock is held for the length of one sync:

```json
{
  "error": "A sync is already running for your account. Try again in a minute."
}
```

`400` — Canvas rejected the stored token:

```json
{
  "error": "Canvas rejected this token"
}
```

`502` — Canvas could not be reached:

```json
{
  "error": "Could not reach Canvas"
}
```

`502` — any other Canvas failure:

```json
{
  "error": "Canvas request failed"
}
```

`502` — the saved calendar feed is unavailable or does not contain valid iCalendar data:

```json
{
  "error": "Could not read the Canvas calendar feed. Check that the link is current and publicly accessible."
}
```

`500` — the sync failed for a reason that is not Canvas, for example the database was unreachable:

```json
{
  "error": "Sync failed"
}
```

### `POST /api/courses/[courseId]/grade-setup`

Saves and confirms a student's grading setup for one of their current courses. Category weights and the final exam weight must total 100, not counting extra credit categories (`"extraCredit": true`), whose weight is the most they add on top of the 100, so a grade can pass 100%. Every assignment in the course must map to exactly one category, and a final exam weight above 0 requires picking which assignment is the final exam (`classDetails.finalExamAssignmentId` set to one of the course's assignment IDs). Repeating the request replaces the saved setup. The saved setup is recorded as the student's own (`source` `"student"`), which takes ownership back from the Canvas sync: a setup the sync confirmed from the professor's Canvas weights is no longer rewritten or removed by later syncs.

- **Method**: `POST`
- **Path**: `/api/courses/[courseId]/grade-setup`

**Request**

JSON body with:

- `categories` — non-empty array of `{ "name": string, "weight": number }`; names must be unique and weights must be from 0 to 100.
- `assignmentMappings` — array of `{ "assignmentId": string, "category": string }` using assignment IDs belonging to this course.
- `finalExamWeight` — number from 0 to 100. Together with category weights it must total 100.
- `cutoffs` — object mapping grade labels to percentage cutoffs from 0 to 100.
- `classDetails` — object mapping detail names to text, numbers, or `null`. A `finalExamAssignmentId` entry names the assignment that is the final exam (the Weights form saves `null` when none is picked).
- `unsupportedRules` (optional) — array of at most 20 short text rules (each at most 500 characters) the grade engine cannot express, such as drops, curves, extra credit, or late penalties. Omitting the field keeps the rules already saved for the course; sending an explicit list (including an empty one) replaces them. A value that is present but not a valid list is rejected. A course with any saved rule gets no computed grade.

```bash
curl -i -X POST http://localhost:3000/api/courses/course-id/grade-setup \
  -H "Authorization: Bearer supabase-access-token" \
  -H "Content-Type: application/json" \
  -d '{
    "categories": [
      { "name": "Homework", "weight": 30 },
      { "name": "Exams", "weight": 50 }
    ],
    "assignmentMappings": [
      { "assignmentId": "assignment-id", "category": "Homework" }
    ],
    "finalExamWeight": 20,
    "cutoffs": { "A": 90, "B": 80, "C": 70 },
    "classDetails": { "instructor": "Professor Example", "section": "02" },
    "unsupportedRules": ["The lowest quiz score is dropped."]
  }'
```

**Response**

`200` — the setup was saved:

```json
{
  "confirmed": true,
  "courseId": "course-id",
  "confirmedAt": "2026-10-11T18:30:00.000Z"
}
```

`400` — invalid setup, weights do not total 100, a final exam weight above 0 without a picked final, or assignment mappings are incomplete or refer to another course:

```json
{
  "error": "Category weights and the final exam weight must add up to 100."
}
```

```json
{
  "error": "Your final isn't a Canvas assignment, so put its weight in a category (for example Final Exam) and set the final exam weight to 0."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the course is not a current course belonging to the student:

```json
{
  "error": "Current course not found."
}
```

### `POST /api/courses/[courseId]/grades`

Saves the student's own grade for one assignment of a current course. If a grade is already stored for that assignment — including one imported from Canvas — it is replaced, and the stored grade is marked as manually entered. A manually entered grade is protected from the Canvas sync: the next sync will not overwrite it.

- **Method**: `POST`
- **Path**: `/api/courses/[courseId]/grades`

**Request**

JSON body with:

- `assignmentId` (string) — an assignment belonging to this course
- `score` (number) — the score the student earned. It cannot be negative, but it may sit above the assignment's points possible, and a positive score on an assignment worth zero points is accepted too; either counts as extra credit, the way Canvas grades it.

```bash
curl -i -X POST http://localhost:3000/api/courses/course-id/grades \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "Content-Type: application/json" \
  -d '{"assignmentId":"assignment-id","score":18}'
```

**Response**

`200` — the grade was saved:

```json
{
  "grade": {
    "id": "grade-id",
    "assignmentId": "assignment-id",
    "score": 18,
    "gradedAt": "2026-10-21T18:30:00.000Z",
    "isManual": true,
    "createdAt": "2026-10-21T18:30:00.000Z",
    "updatedAt": "2026-10-21T18:30:00.000Z"
  }
}
```

`400` — the body was not valid JSON, the assignment was not named, or the score was missing, not a number, or below zero:

```json
{
  "error": "Enter a score as a number."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the course is not a current course belonging to the student, or the assignment does not belong to that course:

```json
{
  "error": "Assignment not found in this course."
}
```

### `PATCH /api/courses/[courseId]/grades`

Changes the score of a grade the student saved by hand. It refuses to touch a grade imported from Canvas, because the next sync would overwrite the change anyway.

- **Method**: `PATCH`
- **Path**: `/api/courses/[courseId]/grades`

**Request**

JSON body with:

- `assignmentId` (string) — an assignment belonging to this course that has a manually entered grade
- `score` (number) — the corrected score. It cannot be negative, but it may sit above the assignment's points possible, and a positive score on an assignment worth zero points is accepted too; either counts as extra credit, the way Canvas grades it.

```bash
curl -i -X PATCH http://localhost:3000/api/courses/course-id/grades \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "Content-Type: application/json" \
  -d '{"assignmentId":"assignment-id","score":19}'
```

**Response**

`200` — the score was changed:

```json
{
  "grade": {
    "id": "grade-id",
    "assignmentId": "assignment-id",
    "score": 19,
    "gradedAt": "2026-10-21T18:31:00.000Z",
    "isManual": true,
    "createdAt": "2026-10-21T18:30:00.000Z",
    "updatedAt": "2026-10-21T18:31:00.000Z"
  }
}
```

`400` — invalid JSON, a missing or invalid score, with the same messages as `POST`.

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the course is not a current course belonging to the student, the assignment does not belong to that course, or no grade is saved for that assignment:

```json
{
  "error": "No grade is saved for this assignment."
}
```

`409` — the saved grade comes from Canvas:

```json
{
  "error": "This grade comes from Canvas, so it can't be edited or deleted here."
}
```

### `DELETE /api/courses/[courseId]/grades`

Deletes a grade the student saved by hand, for example to hand the assignment back to Canvas, which will import the real grade on the next sync. It refuses to delete a grade imported from Canvas.

- **Method**: `DELETE`
- **Path**: `/api/courses/[courseId]/grades`

**Request**

The assignment named in the `assignmentId` query parameter, or in a JSON body with the same field:

```bash
curl -i -X DELETE "http://localhost:3000/api/courses/course-id/grades?assignmentId=assignment-id" \
  -H "Authorization: Bearer opaque-bearer-token"
```

**Response**

`200` — the grade was deleted:

```json
{
  "deleted": true
}
```

`400` — no assignment was named:

```json
{
  "error": "Choose the assignment whose grade you want to delete."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the course is not a current course belonging to the student, the assignment does not belong to that course, or no grade is saved for that assignment:

```json
{
  "error": "No grade is saved for this assignment."
}
```

`409` — the saved grade comes from Canvas:

```json
{
  "error": "This grade comes from Canvas, so it can't be edited or deleted here."
}
```

### `GET /api/courses/finals`

Returns the authenticated student's current courses whose term ends within the next two weeks, one row per class, so a client can show what the student needs on each picked final exam. The window is New York calendar days: a course is included when its `termEndsAt` falls on a New York calendar day from today through 14 days ahead, inclusive, with the window's boundaries at New York midnight, so neither daylight-saving changeover can move a boundary an hour off. A course without a `termEndsAt` is never included. Rows are sorted by term end, then name.

Each row's `finalExam` is answered by the same final-exam solver the grade route uses, on the same normalized grade setup (a picked final's weight folded into its own category), so a figure here is always one the class page would show; the route does no grade math of its own. The `finalExam` shape is the one documented under `GET /api/courses/[courseId]/grade`. A course whose weighted categories include one with weight but no assignment with points mapped into it reports it in `missingCategories` (in setup order), since any figure can move once that category's work is counted.

- **Method**: `GET`
- **Path**: `/api/courses/finals`

**Request**

No body. Send an `Authorization` header with the Priority bearer token.

```bash
curl -i http://localhost:3000/api/courses/finals \
  -H "Authorization: Bearer opaque-bearer-token"
```

**Response**

`200` — the courses in the term window with their final-exam answers. This example reads Homework at 80% (worth 40% of the course) with the final worth the other 60%: an A needs 96.67 of the final's 100 points (96.7%), a B exactly 80 (80%):

```json
{
  "finals": [
    {
      "courseId": "course-id",
      "name": "Algorithms",
      "termEndsAt": "2026-12-18T05:00:00.000Z",
      "finalExam": {
        "status": "solved",
        "results": [
          { "letter": "A", "status": "needed", "score": 96.67, "percent": 96.7 },
          { "letter": "B", "status": "needed", "score": 80, "percent": 80 }
        ],
        "otherWorkPending": false
      },
      "missingCategories": []
    },
    {
      "courseId": "course-id-2",
      "name": "Networks",
      "termEndsAt": "2026-12-21T05:00:00.000Z",
      "finalExam": { "status": "no-final" },
      "missingCategories": ["Final"]
    }
  ]
}
```

`finalExam.status` is `no-final` when the grade setup picked no valid final assignment, `final-not-gradable` when the picked assignment has no gradable points, `already-graded` when the final already has a real score, `unsupported` when the saved setup carries a rule the engines cannot express, `final-not-counted` when the grade engine would ignore the final's score, or `solved` with the per-letter `results` and `otherWorkPending` as documented under `GET /api/courses/[courseId]/grade`.

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `GET /api/courses/grade-setups`

Returns the authenticated student's current courses, their Canvas assignment-group weights and assignments, and any saved confirmed grade setup. Courses are included whether or not the Canvas token is currently connected. A saved setup's `source` says where it came from: `"canvas"` means the sync confirmed the professor's Canvas weights automatically, `"syllabus"` means the sync confirmed weights it read from the syllabus the professor posted on Canvas, and `"student"` means the student confirmed it by hand on the Weights page.

- **Method**: `GET`
- **Path**: `/api/courses/grade-setups`

**Request**

No body.

```bash
curl -i http://localhost:3000/api/courses/grade-setups \
  -H "Authorization: Bearer supabase-access-token"
```

**Response**

`200` — current courses and setup data:

```json
{
  "courses": [
    {
      "id": "course-id",
      "name": "Algorithms",
      "courseCode": "CS-341",
      "term": "Fall 2026",
      "assignmentGroups": [{ "name": "Homework", "groupWeight": 30 }],
      "assignments": [
        {
          "id": "assignment-id",
          "title": "Project 1",
          "assignmentGroup": { "name": "Homework", "groupWeight": 30 }
        }
      ],
      "gradeSetup": {
        "categories": [{ "name": "Homework", "weight": 30 }],
        "assignmentMappings": [{ "assignmentId": "assignment-id", "category": "Homework" }],
        "finalExamWeight": 0,
        "cutoffs": { "A": 90 },
        "classDetails": { "instructor": "Professor Example" },
        "unsupportedRules": [],
        "source": "canvas",
        "confirmedAt": "2026-11-20T12:00:00.000Z"
      }
    }
  ]
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `POST /api/courses/[courseId]/syllabus`

Extracts the text of a syllabus PDF and saves it for one of the student's current courses. The PDF itself is never stored; only the extracted text and metadata are. Repeating the request replaces the saved syllabus with the new upload. An uploaded syllabus is the student's own: the Canvas sync never replaces it with one it finds on Canvas, and never confirms weights from it.

- **Method**: `POST`
- **Path**: `/api/courses/[courseId]/syllabus`

**Request**

`multipart/form-data` with one field:

- `file` — the syllabus PDF. It must be at most 10 MB, at most 50 pages, and its content must start with `%PDF-`. The file name and MIME type are not trusted; the file contents decide everything.

```bash
curl -i -X POST http://localhost:3000/api/courses/course-id/syllabus \
  -H "Authorization: Bearer supabase-access-token" \
  -F "file=@/Users/student/Downloads/syllabus.pdf"
```

**Response**

`200` — the syllabus text was extracted and saved. The route then asks the AI to pull grading rules (categories, weights, cutoffs, final exam weight, late policy, office hours, contacts) out of the saved text and returns them as `suggestions`. Suggestions are a proposal only: nothing about them is saved until the student confirms their weights. On success:

```json
{
  "syllabus": {
    "courseId": "course-id",
    "fileName": "syllabus.pdf",
    "sizeBytes": 412876,
    "pageCount": 12,
    "characterCount": 28641,
    "extractedAt": "2026-10-20T18:30:00.000Z"
  },
  "suggestions": {
    "categories": [
      { "name": "Homework", "weight": 20 },
      { "name": "Midterm", "weight": 30 },
      { "name": "Final Exam", "weight": 50 }
    ],
    "finalExamWeight": 0,
    "cutoffs": { "A": 93, "B": 83, "C": 70, "D": 60 },
    "latePolicy": "Late work loses 2 points per day, up to 5 days.",
    "officeHours": "Tue & Thu 2:00-3:30 pm",
    "contacts": [{ "name": "Dr. Elena Ruiz", "role": "Instructor", "email": "eruiz@njit.edu" }],
    "unsupportedRules": ["The lowest quiz score is dropped before averaging."]
  }
}
```

A `null` weight or field means the syllabus did not state it — never zero. The final exam is one of the categories, so `finalExamWeight` is `0` whenever the category weights account for the whole grade. `unsupportedRules` lists grading rules a simple weighted or points-based calculation cannot express (drop-lowest, replacement exams, curves, bonus caps, attendance penalties).

`200` (degraded) — the text was still extracted and saved, but the AI read failed. The status stays `200` because the student can enter their weights by hand, so this is not an error:

```json
{
  "syllabus": {
    "courseId": "course-id",
    "fileName": "syllabus.pdf",
    "sizeBytes": 412876,
    "pageCount": 12,
    "characterCount": 28641,
    "extractedAt": "2026-10-20T18:30:00.000Z"
  },
  "suggestions": null,
  "suggestionsError": "Priority's AI budget for this month is used up, so it couldn't read your syllabus. You can enter your weights by hand below."
}
```

`400` — the body was not multipart/form-data, the file field was missing or empty, or the upload was not a PDF:

```json
{
  "error": "That isn't a PDF. Download the syllabus from Canvas as a PDF and try again."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the course is not a current course belonging to the student:

```json
{
  "error": "Current course not found."
}
```

`413` — the upload is over 10 MB:

```json
{
  "error": "That PDF is over 10 MB. Try a smaller copy of the syllabus."
}
```

`422` — the PDF is unreadable, password-protected, has more than 50 pages, or looks like a scanned image. The scanned-image case reads:

```json
{
  "error": "This PDF looks like a scanned image, so Priority can't read its text. Upload a PDF with selectable text, or enter your weights by hand."
}
```

### `GET /api/courses/[courseId]`

Returns one of the student's current courses with its saved class details and its assignments. The grades are the raw stored scores (no course percentages or category breakdown here). The assignments are ordered by due date with undated last. The `officeHours`, `latePolicy` and `contacts` are read from the saved class details and are null until captured.

- **Method**: `GET`
- **Path**: `/api/courses/[courseId]`

**Request**

No body. Send an `Authorization` header with the Supabase access token.

```bash
curl -i http://localhost:3000/api/courses/course-id \
  -H "Authorization: Bearer supabase-access-token"
```

**Response**

`200` — the course, its class details, and its assignments:

```json
{
  "course": {
    "id": "course-id",
    "name": "Algorithms",
    "courseCode": "CS-341",
    "term": "Fall 2026",
    "termEndsAt": "2026-12-20T00:00:00.000Z"
  },
  "details": {
    "instructor": "Professor Example",
    "section": "002",
    "credits": 3,
    "officeHours": "Tue 2-4pm, GITC 4400",
    "latePolicy": "10% off per day, max 3 days",
    "contacts": "prof@njit.edu; TA ta@njit.edu",
    "confirmedAt": "2026-10-11T18:30:00.000Z"
  },
  "assignments": [
    {
      "id": "assignment-id",
      "title": "Homework 1",
      "dueAt": "2026-09-10T03:59:00.000Z",
      "hasDueDate": true,
      "pointsPossible": 10,
      "htmlUrl": "https://canvas.example.edu/courses/1/assignments/1",
      "assignmentGroup": { "name": "Homework" },
      "grade": { "score": 9.5, "gradedAt": "2026-09-12T15:00:00.000Z" }
    }
  ]
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the course is not a current course belonging to the student:

```json
{
  "error": "Current course not found."
}
```

### `GET /api/courses/[courseId]/grade`

Returns the overall grade for one of the student's current courses and, when the course is graded by category, the grade inside each category so the student can see what is pulling the grade down. Which engine produced the grade comes back as `engine`: `weighted` when a confirmed setup with usable category weights was used, `points` otherwise (no confirmed setup, or one whose categories carry no usable weight — the weighted math would be impossible). A points grade has an empty `breakdown`; a points course has no categories. A breakdown entry for an extra credit category has `"extraCredit": true`; its weight is added on top of the other categories (full marks in a 5% extra credit category add 5 points), so `percentage` can exceed 100. `setupSource` says who confirmed the setup: `"student"`, `"canvas"` (the professor's Canvas weights), or `"syllabus"` (weights the sync read from the syllabus on Canvas, which the student should check); it is `null` when no setup is confirmed.

A final exam weight is graded as its own category for the picked final: before the engine runs, the picked assignment (`finalExamAssignmentId` in the saved class details) is moved out of its mapped category, and the final exam weight becomes a `Final exam` category — added to an existing `Final exam` or `Final` category when the setup already has one. This can turn a previously points-graded setup weighted: a setup whose only positive weight was the final exam weight now has a usable category. A setup saved with no picked final has no such weight, so nothing moves.

When the grade cannot be worked out, `grade.status` says so. `insufficient-data` means nothing graded enough to produce a percentage yet (it is never a fake 0%). `unsupported.reason` explains the grading rule the engine cannot express:

- `unsupported-rule` — the saved setup carries a rule no engine can express (a drop, a curve, a late penalty, and the like), so no confident number is reported for the course.
- `negative-score` — a stored grade below zero.
- `non-finite-result` — the arithmetic produced a number that is not usable.

Extra credit is not a stop condition: a score above the assignment's points possible counts as-is, and a positive score on an assignment with no points possible is pure bonus, so a calculated `percentage` can exceed 100 for the course and in `breakdown`. A category whose only graded work is bonus points has no points possible to divide by, so its `breakdown.percentage` stays `null` while `pointsEarned` shows the bonus.

Each `breakdown` entry carries the category's share of the course (`weight`), the percentage earned within it, and the raw `pointsEarned` and `pointsPossible` it came from, so the figure can be checked by eye. `percentage` is `null` when nothing in the category is graded yet — different from `0`, which means graded and exactly zero points. `gradedCount` counts assignments whose grades were included in the tallies; `ungradedCount` counts mapped assignments still waiting for a grade.

The response also carries `finalExam`: the score the student needs on the final exam for each letter grade. It is only solved when the saved grade setup picked which assignment is the final exam (`classDetails.finalExamAssignmentId`) and that final does not have a grade yet. Otherwise `finalExam.status` says so: `no-final` when the setup picked nothing valid, `final-not-gradable` when the picked assignment has no gradable points, `already-graded` — a real score is never overridden with a what-if — `unsupported` when the saved setup carries a rule the engines cannot express (the same rules that make the course grade itself refused: a what-if about such a course would be exactly as provisional), or `final-not-counted` when the grade engine would ignore the final's score: it is mapped to no category with weight, or the final exam is picked but mapped nowhere while its weight lives outside the categories (`finalExamWeight` above 0, which no engine reads). Answering then would only invent a "secured" or "out of reach". When it is `solved`, `results` holds one entry per letter among A, B, and C. A letter uses its plain cutoff when the setup has one, otherwise the lowest cutoff in its family (for example `B-` when only `B+` and `B-` are set), named by that label. An entry is `needed` with `score` in final-exam points and `percent` as a share of the final's points possible (both rounded up, so entering exactly the reported numbers cannot fall short, and never above a perfect final), `secured` when even a 0 on the final reaches the cutoff, `out-of-reach` with `best`, the grade a perfect final brings, or `unknown` when the grade engine cannot grade the course.

The needed score assumes every other ungraded assignment keeps counting the way the engine counts it today: ungraded work is left out of the grade, so the rest of the current average holds as-is. If more ungraded work is graded later, the real grade can land lower or higher than predicted, so `secured` and `out-of-reach` are only certain when nothing else is still to be graded. `otherWorkPending` on a `solved` result is `true` when other counted work has no grade yet; the student-facing sentences then say the answer holds "if your other grades stay where they are".

The response also carries `remainingWork`: the average the student needs on everything still ungraded to finish with each letter grade. The remaining work is every assignment with no finite score, not excused, with positive finite points possible, counted by the engine (`countsTowardGrade`: points, or a mapping to a category with weight), and not extra credit — an assignment mapped to an extra credit category is optional and sits on top of the grade, so it is left ungraded and out of the question, and a points course sees no setup, so it has no extra credit to leave out. The solver applies one fraction of every remaining assignment's points possible (the same average on everything left), asks the same grade engine, and bisects that fraction per letter among the A, B, C, and D cutoff families, each using its plain cutoff when the setup has one, otherwise the lowest cutoff in its family (for example `B-` when only `B+` and `B-` are set), named by that label — the same cutoff logic the final exam tool uses. The reported `percent` is rounded up at one decimal, stepped back while the lower figure still reaches the cutoff, and never above 100, under the same cutoff comparison the letter scale uses, so a student aiming at exactly the reported average cannot fall short and always sees a letter. Overdue work with no grade yet counts as remaining, so "remaining" always means "ungraded".

A weighted category with weight but no mapped assignment of positive finite points (nothing counted there yet, like a final exam no assignment is mapped into) would be silently renormalized away by the engines, so the solver stands in for it with one synthetic 100-point assignment scored at the same average, mapped into its category in an in-memory copy of the setup — nothing is saved, and the grade, `finalExam`, `shares`, and what-if answers never see it. A category whose mapped gradable assignments are all excused is not stood in for (its weight really drops), an extra credit category never is, and a points course never gains one. When the synthetic categories are the only remaining work, the status is still `solved`, with `count` `0`. For example, with Homework 60 (one 100/100 graded, one ungraded 100-point) and Final 40 with nothing mapped, the honest grade is `60*(100+100p)/200 + 40p`, so an A at 90 needs an 85.8% average — not the 80% the silent renormalization would suggest — and `missingCategories` is `["Final"]`.

`remainingWork.status` is `solved` with one result per letter family the cutoffs define, `no-remaining` when every counted assignment already has a grade and no category is missing (an excused assignment is owed nothing, so it never counts as remaining), `no-cutoffs` when the setup defines no cutoff in any of the four families, `unsupported` when no number may be reported — `reason: "unsupported-rule"` when the saved setup carries a rule the engines cannot express, in a weighted or a points course alike, or `reason: "unassigned-weight"` when `finalExamWeight` is still above 0 after normalizing, meaning part of the grade's weight is assigned to no assignment and the engine never sees it — or `no-answer` when the grade math itself refuses (a stored grade below zero, or a result that is not a usable number). On a `solved` result, an entry is `needed` with `percent`, `secured` when even a 0 average on everything left reaches the cutoff, `out-of-reach` with `best`, the grade a perfect average brings, or `unknown` when the sampled grade from a 0 to a perfect average ever falls instead of rising — the rise is checked across a small sample, never assumed, since bisection is only sound on a rising curve. `count` is how many real ungraded assignments the average applies to, and `singleTitle` names the only one when exactly one is left (`null` otherwise), so a client never shows a count for a single assignment. `missingCategories` names, in setup order, the regular weighted categories the synthetics stand in for, so a client can say they are counted at the same average; it is empty for a points course and whenever every weighted category has counted work.

The `shares` array says how much each assignment is worth toward the final grade, one `{ assignmentId, share, category }` entry per assignment in the same order as the course's assignments. In a weighted course, a share is the assignment's points possible over the total points possible of every assignment mapped to its category (graded or not) times the category's weight, and `category` names the category it was mapped to. In a points course, a share is the assignment's points possible over the course's total points times 100, and `category` is always `null`. `null` means the assignment sits outside the grading math entirely — unmapped in a weighted course, or mapped to a category that carries no weight — while `0` means it is inside the math but carries no points, so it cannot move the grade. Shares depend on no grades, so they come back even when `grade.status` is `insufficient-data` — but when `grade.status` is `unsupported`, every share is `null` (with the mapped `category` kept where the setup knows it): a rule like a drop or a curve reshuffles the slice each assignment would carry, so any figure would be wrong. When a picked final exam's weight lives outside the categories, the route folds that weight into the final's own category before computing shares, so the final carries the slice the syllabus gave it. If the setup holds a weight outside the categories with no final exam picked and mapped, that weight belongs to no assignment, so every share is `null`: any number would be wrong about the final.

For a weighted course, `grade.percentage` is the average on graded work: a category with nothing graded yet is left out, the same as Canvas's grade with "Calculate based only on graded assignments" on.

A weighted course with a calculated grade also carries `progress`, which is `null` otherwise:

- `earned` — what the student has earned out of the whole course, with every assignment not graded yet counting as 0. Each category is measured by points: 2 of 3 graded homeworks count their points out of all three homeworks' points. Midterms worth 28 and 36 at 50% and 37%, with a 36% final still to come, give `27.32` here and `42.69` in `grade.percentage`. Once everything is graded the two are the same.
- `graded` — the share of the course graded so far, 0-100. Each regular category adds its weight times the share of its points that are graded, so a category with 2 of 3 equal homeworks graded adds two thirds of its weight. A category with nothing posted yet, and a final exam weight held outside the categories, add nothing. Only assignments already posted in Canvas are known. Extra credit is left out.
- `best` — `earned` plus full marks on everything not graded yet, including ungraded assignments in partly graded categories. Extra credit not yet earned is left out.
- `bestLetter` — the letter `best` reaches, by the same rules as `letter`.
- `bestLetterTier` — where `bestLetter` sits in the scale, as for `letterTier`.

`letterTier` says where `letter` sits in the class's own scale, so clients can color it the same way: `top`, `good`, `fair` or `low`, or `null` with no letter. Letters group by family (A+, A and A- are one) and families rank by their highest cutoff. The top three families are `top`, `good` and `fair`, and the rest are `low`. A family that holds the 0 floor, like F, is always `low`.

The response also carries `letter`: the label of the highest saved cutoff the calculated percentage reaches, so a client can show the grade as a letter without re-implementing the scale. Cutoffs live in `cutoffs` in the saved grade setup, and an exact boundary counts as reached (`80.4` with `B` at `80` is a `B`). `letter` is `null` when `grade.status` is not `calculated` — `insufficient-data` and `unsupported` never carry a letter — when the setup has no cutoffs (in particular a points course with no confirmed setup can grade on total points with no scale to name it), and when the percentage sits below every saved cutoff while no saved cutoff is `0`: a scale without an `F at 0` has no lowest label to fall back on.

- **Method**: `GET`
- **Path**: `/api/courses/[courseId]/grade`

**Request**

No body. Send an `Authorization` header with the Priority bearer token.

```bash
curl -i http://localhost:3000/api/courses/course-id/grade \
  -H "Authorization: Bearer opaque-bearer-token"
```

**Response**

`200` — a weighted course with a confirmed setup, graded in both categories:

```json
{
  "course": {
    "id": "course-id",
    "name": "Algorithms",
    "courseCode": "CS-341",
    "term": "Fall 2026"
  },
  "setupConfirmed": true,
  "setupSource": "student",
  "engine": "weighted",
  "letter": "B",
  "grade": { "status": "calculated", "percentage": 80.4 },
  "breakdown": [
    {
      "category": "Homework",
      "weight": 40,
      "percentage": 81,
      "pointsEarned": 81,
      "pointsPossible": 100,
      "gradedCount": 2,
      "ungradedCount": 0
    },
    {
      "category": "Exams",
      "weight": 60,
      "percentage": 80,
      "pointsEarned": 120,
      "pointsPossible": 150,
      "gradedCount": 1,
      "ungradedCount": 0
    }
  ],
  "finalExam": { "status": "no-final" },
  "remainingWork": { "status": "no-remaining" },
  "shares": [
    { "assignmentId": "hw-1", "share": 20, "category": "Homework" },
    { "assignmentId": "hw-2", "share": 20, "category": "Homework" },
    { "assignmentId": "exam-1", "share": 60, "category": "Exams" }
  ]
}
```

`200` — a course graded on total points instead, so there is no breakdown:

```json
{
  "course": {
    "id": "course-id",
    "name": "Algorithms",
    "courseCode": "CS-341",
    "term": "Fall 2026"
  },
  "setupConfirmed": false,
  "setupSource": null,
  "engine": "points",
  "letter": null,
  "grade": { "status": "calculated", "percentage": 75 },
  "breakdown": [],
  "finalExam": { "status": "no-final" },
  "remainingWork": { "status": "no-remaining" },
  "shares": [
    { "assignmentId": "hw-1", "share": 25, "category": null },
    { "assignmentId": "proj-1", "share": 75, "category": null }
  ]
}
```

`200` — nothing graded enough to produce a grade:

```json
{
  "course": {
    "id": "course-id",
    "name": "Algorithms",
    "courseCode": "CS-341",
    "term": "Fall 2026"
  },
  "setupConfirmed": true,
  "setupSource": "student",
  "engine": "weighted",
  "letter": null,
  "grade": { "status": "insufficient-data" },
  "breakdown": [
    {
      "category": "Homework",
      "weight": 40,
      "percentage": null,
      "pointsEarned": 0,
      "pointsPossible": 0,
      "gradedCount": 0,
      "ungradedCount": 1
    }
  ],
  "finalExam": { "status": "no-final" },
  "remainingWork": {
    "status": "solved",
    "results": [
      { "letter": "A", "status": "needed", "percent": 90 },
      { "letter": "B", "status": "needed", "percent": 80 }
    ],
    "count": 1,
    "singleTitle": "Homework 1",
    "missingCategories": []
  },
  "shares": [{ "assignmentId": "hw-1", "share": 40, "category": "Homework" }]
}
```

`200` — extra credit is counted as Canvas counts it, so a grade can land above 100. The exam scored 110 of 100 and counts as-is; a positive score on an assignment with no points possible would instead be pure bonus, adding to the earned totals without touching the possible ones:

```json
{
  "course": {
    "id": "course-id",
    "name": "Algorithms",
    "courseCode": "CS-341",
    "term": "Fall 2026"
  },
  "setupConfirmed": true,
  "setupSource": "student",
  "engine": "weighted",
  "letter": "A",
  "grade": { "status": "calculated", "percentage": 102 },
  "breakdown": [
    {
      "category": "Homework",
      "weight": 40,
      "percentage": 90,
      "pointsEarned": 45,
      "pointsPossible": 50,
      "gradedCount": 1,
      "ungradedCount": 0
    },
    {
      "category": "Exams",
      "weight": 60,
      "percentage": 110,
      "pointsEarned": 110,
      "pointsPossible": 100,
      "gradedCount": 1,
      "ungradedCount": 0
    }
  ],
  "finalExam": { "status": "no-final" },
  "remainingWork": { "status": "no-remaining" },
  "shares": [
    { "assignmentId": "hw-1", "share": 20, "category": "Homework" },
    { "assignmentId": "exam-1", "share": 60, "category": "Exams" }
  ]
}
```

`200` — a grading rule the engine cannot express, with the reason carried through:

```json
{
  "course": {
    "id": "course-id",
    "name": "Algorithms",
    "courseCode": "CS-341",
    "term": "Fall 2026"
  },
  "setupConfirmed": true,
  "setupSource": "student",
  "engine": "weighted",
  "letter": null,
  "grade": { "status": "unsupported", "reason": "negative-score" },
  "breakdown": [],
  "finalExam": { "status": "no-final" },
  "remainingWork": { "status": "no-answer" },
  "shares": [
    { "assignmentId": "hw-1", "share": 20, "category": "Homework" },
    { "assignmentId": "exam-1", "share": 60, "category": "Exams" }
  ]
}
```

`200` — the setup picked the final exam and its grade has not landed yet, so every letter in the cutoffs is priced out. Homework sits at 80% (worth 40% of the course, with the final exam worth the other 60%), which is also the current displayed grade while the final is ungraded. The grade with the final scored `x` points is 32 + 0.6x, so an A needs 96.67 of the final's 100 points (96.7%), a B exactly 80 (80%), and a C 63.34 (63.4%):

```json
{
  "course": {
    "id": "course-id",
    "name": "Algorithms",
    "courseCode": "CS-341",
    "term": "Fall 2026"
  },
  "setupConfirmed": true,
  "setupSource": "student",
  "engine": "weighted",
  "letter": "B",
  "grade": { "status": "calculated", "percentage": 80 },
  "breakdown": [
    {
      "category": "Homework",
      "weight": 40,
      "percentage": 80,
      "pointsEarned": 80,
      "pointsPossible": 100,
      "gradedCount": 1,
      "ungradedCount": 0
    },
    {
      "category": "Final Exam",
      "weight": 60,
      "percentage": null,
      "pointsEarned": 0,
      "pointsPossible": 0,
      "gradedCount": 0,
      "ungradedCount": 1
    }
  ],
  "finalExam": {
    "status": "solved",
    "results": [
      { "letter": "A", "status": "needed", "score": 96.67, "percent": 96.7 },
      { "letter": "B", "status": "needed", "score": 80, "percent": 80 },
      { "letter": "C", "status": "needed", "score": 63.34, "percent": 63.4 }
    ],
    "otherWorkPending": false
  },
  "remainingWork": {
    "status": "solved",
    "results": [
      { "letter": "A", "status": "needed", "percent": 96.7 },
      { "letter": "B", "status": "needed", "percent": 80 },
      { "letter": "C", "status": "needed", "percent": 63.4 }
    ],
    "count": 1,
    "singleTitle": "Final exam",
    "missingCategories": []
  },
  "shares": [
    { "assignmentId": "hw-1", "share": 40, "category": "Homework" },
    { "assignmentId": "final-1", "share": 60, "category": "Final Exam" }
  ]
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the course is not a current course belonging to the student:

```json
{
  "error": "Current course not found."
}
```

### `POST /api/courses/[courseId]/grade/what-if`

Answers a hypothetical: what percentage and letter would the course grade be if one ungraded assignment that counts toward the grade came back with a given score? The route is stateless — it only ever reads the course (the same ownership and `isCurrent` checks as `GET /api/courses/[courseId]/grade`), substitutes the hypothetical score in memory the way the final exam solver does, and asks the same grade engine, so the answer can never disagree with the real grade. Nothing is saved, and the manual grades route is not used. The student's saved grades and the real grade are untouched; the current grade may be "not calculated yet" (nothing graded enough), and the hypothetical is still answered, because the target's own score gives the engine something to grade.

Like the final exam tool, the answer assumes every other ungraded assignment keeps counting the way the engine counts it today: ungraded work is left out of both earned and possible points, so `otherWorkPending` is `true` when other counted work has no grade yet and the real grade can move as it comes in.

- **Method**: `POST`
- **Path**: `/api/courses/[courseId]/grade/what-if`

**Request**

JSON body with:

- `assignmentId` (string) — an assignment belonging to this course.
- `score` (number) — the hypothetical score. It must be a finite number from 0 to the assignment's `pointsPossible`; anything else is rejected with `400`.

```bash
curl -i -X POST http://localhost:3000/api/courses/course-id/grade/what-if \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "Content-Type: application/json" \
  -d '{"assignmentId":"assignment-id","score":45}'
```

**Response**

`200` — the grade the hypothetical score would give, with the letter from the saved cutoffs and where it sits in the class's scale (`letterTier`, as for `letterTier` on the grade response):

```json
{
  "percentage": 86,
  "letter": "B",
  "letterTier": "good",
  "otherWorkPending": false
}
```

`404` — the course is not a current course belonging to the student, or the assignment is not in that course:

```json
{
  "error": "Assignment not found in this course."
}
```

`400` — the body is not JSON, `assignmentId` is missing or empty, `score` is not a finite number, or `score` sits outside 0 to `pointsPossible`:

```json
{
  "error": "Enter a score from 0 to 50."
}
```

`409` — the question is refused with a reason instead of a number. `reason` is one of: `unsupported-rule` (the saved setup carries a rule no engine can express, in a weighted or a points course — the same refusal the course grade itself gets), `excused` (the assignment's grade is marked excused), `already-graded` (the assignment already has a real score; a hypothetical must never override it), `not-counted` (a score on the assignment could not move the grade: it is unmapped in a weighted course, or mapped to a category that carries no weight), `not-gradable` (`pointsPossible` is not a positive finite number), or `negative-score` / `non-finite-result` / `insufficient-data` (the grade engine refused the hypothetical grade for the same reason it would refuse the real one):

```json
{
  "error": "This assignment is already graded, so there is nothing to try.",
  "reason": "already-graded"
}
```

### `POST /api/assignments/[assignmentId]/plan`

Asks the AI to break one of the student's current-course assignments into 3 to 7 concrete steps with minute estimates, so tonight can start instead of being spent staring at the work. The due date in the prompt is rendered in `America/New_York` campus time.

One AI call per assignment content: the plan is saved in full per student per assignment, together with a hash of a cache version plus the exact inputs it was made from (title, description, due date, and points). `hoursAvailable` is never part of the hash: the AI always plans the whole assignment without the tonight cap, and the response is then sliced for tonight locally. A request whose hash matches the saved plan is answered from the cache with `cached: true` and never reaches the AI — including requests that only change tonight's hours. A request whose hash does not match makes a new AI call whose plan replaces the saved one and answers `cached: false`. A failed AI call never touches the saved plan, and a saved plan that costs nothing to write back is returned even if saving it fails. Two requests that arrive at the same moment in the same server process for the same inputs share one AI call; a duplicate across server instances is rare and accepted — each student still gets a valid plan.

Daily limit: each student can make at most 20 `Plan tonight` plans per day, counted in `America/New_York` campus time so the limit resets at midnight there. Only a request that actually reaches the AI consumes a use: a cache hit (including one that only changes tonight's hours) and every `GET` are free, and a failed AI call is refunded. Requests that fail validation (an invalid body or `hoursAvailable`) and assignments outside the student's current courses never consume a use either. (The app-wide monthly AI budget is separate and still applies.)

For tonight, the steps are taken in order while the running total fits `hoursAvailable` (at most 12 hours, at least half an hour); the first step is always kept so tonight has somewhere to start even when it alone overruns. The whole plan stays in `planTotalMinutes` and what is left for later nights in `remainingSteps`. The saved plan's `totalMinutes` is the `hours` the `GET /api/today` ranking divides each item's grade share by, while the saved plan's hash still matches the assignment.

- **Method**: `POST`
- **Path**: `/api/assignments/[assignmentId]/plan`

**Request**

JSON body with:

- `hoursAvailable` (number, optional, between 0.5 and 12) — the hours the student has tonight. It caps nothing on the AI side; it only picks tonight's slice of the saved plan. The body itself is optional.

```bash
curl -i -X POST http://localhost:3000/api/assignments/assignment-id/plan \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "Content-Type: application/json" \
  -d '{"hoursAvailable": 2.5}'
```

**Response**

`200` — the plan for tonight, with `totalMinutes` equal to the sum of the returned step minutes, `planTotalMinutes` the whole saved plan, `remainingSteps` how many steps are left for later nights, and `cached` telling whether the plan came from the saved plan or a fresh AI call. Without `hoursAvailable`, tonight's steps are the whole plan:

```json
{
  "steps": [
    { "title": "Skim the project brief and pick a topic", "minutes": 15 },
    { "title": "Draft the two-page outline", "minutes": 45 },
    { "title": "Review the sources and submit", "minutes": 20 }
  ],
  "totalMinutes": 80,
  "planTotalMinutes": 80,
  "remainingSteps": 0,
  "cached": false
}
```

```json
{
  "steps": [
    { "title": "Skim the project brief and pick a topic", "minutes": 15 }
  ],
  "totalMinutes": 15,
  "planTotalMinutes": 80,
  "remainingSteps": 2,
  "cached": true
}
```

`400` — `hoursAvailable` was present but not a number between 0.5 and 12:

```json
{
  "error": "Send hoursAvailable as a number of hours between 0.5 and 12."
}
```

`400` — the body was not valid JSON or was not an object:

```json
{
  "error": "Invalid JSON body."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the assignment does not belong to a current course of this student:

```json
{
  "error": "Assignment not found."
}
```

`429` — the student's 20 `Plan tonight` plans for this New York day are used up; the `Retry-After` header carries the number of seconds until the next midnight in New York, after which a plan can be requested again:

```json
{
  "error": "You've used today's 20 Plan tonight plans. You can plan more after midnight New York time.",
  "limit": 20
}
```

`503` — Priority's AI budget for this month is used up:

```json
{
  "error": "Priority's AI budget for this month is used up, so it couldn't plan this assignment. Try again next month."
}
```

`502` — any other AI failure, for example the provider was unreachable or its answer did not parse into a valid plan:

```json
{
  "error": "Priority couldn't turn this assignment into steps right now. Try again in a little while."
}
```

### `GET /api/assignments/[assignmentId]/plan`

Returns the student's saved full plan for one of their current-course assignments: the plan of the last `POST` that succeeded. This route never calls the AI and never slices by tonight's hours. Ownership rules are identical to the `POST`: the assignment must belong to a current course of this student.

`current` tells whether the saved plan still describes the assignment as it stands now: it is true only while the plan's stored input hash equals the hash the plan route would compute for the assignment today (the same comparison the Today ranking makes before it trusts a plan's hours). Editing the assignment's title, description, due date, or points makes `current` false; the plan is still returned in full, and the client can offer to make a new one.

- **Method**: `GET`
- **Path**: `/api/assignments/[assignmentId]/plan`

**Request**

No body. Send an `Authorization` header with the Priority bearer token.

```bash
curl -i http://localhost:3000/api/assignments/assignment-id/plan \
  -H "Authorization: Bearer opaque-bearer-token"
```

**Response**

`200` — the saved full plan, always `cached: true`, with `current` saying whether it still describes the assignment:

```json
{
  "steps": [
    { "title": "Skim the project brief and pick a topic", "minutes": 15 },
    { "title": "Draft the two-page outline", "minutes": 45 },
    { "title": "Review the sources and submit", "minutes": 20 }
  ],
  "totalMinutes": 80,
  "cached": true,
  "current": true
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the assignment does not belong to a current course of this student:

```json
{
  "error": "Assignment not found."
}
```

`404` — the assignment is theirs, but no `POST` has ever succeeded for it:

```json
{
  "error": "No plan yet."
}
```

### `GET /api/jobs/daily-sync`

Runs one tick of the daily Canvas sync job. Every call counts: the job is a resumable tick rather than one long run, so a scheduler should call this every 15 minutes until the response reports `finished: true`. The tick syncs connected users (a stored Canvas token or a saved calendar feed) who have not been attempted yet in the current America/New_York calendar day, one at a time, and stops starting new users once 40 seconds of the tick are spent; every user it did start is awaited to completion. The per-day `SyncRun` is created by the first tick and later ticks add to its counters; the tick that finds nobody left sets `finishedAt`.

Before each user is synced, the tick tries to take that account's sync lock. A student mid "Sync now" is recorded as `skipped-locked` for the day and never retried today, without counting as a failure. An attempt that stayed unfinished for more than 5 minutes (its process was killed) is reaped by the next tick as a timeout failure. Failures are recorded in `SyncFailure` with a fixed message per kind (`unauthorized`, `network`, `http`, `timeout`, `other`) that never contains raw error text, and each failed user also logs one fixed console line. After a successful sync, a "Grade posted" push goes out for each grade detected in the last 12 hours (at most 3 per sync, once per grade) as described under `POST /api/canvas/sync`, delivered on one channel per student; turning `notifyGradePosted` off discards the pending grades.

**Sync failure alerts.** The tick that finishes a day's run (sets `finishedAt`) fires one alert if that run has `usersFailed` above 0: a single short summary line with counts only — day, how many of how many students failed, and the failure kinds with counts (sorted by count, then name), for example `Priority daily sync 2026-11-05: 3 of 41 students failed (unauthorized 2, network 1). Details: GET /api/jobs/daily-sync/runs`. It never carries user ids, emails, names, URLs, or raw error text. The line is always written to the console (prefixed `daily-sync alert:`), so failures are readable in one place without any configuration; full per-run detail is in `SyncFailure` and exposed by `GET /api/jobs/daily-sync/runs`. When `SYNC_ALERT_WEBHOOK_URL` is set (an `https` Discord webhook URL, host `discord.com` or `discordapp.com`, path starting `/api/webhooks/`), the same line is also posted to that channel as JSON with no mentions. The webhook is posted once per run, with a 5-second timeout and `redirect: error`; a non-2xx answer, a timeout, or a network error is logged as one fixed line (`daily-sync alert: webhook post failed`) and never retried and never names the URL, which embeds a secret. The alert can never fail the tick, and a zero-failure day sends nothing. A run only counts as finished once every `SyncAttempt` for it is done, so the counts the alert carries are final. `alertedAt` on the run records that the alert was claimed — one attempt won it — not that Discord received the post; overlapping ticks cannot post twice.

**Crash alerts.** If a tick throws (for example the database was unreachable) and the route answers `500`, it first logs one fixed line without any error text (`daily-sync alert: tick crashed`) — the failure detail stays in the server logs — and then alerts the crash the same way: at most one post per America/New_York day to `SYNC_ALERT_WEBHOOK_URL`, the fixed message `Priority daily sync <day>: the sync job crashed. Check the server logs.`. The alerting is best effort and can never change the `500` response; if the alert's database claim itself fails, only the console line remains. Each crash alert is claimed with `crashAlertedAt`, so overlapping crashing ticks post once per day.

This route is protected by a shared secret rather than an app session so any scheduler can call it. Send `Authorization: Bearer <CRON_SECRET>`. See `.env.example` for three ways to schedule the call (Vercel Cron, a crontab line with curl, or a GitHub Actions schedule).

- **Method**: `GET`
- **Path**: `/api/jobs/daily-sync`

**Request**

No body. Send an `Authorization` header with the `CRON_SECRET` bearer token.

```bash
curl -i http://localhost:3000/api/jobs/daily-sync \
  -H "Authorization: Bearer <CRON_SECRET>"
```

**Response**

`200` — the tick ran. `attemptedThisTick` is how many users were attempted now, `remaining` how many connected users are still owed a sync today, and the counters are the day's totals across ticks:

```json
{
  "day": "2026-10-22",
  "attemptedThisTick": 2,
  "remaining": 1,
  "usersSucceeded": 2,
  "usersFailed": 1,
  "gradesPosted": 4,
  "finished": false
}
```

`401` — the shared secret is missing or wrong:

```json
{
  "error": "Unauthorized"
}
```

`500` — the tick could not be carried out, for example the database was unreachable:

```json
{
  "error": "Daily sync failed"
}
```

`503` — `CRON_SECRET` is not configured on the server:

```json
{
  "error": "Scheduled jobs are not configured. Set CRON_SECRET to at least 32 characters."
}
```

### `POST /api/jobs/daily-sync`

Runs the same tick of the daily Canvas sync job as `GET /api/jobs/daily-sync`, for curl-style schedulers. Same shared secret, same response.

To check the job keeps the list current (acceptance: "checked two days in a row"): on two consecutive days, call the tick repeatedly (every 15 minutes) until `finished: true`, or open the `GET /api/jobs/daily-sync/runs` route afterwards — one `SyncRun` row per day means the job ran on both days, and that check needs no database access.

- **Method**: `POST`
- **Path**: `/api/jobs/daily-sync`

**Request**

No body. Send an `Authorization` header with the `CRON_SECRET` bearer token.

```bash
curl -i -X POST http://localhost:3000/api/jobs/daily-sync \
  -H "Authorization: Bearer <CRON_SECRET>"
```

**Response**

`200` — the tick ran:

```json
{
  "day": "2026-10-22",
  "attemptedThisTick": 2,
  "remaining": 1,
  "usersSucceeded": 2,
  "usersFailed": 1,
  "gradesPosted": 4,
  "finished": false
}
```

`401` — the shared secret is missing or wrong:

```json
{
  "error": "Unauthorized"
}
```

`500` — the tick could not be carried out, for example the database was unreachable:

```json
{
  "error": "Daily sync failed"
}
```

`503` — `CRON_SECRET` is not configured on the server:

```json
{
  "error": "Scheduled jobs are not configured. Set CRON_SECRET to at least 32 characters."
}
```

### `GET /api/jobs/daily-sync/runs`

Returns the last 7 daily-sync runs (one per America/New_York day) with their day totals, the failure kinds with counts, and the alert claim times, so anyone can check that the job ran — for example on two consecutive days — without database access. Same shared secret as the tick routes.

- **Method**: `GET`
- **Path**: `/api/jobs/daily-sync/runs`

**Request**

No body. Send an `Authorization` header with the `CRON_SECRET` bearer token.

```bash
curl -i http://localhost:3000/api/jobs/daily-sync/runs \
  -H "Authorization: Bearer <CRON_SECRET>"
```

**Response**

`200` — the most recent runs, newest first (up to 7). `failuresByKind` maps a failure kind to how many `SyncFailure` rows the run has (omitted kinds have none). `alertedAt` is when the run's failure alert was claimed (see the daily-sync section above) — the post itself may or may not have reached Discord — and is `null` for an unfinished or zero-failure run; `crashAlertedAt` is when a crash alert for that day was claimed, `null` when no crash was alerted that day:

```json
{
  "runs": [
    {
      "runId": "run-id",
      "day": "2026-10-22",
      "startedAt": "2026-10-22T04:00:00.000Z",
      "finishedAt": "2026-10-22T04:03:00.000Z",
      "usersTotal": 3,
      "usersSucceeded": 3,
      "usersFailed": 0,
      "gradesPosted": 4,
      "failuresByKind": {},
      "alertedAt": null,
      "crashAlertedAt": null
    }
  ]
}
```

`401` — the shared secret is missing or wrong:

```json
{
  "error": "Unauthorized"
}
```

`503` — `CRON_SECRET` is not configured on the server:

```json
{
  "error": "Scheduled jobs are not configured. Set CRON_SECRET to at least 32 characters."
}
```

### `GET /api/jobs/nightly`

Runs one tick of the nightly reminders job: the "Tonight" and "Due tomorrow" pushes, each at the student's own chosen reminder time. Like the daily sync, the job is a resumable tick, so a scheduler should call this every 15 minutes; each tick handles the students whose most recent scheduled reminder time has already struck and stops starting new ones once 30 seconds of the tick are spent.

Each reminder is tied to a scheduled occurrence: the instant in America/New_York when wall clock `HH:MM` struck (today's if it is past, otherwise yesterday's), so a 23:45 reminder seen by the 00:05 tick is still delivered, keyed to the previous New York day, with the messages computed as of that evening — "due tomorrow" then means the day after the evening the student asked about. A reminder that falls inside the spring-forward gap (like 02:30) counts as one wall-hour later; a fall-back repeat counts as its first pass. Lateness is measured in real minutes since the occurrence instant: more than 3 hours old (the scheduler was down) the day is claimed but nothing is sent.

A candidate is a student with the `notifyTonight` or `notifyDueTomorrow` preference on who has at least one push subscription or at least one registered device. Before anything is sent the tick claims the night by creating the `NightlyDelivery` row, so delivery is at-most-once even when two ticks overlap — and that one row claims the whole night's bundle, so a crash between the "Tonight" push and the "Due tomorrow" push loses the second message by design. The messages come from the same wording as the today list, ranked by the same engine, with duplicate suppression between the two messages (see the messages under `GET /api/notifications/preferences`), and each push is sent with a 2-hour expiry, so it expires 2 hours after it is sent. A message counts as delivered only when at least one of the student's devices on the chosen channel responded — each message goes to one channel per student, Apple push first with the website as fallback, as described under "Notification delivery: one channel per student". An attempt that delivered nothing — every send failed, or the student's ranked list could not be loaded — gives the claim back, and later ticks that night retry the whole bundle until the 3-hour late limit closes the night, except when an Apple push failed: it may still have arrived, so that night keeps its claim and is not retried; `failed` counts those students as well as the failed messages. Once anything was delivered, or there was nothing to send, or the occurrence was too late, the night stays claimed and is never re-sent; a partially delivered bundle keeps its claim, so the one undelivered message of the pair is dropped rather than repeated. One failed student never stops the rest, and each tick visits the owed students in a random order, so students whose sends keep failing cannot eat the whole tick budget and starve the others.

This route is protected by the same shared secret as the daily sync. Send `Authorization: Bearer <CRON_SECRET>`. See `.env.example` for scheduling examples.

- **Method**: `GET`
- **Path**: `/api/jobs/nightly`

**Request**

No body. Send an `Authorization` header with the `CRON_SECRET` bearer token.

```bash
curl -i http://localhost:3000/api/jobs/nightly \
  -H "Authorization: Bearer <CRON_SECRET>"
```

**Response**

`200` — the tick ran. `day` is the New York day of the tick, `due` how many students owed a reminder now (today's or last night's occurrence, whichever struck), `sent` how many messages delivered at least one push this tick, `failed` how many messages were attempted where no subscription delivered — a student whose ranked list failed to load or timed out adds one here as well — `nothingToSend` claimed students with nothing worth a push, `skippedLate` claimed-but-not-sent students whose occurrence was more than 3 hours old, and `remaining` owed students this tick did not get to (a claim lost to an overlapping tick counts as handled, not as remaining). A delivery row counts against the occurrence's New York day, so the day before midnight-carried reminders is their `NightlyDelivery` day, not this `day`.

```json
{
  "day": "2026-10-22",
  "due": 3,
  "sent": 4,
  "failed": 1,
  "nothingToSend": 0,
  "skippedLate": 1,
  "remaining": 1
}
```

`401` — the shared secret is missing or wrong:

```json
{
  "error": "Unauthorized"
}
```

`500` — the tick could not be carried out, for example the database was unreachable:

```json
{
  "error": "Nightly reminders failed"
}
```

`503` — `CRON_SECRET` is not configured on the server:

```json
{
  "error": "Scheduled jobs are not configured. Set CRON_SECRET to at least 32 characters."
}
```

### `POST /api/jobs/nightly`

Runs the same tick of the nightly reminders job as `GET /api/jobs/nightly`, for curl-style schedulers. Same shared secret, same response.

- **Method**: `POST`
- **Path**: `/api/jobs/nightly`

**Request**

No body. Send an `Authorization` header with the `CRON_SECRET` bearer token.

```bash
curl -i -X POST http://localhost:3000/api/jobs/nightly \
  -H "Authorization: Bearer <CRON_SECRET>"
```

**Response**

`200` — the tick ran:

```json
{
  "day": "2026-10-22",
  "due": 3,
  "sent": 4,
  "failed": 1,
  "nothingToSend": 0,
  "skippedLate": 1,
  "remaining": 1
}
```

`401` — the shared secret is missing or wrong:

```json
{
  "error": "Unauthorized"
}
```

`500` — the tick could not be carried out, for example the database was unreachable:

```json
{
  "error": "Nightly reminders failed"
}
```

`503` — `CRON_SECRET` is not configured on the server:

```json
{
  "error": "Scheduled jobs are not configured. Set CRON_SECRET to at least 32 characters."
}
```

---

### `POST /api/events`

Records one usage event for the study. Both the website and the iOS app call it. Only the signed-in user's id, the event name, the client, and the time are stored — the body cannot carry any other fields, and event names are short identifiers, never free text.

The website currently sends `app_open` (a signed-in page load), `sync_now` (a successful Canvas sync), and `setup_confirmed` (a saved grade setup). The iOS app sends its own events with `client` set to `app`.

- **Method**: `POST`
- **Path**: `/api/events`

**Request**

JSON body with exactly:

- `event` (string) — lowercase identifier, letters, digits, and `_`, with optional `.` sections, at most 64 characters, for example `app_open` or `today.mark_done`
- `client` (string) — `web` or `app`

```bash
curl -i -X POST http://localhost:3000/api/events \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "Content-Type: application/json" \
  -d '{"event":"app_open","client":"web"}'
```

**Response**

`201` — the event was stored:

```json
{
  "ok": true
}
```

`400` — malformed body, an event name that isn't an identifier, an unknown client, or extra fields:

```json
{
  "error": "Invalid body"
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

---

### `GET /api/today`

Returns the student's ranked to-do list in one call, so the website and the mobile app show the same order. Only work the student can still act on is listed: graded work, work already handed in, and excused work never appear. Work the student marked done — even if Canvas has not graded it yet — and work skipped for today's New York day never appear either; skipping comes back the next New York day, and undone work becomes eligible again. An item an undo (or a skip's expiry) makes eligible only shows up again if it is still open: not graded, not handed in, not excused, and not more than 7 New York calendar days overdue. Items are grouped by their due calendar day in New York; overdue work from the last 7 New York calendar days is pulled into today's group — it is not simply first, and a bigger item due tonight can rank above it — while work more than 7 calendar days overdue is left out entirely. Within a day, items rank by share of the final grade divided by the estimated hours; work without a due date comes last.

- **Method**: `GET`
- **Path**: `/api/today`

**Request**

No body. Send an `Authorization` header with the Priority bearer token.

Optional query parameter `hours=N` builds a plan that fits in `N` hours of work. `N` must be a number from 0.5 to 12; anything else (a non-number, a value outside the range, or `hours` given more than once) is rejected with `400`.

```bash
curl -i http://localhost:3000/api/today \
  -H "Authorization: Bearer opaque-bearer-token"

curl -i "http://localhost:3000/api/today?hours=3" \
  -H "Authorization: Bearer opaque-bearer-token"
```

**Response**

`200` — the ranked list:

```json
{
  "generatedAt": "2026-10-14T16:30:00.000Z",
  "items": [
    {
      "rank": 1,
      "assignmentId": "assignment-id-1",
      "courseId": "course-id",
      "courseName": "Algorithms",
      "title": "Project 1",
      "htmlUrl": "https://canvas.example.edu/courses/123/assignments/456",
      "dueAt": "2026-10-14T17:00:00.000Z",
      "dueDay": "2026-10-14",
      "overdue": false,
      "share": 50,
      "hours": 2,
      "estimated": true,
      "score": 25,
      "reason": "Due today, 50 percent of your grade, about 2 hours",
      "boundary": null
    },
    {
      "rank": 2,
      "assignmentId": "assignment-id-2",
      "courseId": "course-id",
      "courseName": "Algorithms",
      "title": "Quiz",
      "htmlUrl": null,
      "dueAt": "2026-10-15T17:00:00.000Z",
      "dueDay": "2026-10-15",
      "overdue": false,
      "share": 15,
      "hours": null,
      "estimated": false,
      "score": 15,
      "reason": "Due tomorrow, 15 percent of your grade, could drop you below an A",
      "boundary": { "letter": "A", "cutoff": 90, "direction": "at-risk", "distance": 2 }
    }
  ],
  "hoursFilter": null
}
```

Field meanings:

- `rank` — the item's 1-based position in the full ranked list.
- `htmlUrl` — the Canvas assignment URL, or `null` when the assignment has no Canvas URL.
- `dueAt` — the real due timestamp, `null` for work without a due date.
- `dueDay` — the item's due calendar day, `YYYY-MM-DD` in America/New_York, `null` for undated work. Overdue work keeps its real day here even though it ranks within today.
- `overdue` — true when the due time has passed.
- `share` — the item's share of the final grade in percent, `null` when the course's grading setup does not put it in the math yet.
- `hours` — the work estimate from the student's saved plan's total (see `POST /api/assignments/[assignmentId]/plan`) while that plan's hash still matches the assignment, `null` when no plan exists or the saved plan no longer matches the assignment's current inputs (a Canvas edit the plan has not caught up with yet).
- `estimated` — `false` when `hours` is `null`; the plan fills such an item in as 1 hour, the same default the ranking's score divides by.
- `score` — `share` divided by the hours used (`null` hours count as 1), or `null` when `share` is unknown.
- `reason` — one one-line summary of why the item ranks where it does: when it is due, how much of the grade it carries, how long it takes, and any letter-cutoff risk.
- `boundary` — a letter-cutoff flag produced for the item, or `null` when no flag was produced. `null` does **not** mean the course is safe: besides the course not being near a cutoff, or the item being too small to move it, no flag is also produced when the course has no confirmed grading setup, no saved cutoffs, a grade that cannot be calculated, or a final exam weight held outside the categories. A client must never show `null` as "you are safe". When a flag is present, `direction` `at-risk` means a zero on this item could drop the grade below `letter` (`cutoff`), and `direction` `within-reach` means full marks on it could lift the grade up to that letter; `distance` is how far the current grade sits from the cutoff.

`200` — with `?hours=3`: the ranked list is walked in rank order and an item is kept while the running total of its hours fits in the budget. An item that would not fit is skipped, and smaller items further down the list still fit, so the time is filled without ever reordering. Unestimated items count as 1 hour. `plannedHours` is the total the kept items bill, `unestimatedCount` how many of them had no estimate, and `skippedCount` how many ranked items were left out because they did not fit — kept items plus `skippedCount` always add up to the full ranked list, so an empty result reads as "nothing fits" instead of "there was nothing". Kept items keep their original `rank` numbers, so a plan and the full list stay comparable:

```json
{
  "generatedAt": "2026-10-14T16:30:00.000Z",
  "items": [
    { "rank": 1, "assignmentId": "assignment-id-1", "...": "..." },
    { "rank": 3, "assignmentId": "assignment-id-3", "...": "..." }
  ],
  "hoursFilter": { "hours": 3, "plannedHours": 3, "unestimatedCount": 0, "skippedCount": 1 }
}
```

Without `?hours`, every item is returned and `hoursFilter` is `null`.

The `hours` each item carries come from its saved plan's `totalMinutes` (see `POST /api/assignments/[assignmentId]/plan`) while the plan still matches the assignment, so planned items are billed their real estimate both here and in the ranking; items without a matching plan count as 1 hour and `?hours=N` returns the first `N` ranked items unchanged. A plan query that fails never takes Today down: the list ranks on its other signals.

`400` — the `hours` query is not a number between 0.5 and 12, or given more than once:

```json
{
  "error": "Hours filter must be a number between 0.5 and 12."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

---

### `GET /api/today/spread`

Packs the saved plan steps of the student's open work into the evenings left before each item is due, so a student can see tonight and the following nights laid out at once. It reads the same open work as `GET /api/today` (done, handed-in, excused, and skipped-tonight items are already excluded by the same loader) and the same saved plans, and only answers with a layout: it never calls the AI and writes nothing, so spreading the work can never change it.

- **Method**: `GET`
- **Path**: `/api/today/spread`

**Request**

No body. Send an `Authorization` header with the Priority bearer token.

Query parameter `hours=N` is required: the time budget for each evening, a number from 0.5 to 12. Anything else — a missing value, a non-number, a value outside the range, or `hours` given more than once — is rejected with `400`, with the same message the `GET /api/today` hours filter uses.

```bash
curl -i "http://localhost:3000/api/today/spread?hours=2" \
  -H "Authorization: Bearer opaque-bearer-token"
```

**Response**

`200` — the packed evenings:

```json
{
  "generatedAt": "2026-10-14T16:30:00.000Z",
  "today": "2026-10-14",
  "evenings": [
    {
      "day": "2026-10-14",
      "minutes": 30,
      "steps": [
        {
          "assignmentId": "assignment-id-1",
          "title": "Problem set",
          "course": "Algorithms",
          "stepTitle": "Read the brief",
          "minutes": 30,
          "overBudget": false
        }
      ]
    }
  ],
  "overflow": [
    {
      "assignmentId": "assignment-id-2",
      "title": "Quiz",
      "course": "Algorithms",
      "stepTitle": "Review every chapter",
      "minutes": 300,
      "overBudget": true,
      "dueDay": "2026-10-15",
      "reason": "before-due"
    }
  ],
  "unplanned": [
    { "assignmentId": "assignment-id-3", "title": "Essay", "dueDay": "2026-10-16" }
  ]
}
```

How the packing works:

- Evenings run from today through 14 calendar days ahead, inclusive — 15 evenings — in America/New_York, each with the `hours` budget in minutes, rounded down to whole minutes (0.509 hours is a 30-minute evening, never 31). Calendar days, not 24-hour blocks, so a DST shift never moves an evening.
- An evening is after a morning deadline: an item whose due time is before 18:00 in New York must be finished the evening before its due day, so its last usable evening is the day before the due day. An item due today before 18:00 that is not yet overdue has no usable evening at all, so all of its steps go to `overflow`. Overdue items count as due today: tonight is their last evening.
- Items are packed by their last usable evening, earliest first (by the real, unclamped day, so work due far ahead sorts behind nearer work even though both clamp to the window's last evening), then in the ranked order `GET /api/today` produces. Overdue items sort within today; items with no due date sort after every dated one and may use any evening in the window.
- Only a saved plan whose hash still matches the assignment (the same comparison the ranking's `hours` use) contributes steps. An item without a current plan is listed in `unplanned`, never spread on a stale plan.
- Steps stay in order and are never split. Each goes to the earliest evening with room on or before its item's last usable evening, and an item's steps only ever move forward in time: each lands on the same evening as, or a later evening than, the item's previous step. Once one step of an item cannot be placed, every later step of that item overflows with it.
- A step longer than the whole evening budget takes an otherwise empty evening by itself and is flagged `overBudget: true`.
- Steps that cannot be placed land in `overflow`; nothing is silently dropped and nothing is ever placed after its last usable evening.

Field meanings:

- `today` — today's New York day, `YYYY-MM-DD`; the evenings are counted from it.
- `evenings` — every evening that received steps, in day order (tonight first when it has any), each with its `day`, the total `minutes` placed, and the `steps`. Steps carry the assignment's `assignmentId`, `title` and `course`, the step's `stepTitle` and `minutes`, and `overBudget`.
- `overflow` — the steps that could not be placed, with the item's real `dueDay` (`null` for undated work) and a `reason`: `before-due` when the item's last usable evening sits inside the window (or before it — work due this morning already missed tonight), `window` when the item is undated or due past the next two weeks. Clients show the first as "Didn't fit this schedule before it's due" and the second as "Didn't fit this schedule in the next 15 days", with the note that a different order or more time per evening may fit more — the packing is greedy, so the headings must not claim the work itself is impossible.
- `unplanned` — the open items that have no current plan, in the same last-usable-evening-then-rank order as the packing, by `title`. They have no steps to spread until a plan is made.

An empty result reads as "nothing to spread": `evenings`, `overflow` and `unplanned` are all empty when the student has no open work.

`400` — `hours` is missing, not a number between 0.5 and 12, or given more than once:

```json
{
  "error": "Hours filter must be a number between 0.5 and 12."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

---

### `POST /api/today/items/[assignmentId]/done`

Marks one to-do item done: it disappears from `GET /api/today` immediately and stays gone until it is undone — even if Canvas has no grade for it yet. The assignment must belong to one of the student's CURRENT courses, or the route answers `404`. Every call also appends one record to the tap event log (`done`), which the ranking study later reads; the record keeps the item's course id and Canvas id, so it stays identifiable even after a sync removes the assignment row itself.

- **Method**: `POST`
- **Path**: `/api/today/items/[assignmentId]/done`

**Request**

Send an `Authorization` header with the Priority bearer token, and optionally:

- `X-Priority-Client: web` or `X-Priority-Client: app` — which client sent the tap; recorded on the event as sent. Any other value — or no header at all — is recorded as `unknown`.
- `X-Priority-Request-Id` — an idempotency key of at most 100 characters. Retrying the same action with the same key returns the first response again and never writes a second event or state change; without the key, every call counts. Clients should generate one key per tap, not per retry.
- An optional JSON body saying what the client had on screen when the student tapped, so the study can tell whether the tested behaviour sat at the top of the list: `{ "rank": <the item's rank from GET /api/today>, "listGeneratedAt": "<that response's generatedAt>" }`. Both fields are optional; the server also stores where the item sat in the list it computes at the moment of the tap (`serverRank`). A body that is not a JSON object, or a field of the wrong form, is rejected with `400`.

```bash
curl -i http://localhost:3000/api/today/items/assignment-id-1/done \
  -X POST \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "X-Priority-Client: web" \
  -H "X-Priority-Request-Id: tap-0f3e2b" \
  -d'{ "rank": 1, "listGeneratedAt": "2026-10-14T16:30:00.000Z" }'
```

**Response**

`200` — the item is done:

```json
{
  "assignmentId": "assignment-id-1",
  "status": "done"
}
```

The same request retried with the same `X-Priority-Request-Id` returns this exact body again, with no further writes.

`400` — the body is not a JSON object, `rank` is not a positive integer, `listGeneratedAt` is not an ISO date-time, or `X-Priority-Request-Id` is longer than 100 characters:

```json
{
  "error": "rank must be a positive integer."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the assignment does not exist, does not belong to the student, or belongs to one of their not-current courses:

```json
{
  "error": "Assignment not found."
}
```

---

### `POST /api/today/items/[assignmentId]/skip`

Hides one to-do item for the rest of today, in New York: it disappears from `GET /api/today` immediately and reappears at midnight ET — actually, only if it is still open (not graded, not handed in, not excused, and not more than 7 New York calendar days overdue). The assignment must belong to one of the student's CURRENT courses, or the route answers `404`. Skipping never overwrites a done state: if the item is done, the tap is logged as `skip` exactly as the student made it, but the item stays done and this route reports `done`. Every call also appends one record to the tap event log, which keeps the item's course id and Canvas id even after the assignment row is synced away.

- **Method**: `POST`
- **Path**: `/api/today/items/[assignmentId]/skip`

**Request**

Send an `Authorization` header with the Priority bearer token, and see the done route for the `X-Priority-Client`, `X-Priority-Request-Id` and JSON body (`rank` / `listGeneratedAt` from `GET /api/today`) options and its `400` responses.

```bash
curl -i http://localhost:3000/api/today/items/assignment-id-1/skip \
  -X POST \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "X-Priority-Client: app"
```

**Response**

`200` — the item is skipped for today (or reported still `done`, when it was done):

```json
{
  "assignmentId": "assignment-id-1",
  "status": "skipped"
}
```

`400` — a bad `X-Priority-Request-Id` or body, as on the done route.

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the assignment does not exist, does not belong to the student, or belongs to one of their not-current courses:

```json
{
  "error": "Assignment not found."
}
```

---

### `DELETE /api/today/items/[assignmentId]`

Undoes an item's done or skip state: the state row is removed, so `GET /api/today` lists the item again — if it is still open (not graded, not handed in, not excused, and not more than 7 New York calendar days overdue); undo does not bring back work that is no longer open. The assignment must belong to one of the student's CURRENT courses, or the route answers `404`. Every call also appends one record to the tap event log (`undo`), including a tap where there was no state left to remove — the tap itself is still what the student did. Every event keeps the item's course id and Canvas id, so study data outlives the assignment row.

- **Method**: `DELETE`
- **Path**: `/api/today/items/[assignmentId]`

**Request**

Send an `Authorization` header with the Priority bearer token; there is no body. See the `X-Priority-Client` and `X-Priority-Request-Id` header options and the `400` responses on the done route.

```bash
curl -i http://localhost:3000/api/today/items/assignment-id-1 \
  -X DELETE \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "X-Priority-Client: web" \
  -H "X-Priority-Request-Id: tap-0f3e2c"
```

**Response**

`200` — `undone` is `true` when a stored state was removed, `false` when there was none (the item was neither done nor skipped); the item shows on `GET /api/today` either way, if it is still open:

```json
{
  "assignmentId": "assignment-id-1",
  "undone": true
}
```

`400` — a bad `X-Priority-Request-Id`, as on the done route.

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the assignment does not exist, does not belong to the student, or belongs to one of their not-current courses:

```json
{
  "error": "Assignment not found."
}
```

---

### `POST /api/devices`

Registers the device token for one of the student's devices, so push notifications reach it. Each device keeps its own row: the body carries a `deviceId` (the app's stable identifier), and re-registering from the same device replaces that device's token. Students are allowed multiple devices — registering an iPhone does not retire an iPad.

A student's devices are capped at 10. Registering an extra device past the cap removes the row with the oldest update, so a device that has not re-registered for the longest time stops receiving pushes first.

A token registered by another account moves to the caller: registering a token removes it from any other row it is still tied to, including rows owned by a different student, before it is saved here. This risks breaking another app that expected its token to still report to the first account, and it is accepted on purpose: the token is an opaque per-device push address, and this app never exposes token values through any route, so a caller can only ever silence its own device.

Concurrent registrations from the same device converge on the same row; if the database reports a write conflict or unique violation from a concurrent request, the registration is retried whole, and after three failed attempts it returns `503`.

- **Method**: `POST`
- **Path**: `/api/devices`

**Request**

JSON body with:

- `token` (string) — the APNs device token, a hex string with an even number of characters, from 32 to 400 characters (case-insensitive; Apple does not fix the length in advance). It is stored lowercased.
- `platform` (string) — only `"ios"` is accepted today.
- `deviceId` (string) — a UUID identifying the device install (on iOS, `identifierForVendor`), case-insensitive. Stored lowercased.

```bash
curl -i -X POST http://localhost:3000/api/devices \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "Content-Type: application/json" \
  -d '{"token":"9f4b1c3d2e5a60718293a4b5c6d7e8f90112233445566778899aabbccddeeff0","platform":"ios","deviceId":"123e4567-e89b-12d3-a456-426614174000"}'
```

**Response**

`200` — the token was registered for the device:

```json
{
  "registered": true
}
```

`400` — the body is not JSON, or a field did not validate; each error is a plain sentence naming what was wrong:

```json
{
  "error": "Device token must be a hex string of 32 to 400 characters."
}
```

```json
{
  "error": "Only the ios platform is supported."
}
```

```json
{
  "error": "deviceId must be a UUID."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`503` — the registration kept losing to a concurrent registration and ran out of retries:

```json
{
  "error": "Couldn't register this device right now. Try again."
}
```

---

### `DELETE /api/devices`

Forgets a device token, used when the student logs out. The token is validated the same way POST validates it, trimmed, and matched lowercased. A token is removed only when it belongs to the student calling the route; if it is registered to nobody, or to another account, the response is the same, so no information about other accounts leaks.

- **Method**: `DELETE`
- **Path**: `/api/devices`

**Request**

JSON body with:

- `token` (string) — the device token to forget.

```bash
curl -i -X DELETE http://localhost:3000/api/devices \
  -H "Authorization: Bearer opaque-bearer-token" \
  -H "Content-Type: application/json" \
  -d '{"token":"9f4b1c3d2e5a60718293a4b5c6d7e8f90112233445566778899aabbccddeeff0"}'
```

**Response**

`200` — whether a token owned by the student was removed:

```json
{
  "removed": true
}
```

```json
{
  "error": "Device token must be a hex string of 32 to 400 characters."
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

### `POST /api/devices/test`

Sends one fixed Apple push test message ({ "title": "Priority", "body": "Notifications are on.", "url": "/today" }) to the caller's most recently updated registered device and reports the counts, each 0 or 1. `removed` counts the device token deleted because Apple answered 410, or 400 with a reason that says the token or topic is gone; everything else that does not reach the device is counted under `failed`. The limit of three calls per user per 10 minutes is shared with `POST /api/push/test` and counted per server instance (in memory), so it resets on deploy/restart; `Retry-After` carries the seconds remaining.

The server must have Apple push configured for this route to work: it needs the `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY` and `APNS_BUNDLE_ID` environment variables (see `.env.example`). Without them it always answers `503`, and nothing about web push changes.

- **Method**: `POST`
- **Path**: `/api/devices/test`

**Request**

No body. Send an `Authorization` header with the Priority bearer token.

```bash
curl -i -X POST http://localhost:3000/api/devices/test \
  -H "Authorization: Bearer opaque-bearer-token"
```

**Response**

`200` — the push went out; `sent` is 1 when Apple accepted the delivery, `failed` is 1 when it did not but the registration can still succeed later, and `removed` is 1 when the token was deleted:

```json
{
  "sent": 1,
  "failed": 0,
  "removed": 0
}
```

`401` — no valid app session:

```json
{
  "error": "Unauthorized"
}
```

`404` — the caller has no registered device yet:

```json
{
  "error": "No registered iPhone. Open the app and allow notifications first."
}
```

`429` — more than three test sends in 10 minutes (with `POST /api/push/test` against the shared limit); `Retry-After` carries the seconds remaining:

```json
{
  "error": "Too many test notifications. Try again later."
}
```

`503` — Apple push is not configured on this server:

```json
{
  "error": "Apple push is not set up on this server."
}
```

---

When you add a route, copy the section above and fill in the new route: keep the section heading in the same `METHOD /path` backticked form, and give it a **Method** line, a **Path** line, a **Request** part, and a **Response** part with a JSON example for every status code it returns.

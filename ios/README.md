# Priority iOS app

SwiftUI app for iPhone, iOS 17 and later. Bundle id: `com.prioritycapstone.Priority`.

The project uses Xcode's folder-synced groups, so any `.swift` file you add under `ios/Priority/` is picked up automatically. No project file edits are needed for the app target. `ios/Shared/` is compiled into both the app and the Today widget. The widget extension's sources live in `ios/PriorityWidget/`.

## Run in the Simulator

1. Open `ios/Priority.xcodeproj` in Xcode 16 or later.
2. Pick the **Priority** scheme and any iPhone simulator.
3. Press **Run** (⌘R).

From the command line:

```bash
xcodebuild -project ios/Priority.xcodeproj -scheme Priority -destination 'platform=iOS Simulator,name=iPhone 16 Pro' build
```

## Run on your iPhone

1. Plug in the iPhone and tap **Trust** on the phone.
2. On the phone, turn on **Settings → Privacy & Security → Developer Mode** and restart when asked.
3. In Xcode, select the **Priority** target → **Signing & Capabilities** → **Team** and pick your Apple ID. A free Personal Team works for your own phone.
4. Pick your iPhone as the run destination and press **Run**.
5. The first time, the phone may block the app. Open **Settings → General → VPN & Device Management**, trust your developer certificate, then run again.

Don't commit your Team selection. `DEVELOPMENT_TEAM` is left blank on purpose so each person signs with their own account until the team's Apple Developer account is approved (PR-025).

The Today widget uses an App Group. Provisioning that group on a free Personal Team is not verified. If signing fails on the capability, see [Today widget](#today-widget) below.

## Configuration (PURITY-097 setup)

The app reads three Info.plist keys, which `ios/Info.plist` fills in from `ios/Config.xcconfig`:

| Info.plist key | Meaning |
| --- | --- |
| `SUPABASE_URL` | Your Supabase project URL, e.g. `https://abcd.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | Supabase publishable (anon) key from Project Settings -> API keys |
| `API_BASE_URL` | Base URL of the deployed Priority website, e.g. `https://priority.example.com` |

The committed `ios/Config.xcconfig` holds placeholders only. For real values, copy the keys into
`ios/Config.local.xcconfig`, a file that is gitignored, so no real key is ever committed:

```text
SUPABASE_URL = https:/$()/abcdefgh.supabase.co
SUPABASE_PUBLISHABLE_KEY = sb_publishable_xxxxxxxxxxxx
API_BASE_URL = https:/$()/priority.example.com
```

`Config.xcconfig` ends with `#include? "Config.local.xcconfig"`, so the gitignored file overrides the
placeholders when it exists.

Because `//` starts a comment in .xcconfig files, a plain `https://...` value would be truncated. Write
URLs with the `$()` trick — `$()` expands to nothing and breaks up the double slash:
`https:/$()/abcdefgh.supabase.co` becomes `https://abcdefgh.supabase.co` in the app.

## Local development against an http:// API

App Transport Security blocks plain http by default. Two ways to point the app at a local API:

1. Preferred: use the deployed https `API_BASE_URL`.
2. Dark-mode-the-attempt-at-your-own-risk: the **Debug configuration only** gets an ATS exception
   (`NSAllowsLocalNetworking`) in `ios/Info-debug.plist` (wired as `INFOPLIST_FILE` for Debug), which
   allows http against `localhost` and local network addresses. The Release build still ships the
   plain `ios/Info.plist` with no exception.

## How signing in works

- Request: `POST {SUPABASE_URL}/auth/v1/token?grant_type=password`, headers `apikey` and
  `Content-Type: application/json`, body `{"email": ..., "password": ...}` (plain URLSession, no SDK).
- The app then calls `GET {API_BASE_URL}/api/auth/me` with `Authorization: Bearer <access_token>` to
  confirm the account, the same call the website makes, so it is the same account.
- When the access token is within 60 seconds of expiring, the app refreshes using
  `grant_type=refresh_token`. A 401 from the API triggers one refresh and one retry; failing that, the
  student is signed out.
- Sign out calls `POST {SUPABASE_URL}/auth/v1/logout?scope=local` with the bearer token — only this
  device's session is revoked, so the student stays signed in on the website — and clears local storage
  first, so it works offline. Afterwards, with the old session, it deletes this device's push token via
  `DELETE /api/devices` and then revokes the session. If the delete fails, the row moves to the next
  account that registers this phone, because registering a token reassigns it globally.

The session is restored from the Keychain on every launch, so the student stays signed in across app
restarts. The 60-second expiry window is checked before **every** API request (not just launch), so a
stale token is refreshed on the spot. Concurrency is handled: all simultaneous requests share one
in-flight refresh, and a refresh result is persisted only if the session it refreshed is still the
current one — a refresh that lands after a sign-out is thrown away. A refresh Supabase refuses means
the stored session is dead, so the student is signed out; an outage (5xx, timeouts, no network) keeps
the session and shows "Couldn't reach Priority. Check your connection."

## Where tokens live

No token or password is ever written to `UserDefaults` or to logs. The whole session (access token, refresh token
and expiry, one JSON payload) is a single Keychain generic password item with service
`com.prioritycapstone.Priority` and accessibility
`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, so it survives restarts but never syncs to other
devices; every `SecItemAdd`/`SecItemDelete`/`SecItemCopyMatching` status is checked in
`ios/Priority/TokenStore.swift`. `UserDefaults` holds non-secret values only: the sign-out delete
that failed must be retried next launch, whether the notification prompt has already been shown once
this install (so it is never shown twice), and the Appearance choice (System, Light or Dark). The
APNs device token is not stored anywhere; it lives in memory only and is re-posted to `/api/devices`
on every launch, sign-in and return to the foreground, so the request is idempotent and repairs a
vanished registration row.

Sign-in error messages match the website exactly:

| Supabase `error_code` | Message |
| --- | --- |
| `invalid_credentials` | Wrong email or password. Check them and try again. |
| `email_not_confirmed` | Confirm your email first. Check your inbox for the link. |
| network failure | Couldn't reach Priority. Check your connection. |
| anything else | Something went wrong. Please try again. |

## Light and dark mode

The app follows the system appearance by default and also offers a manual choice: **Account →
Appearance**, with System, Light and Dark (default System). The choice is stored in `UserDefaults`
under the `appearance` key and applied once at the app root via `preferredColorScheme`, so every
screen switches together and an unknown stored value falls back to System.

Text and surface colors come from `ios/Shared/Theme.swift`, which defines light and dark values for
each token as dynamic `UIColor`s backed by the trait environment. Dark values are the palette the app
has always had; light values match the website's `html[data-theme="light"]` tokens in
`src/app/globals.css`. The accent and launch colors come from the asset catalog, which follows the
same split: AccentColor and LaunchBackground carry a light default and a dark appearance, and the
LaunchMark imageset ships light PNGs as the default with the original dark PNGs as the dark
appearance (`ios/design/render-icon.swift` renders both sets). Native controls (lists, toolbars,
toggles, pickers) use the system colors that iOS picks for the active appearance.

The launch screen always follows the phone's setting, so a Light or Dark choice that differs from the
phone shows the phone's color for a moment at launch.

## Tests

The pure auth logic (error-code mapping, token-expiry window, response parsing, URL building, config
validation) is covered by the `PriorityTests` unit test bundle:

```bash
xcodebuild -project ios/Priority.xcodeproj -scheme Priority -destination 'platform=iOS Simulator,name=iPhone 15' test
```

If the destination name is ambiguous on your machine, use a device id from `xcrun simctl list devices available`.

## Today screen

Once signed in, the app shows the Today list from `GET /api/today`, in the server's order with the same
reasons, due labels, share badges and letter-cutoff tags as the website (`ios/Priority/TodayItem.swift`
mirrors `src/lib/today-list.ts`).

- **Swipe left** on a row to mark it done (`POST /api/today/items/{id}/done`). The row leaves at once and
  an Undo bar stays for 6 seconds; Undo waits for the Done to land, then calls
  `DELETE /api/today/items/{id}`. Both send `X-Priority-Client: app` and a fresh `X-Priority-Request-Id`.
- **Pull down** to run Sync now (`POST /api/canvas/sync`), then reload the list.
- **Tap a row** to open the assignment in Canvas (https links only).
- **Empty and error states:** "You're all caught up!" when nothing is open, and "You're offline" with a
  Try again button when there's no connection. A failed reload or sync keeps the list on screen with a
  notice.

Every API call goes through `AuthModel.request`, which applies the same rules as sign-in: refresh within
60 seconds of expiry, one refresh and retry on a 401, and sign out only when Supabase refuses the session.

## Today widget

A home-screen and lock-screen widget shows the first open item: title, course, due text, share of the grade, and the letter tag when the row has one. An empty list shows "You're all caught up!". When there is nothing to show yet, the snapshot can't be read, its version is one the widget doesn't know, it was written on a different New York day, or a row that was not already overdue has reached its deadline, it says "Open Priority to update". Tapping it opens Today through `priority:///today`. Any other host or path is ignored. If nobody is signed in, the app shows the log-in screen.

The app writes that snapshot after every Today list it puts on screen, including after Done and Undo, then asks WidgetKit to reload. The file is JSON in the App Group container `group.com.prioritycapstone.Priority` (`today-snapshot.json`), written atomically with complete-until-first-user-authentication protection, so the widget can read it on a locked phone after the first unlock. It holds the first row's displayed fields, that row's `dueAt` when the server sent one, the list's `generatedAt`, the New York day it was written, and how many items are still open. The due line is the text from when the list was saved. The widget drops the row once that deadline passes, when the row was not already overdue, and at the next New York midnight. The widget does not call the network or read the Keychain. Title, course, due text, share of grade, and the letter tag are marked privacy-sensitive, so iOS redacts them when the phone is locked and notification content is hidden.

Sign-out clears the file before anything else, including while the revoke call is still in flight. A refused refresh does the same thing, which is how a deleted account or an expired session gets here. Signing in as someone else clears it again before that account is shown. A Today response that was already in flight for the previous student does not write.

The extension target is **PriorityWidget**, bundle id `com.prioritycapstone.Priority.Widget`, iOS 17, embedded in the app. Families: small, medium, and the rectangular lock screen widget. `DEVELOPMENT_TEAM` is blank on this target too.

The App Group entitlement is already listed in `ios/Priority/Priority.entitlements` and `ios/PriorityWidget/PriorityWidget.entitlements`. Provisioning it on a free Personal Team is not verified.

- **Paid team.** Pick your team on both the Priority and PriorityWidget targets in Signing & Capabilities, and let Xcode register the group `group.com.prioritycapstone.Priority` when it asks. Don't commit the team id.
- **Free Personal Team.** Provisioning the App Group on a free Personal Team is not verified. If the group container isn't available, the app skips the snapshot, with no crash and no error log, and the widget says "Open Priority to update".

The same skip is what an unsigned build does (`CODE_SIGNING_ALLOWED=NO`): `containerURL(forSecurityApplicationGroupIdentifier:)` comes back nil, and the app does not touch the file.

## Notifications

The app opens the right screen from a tapped notification. A push carries the same `kind` and `url`
the website's pushes do, at the top level of the payload next to `aps`:

```json
{ "aps": { "alert": { "title": "Grade posted", "body": "..." } }, "kind": "grade-posted", "url": "/classes/<course id>" }
```

| `url` | Opens |
| --- | --- |
| `/today` | Today, reloaded (Tonight and Due tomorrow) |
| `/classes/<course id>` | That class (Grade posted) |
| `/classes` | The class list |

Anything else falls back to `kind`. Try one in the Simulator, once the app has notification permission:

```bash
xcrun simctl push booted com.prioritycapstone.Priority payload.json
```

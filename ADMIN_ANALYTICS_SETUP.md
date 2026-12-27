# Movie Hub admin workspace

The admin homepage is `/`. It has Dashboard, Movies, Audience and Reports tabs. Movies uses a four-column poster grid with 16 results per page, server-side search, and no iframe or duplicate scrolling. The old `/reports.html` remains as a legacy direct link. All admin data requests use `ADMIN_PASSWORD` from the Netlify environment; there is no default admin password.

The Audience tab lists only installations that have registered with the new app version. Each receives a random `Viewer-...` username and reports its version name and build number. The "latest" group is the highest build number among registered installations; "older" means a lower build number. The admin can send a message to one selected installation or to all/latest/older groups, with a destination of app home, Movies, Play Store, or a specific movie. A campaign's eligible audience is estimated when it is created; devices that install after it was sent do not receive it. If someone updates before polling an older-version campaign, they no longer match that campaign.

The app silently creates its anonymous installation ID and registers its app version and server-assigned username. No account or identity screen is shown. The app stores a private inbox token on the device and sends its hash to the backend. Android WorkManager polls for pending messages with a 15-minute minimum interval, then acknowledges them after posting local notifications. Android may delay checks due to power or network conditions, and notifications require the operating system's notification permission. Registration itself does not request that permission. This is not instantaneous push delivery. The admin message and user list endpoints require `ADMIN_PASSWORD`; the device poll endpoint requires its private token. New usernames and version data appear only after the updated app is published and opened.

The Slideshow manager saves lineups of 1–8 catalog movies as templates. An admin may activate one template per audience: all users, installations under 7 days old, installations under 28 days old, less active installations (under 30 foreground minutes in the last 28 days), and highly active installations (at least 4 foreground hours in the last 28 days). New-user segments take precedence, then activity segments, then all users. If no segment has an active template, the app keeps its existing local recommendations. The public `/api/slideshows/current` endpoint reads a compact configuration and per-installation activity summary; it does not scan the catalog on each app request. The app refreshes this selection at most every 15 minutes while its home screen is created.

## Rollout

1. Keep the existing production `ADMIN_PASSWORD` Netlify environment variable. Deploy this backend first.
2. Build and publish the companion Flutter app update from `D:\moviehub`. The old app does not emit usage events, hold report receipts, or register for admin messages.
3. Update the Google Play Data safety disclosure and public privacy policy to match anonymous usage events, favorite IDs and user-submitted report details. The in-app policy and backend policy text have been updated in this workspace.
4. Visit `/`, sign in with the existing password, and inspect Dashboard, Movies and Reports. Metrics begin collecting once people use the updated app. There is no historical backfill.

## Metrics and notifications

`POST /api/analytics` writes one record per anonymous installation per UTC day to Netlify Blobs. Each foreground minute sends a duration increment and a random event ID. Requests are retried from the phone and duplicate IDs are ignored. Playback events are sent after about 15 seconds of actual playback. Reported watch counts are playback starts, not full views. The server derives genres from the current movie catalog. Active installations count distinct anonymous IDs seen in the selected period, not Play Store installs or uninstall status. App hours measure foreground time, not video-only viewing.

The user-growth graph shows cumulative tracked installations and daily active installations. Activity filters are 1, 7 and 28 days. Genre filters are all time, 1, 2 and 28 days. Favorite filters are all time, 1, 2 and 28 days. Legacy favorite snapshots have no timestamp and therefore appear only under all time until synced by the updated backend.

Each new report receives a random private receipt. Only its SHA-256 hash is stored with the report. The app stores the receipt locally and Android WorkManager checks `/api/reports/updates` over HTTPS for that receipt. Resolving a report sends a local Android notification to the reporting installation when a background check runs and notifications are allowed. The worker is periodic with a 15-minute minimum interval and Android may delay execution for battery/network reasons. This is not an instant push notification. Notifications for reports made before this receipt feature cannot be routed to a specific installation. A notification opens the reported movie.

For larger audiences, move event aggregation to a dedicated analytics store; scanning up to 28 days of per-installation Blobs per dashboard request is suitable for a modest catalog/audience but will increase reads and latency as usage grows. Public app telemetry can be spoofed by a modified client; treat it as directional product analytics rather than billing or fraud evidence.

Run `npm test` to verify receipt isolation, report resolution and analytics idempotency. Use `npm run dev` after linking this repo to its Netlify site for local function testing.

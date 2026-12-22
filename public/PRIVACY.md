# Privacy Policy (Subly)

Last updated: 2026-12-22

## Summary

Subly is a Chrome extension that helps you keep track of your subscriptions in a Side Panel.

Your subscriptions are stored on your device. Subly has no server of its own, no analytics and no advertising, and the developer never receives your data.

If you authorize it, Subly uses your Google account to:

- Create, update and delete renewal events in a dedicated Google Calendar.
- Save and load a backup file in your Google Drive **appDataFolder** (a hidden, app-specific folder).

## Data Subly stores

### On your device

- Your subscriptions: name, price, currency, period, start date, and optionally categories and reminder.
- For synced subscriptions: calendar and event identifiers, time of the last sync, and last error.
- App settings: language, currency, sync and reminder preferences, and the identifier and date of your Drive backup.
- The latest exchange rates, so they are not requested again each time.

Subscriptions and settings are kept in `chrome.storage.local`. Exchange rates are kept in the extension's `localStorage`.

### In Google Drive (optional)

When you choose "Save backup", Subly saves a JSON file (`subly-state.json`) with your subscriptions and settings in your Drive appDataFolder.

- After the first backup, Subly updates it automatically when you add, edit or delete a subscription.
- The file is not visible among your other Drive files, and Subly cannot see those.

### In Google Calendar (optional)

Subly creates a calendar named "Subly Subscriptions" and adds a recurring all-day event for each subscription. Each event contains:

- A title with the subscription name.
- A description with the amount, billing period and, if set, categories.
- Your reminder preference and an internal Subly identifier.

Subly syncs when you ask it to, or whenever you save a subscription if you turn on automatic sync in Settings. Automatic sync is off by default on new installations; if you used an earlier version, it keeps the setting you had, which was on unless you turned it off. Google asks for your permission the first time. If you decline, nothing is sent to Google.

Google's permission covers all your calendars. Subly uses it only to:

- Read the list of your calendars, to find its own.
- Read, create, update and delete events in its own calendar.
- Update or delete events that earlier versions of Subly created in another calendar.

Subly does not read your other events.

## Data sharing

Subly does not sell your data or share it with anyone. Data is sent only to Google, as described above, and to the exchange rate service.

To convert currencies, Subly requests rates from `open.er-api.com`. The request contains only your base currency (for example, `USD`). As with any web request, the service can see your IP address.

Subly's use of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

## Permissions

- `storage`: save your subscriptions and settings on your device.
- `sidePanel`: show Subly in the Chrome Side Panel.
- `identity`: ask Google for access when you use Calendar or Drive.
- `calendar.google.com`: show the button that opens Subly, and refresh the page after a sync. Before refreshing, Subly checks whether you are editing an event.
- `www.googleapis.com`: use the Google Calendar and Google Drive APIs.
- `oauth2.googleapis.com`: revoke access when you disconnect Google.
- `open.er-api.com`: get exchange rates.

## Your choices

In Settings you can:

- Turn automatic Calendar sync on or off, and hide the button in Google Calendar.
- Delete the dedicated calendar with all its events.
- Disconnect Google. Existing events and your Drive backup are kept.
- Delete the data on your device. Your Google Calendar events and Drive backup are kept.

To delete the Drive backup, open Google Drive > Settings > Manage apps, find Subly and choose "Delete hidden app data".

## Contact

If you have questions about privacy, contact the developer via the support email listed on the Chrome Web Store listing.

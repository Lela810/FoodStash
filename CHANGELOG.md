# Changelog

## 0.4.0 - 2026-12-22

- Add configurable SMTP expiry reminders and low-stock notifications.
- Suggest products from existing inventory and Open Food Facts during desktop entry.
- Capture package sizes and group inventory by product and expiry.
- Add desktop appearance settings, configurable default expiry and relative date controls.
- Simplify navigation and improve tablet notifications.

## 0.3.0 - 2026-12-22

- Publish a moving latest container tag alongside each versioned release.
- Default Docker Compose to the latest published image, with an optional version override.

## 0.2.0 - 2026-12-22

- Add system-aware appearance settings and a compact light/dark toggle in tablet mode.
- Improve the 800 x 480 tablet layout, scanner handling and reuse of existing expiry dates.
- Include missing brands in lookup titles and improve product image presentation.

## 0.1.0 - 2026-11-12

- Initial cellar inventory app with keyboard-wedge barcode scanning and Open Food Facts lookup.
- Swiss-context exact-barcode lookup with German/French/Italian front-photo preference, persisted photos and graceful image fallbacks.
- Keyboard-free tablet layout via the Tablet mode button or `?tablet=1`, with global scanner capture, automatic product details, touch dates/quantity and hidden typing-only fields.
- In-stock tablet scans offer Add or Remove 1 with earliest-expiry batch details; out-of-stock scans open Add directly.
- Visibility-aware automatic inventory synchronization replaces the Refresh button and reports connection failures.
- Touchscreen-friendly expiry dates, separate stock batches, search, expiry filters, editing and consumption.
- Persistent SQLite inventory, non-root Docker image and local-first Compose deployment.
- Version-consistent documentation and stable-tag-only multi-platform GHCR publishing.

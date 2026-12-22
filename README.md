# FoodStash

Current release: **v0.4.0**

Your cellar, in order. A small, self-hosted web app for scanning food reserves, recording expiry dates on a touchscreen, and knowing what to use next.

## What it does

- USB/Bluetooth **keyboard-wedge scanners**: scan a barcode, look up the product on Open Food Facts, check its name, enter the printed expiry date and save.
- Large touch controls, native date picker, date shortcuts, quantity buttons and responsive tablet/phone layouts.
- Matching barcode, expiry date and package size additions increase an existing batch; different dates or sizes stay separate, with quantities, shelf/location and notes.
- Inventory grouped by barcode and ordered by earliest expiry, search, use-soon (today through seven days), past-expiry indicators, batch editing, consume one unit and confirmed batch removal.
- Desktop name entry suggests products from your inventory and Open Food Facts; selecting a suggestion fills available details without saving.
- SQLite persistence without external services or runtime packages. Stock management and manual entry work without internet once the page is loaded.

Expiry indicators are reminders, not food-safety advice. Always check the product label; the app does not distinguish best-before from use-by dates.

### Appearance

Open **Settings** in the navigation (or tablet header) and use the **Appearance** controls to choose **System**, **Light**, or **Dark**. In tablet mode, the sun/moon button shows the current appearance and toggles between light and dark. System is the default and follows your device's light/dark setting, including changes while the page is open. A manual choice is saved in this browser; select **System** to return to automatic behavior. Browser storage must be available to retain the choice after a reload; it is not shared between devices.

### Default expiry

Choose a default starting duration in **Settings** (also available from the tablet header). New batches start at today plus that duration, initially one year. The setting is stored only in this browser, not shared between devices, and requires browser storage to persist. This is a convenience, not a prediction: always check and select the printed date.

### Email notifications

**Security:** FoodStash has no built-in authentication or HTTPS. Anyone who can reach the app can view inventory, change notification recipients and trigger test emails. Use a trusted network, or put it behind an authenticated HTTPS reverse proxy. SMTP connection settings and credentials are configured by the server administrator, not through the web UI; they are never returned by the API. Protect the server, container configuration, backups and any mounted secret files from untrusted users.

SMTP is disabled until configured. Set these server environment variables before starting the application (for Compose, put non-secret values in `.env` or the environment):

```dotenv
FOODSTASH_SMTP_HOST=smtp.office365.com
FOODSTASH_SMTP_PORT=587
FOODSTASH_SMTP_SECURITY=starttls
FOODSTASH_SMTP_USERNAME=mailbox@example.com
FOODSTASH_SMTP_SENDER=mailbox@example.com
FOODSTASH_SMTP_PASSWORD_FILE=/run/secrets/foodstash_smtp_password
TZ=Europe/Zurich
```

Mount the password file read-only at that path using a local Compose override or your container platform's secret mechanism. Make it readable only by the container's FoodStash user (UID 10001) and trusted administrators. Alternatively `FOODSTASH_SMTP_PASSWORD` supplies the password directly, but environment variables can be visible in process or container inspection; do not commit credentials or put them in a shared `.env`. Use only one password source. The sender must be permitted by the mail server. For Microsoft 365, SMTP AUTH must be permitted for the tenant and mailbox; password-based SMTP AUTH or app passwords may not be available under your tenant's policies. OAuth is not supported. Use another compatible SMTP relay if password authentication is unavailable. FoodStash does not enable SMTP AUTH for you.

Supported transports are `starttls` (default, certificate verified), `tls` (implicit TLS), and `plain`. **Plain sends email and any configured credentials unencrypted**; choose it only for an explicitly trusted relay. No credentials are sent before STARTTLS succeeds.

In desktop **Settings**, save recipients and enable daily expiry reminders with the local server time and lead days, then send a test email. The default is disabled, 09:00 and seven days. The scheduler uses the server process's local timezone; Compose defaults to UTC and accepts a `TZ` setting such as above. It runs only while FoodStash is running, checks every minute, and catches up once after the chosen time if restarted later the same day. One reminder per local date covers items expiring today through the lead-day cutoff; past-expiry items are excluded. The saved state survives restart, including queued messages. SMTP failures are retried; a crash or connection failure after the server accepts a message but before FoodStash records success can cause a duplicate.

Low-stock alerts are configured per product in Settings and use the same recipients, independently of daily expiry reminders. Barcoded products sum all expiry batches of that exact barcode; manual batches are independent. An alert is queued on entering or being configured at/below the threshold, and re-arms when the quantity rises above it. Pending emails use the current recipients; disabling an alert removes its queued messages, although a message already being sent cannot be recalled. Alerts are not generated by browser refreshes. The app expects one server process per inventory database.

## Run locally with Docker

Install Docker Engine/Desktop with Linux containers and the Compose plugin. From this checkout:

```sh
docker compose up -d --build
docker compose logs -f foodstash
```

Open **http://localhost:8080**. The first run has an empty inventory (no demo stock). To stop:

```sh
docker compose down
```

The local build is allowed at any time; only **GitHub automated builds/publication** are release-only. Compose uses a named `inventory` volume mounted at `/data`; container recreation and `docker compose down` retain it. **Do not use `docker compose down -v` unless you intend to delete your inventory.** Keep using the same Compose project name/directory, or explicitly set `COMPOSE_PROJECT_NAME=foodstash` from the start, so subsequent launches reuse the same volume.

### Use a published release

After a new release workflow succeeds, the moving `latest` image and the exact versioned image are available:

```text
ghcr.io/lela810/foodstash:latest
ghcr.io/lela810/foodstash:0.4.0
```

No image is published merely by committing this source. From this checkout, use the registry image instead of building:

```sh
docker compose pull
docker compose up -d --no-build
```

Compose defaults to `latest`, which moves when a new release is published, not on branch pushes. To pin an exact release, set `FOODSTASH_VERSION` to the desired version (for example, in a `.env` file), then pull and recreate the container. To upgrade `latest`, run the pull and up commands above again. Back up before upgrading. GHCR packages may initially be private: the owner can make the package public in GitHub package settings, or users can `docker login ghcr.io` with a token permitted to read the package.

### Cellar touchscreen / LAN access

The default published port binds to **127.0.0.1 only**. For a separate cellar tablet on a trusted network, set `FOODSTASH_BIND` to the Docker host's LAN IP (or `0.0.0.0` to bind every interface), then run `docker compose up -d`. Open `http://HOST-LAN-IP:8080` on the tablet and allow that port only from your trusted LAN in the host firewall. Example `.env` beside `docker-compose.yml`:

```dotenv
FOODSTASH_BIND=192.168.1.50
```

**There is no login, user separation or TLS. Everyone who can reach the app can view and change inventory. Do not expose port 8080 to the public internet or an untrusted Wi-Fi network.** Use a separately configured authenticated HTTPS reverse proxy or VPN if you need remote access; neither is bundled. One app instance owns one inventory database. Multiple browser clients are supported. Inventory refreshes automatically every five seconds while visible, immediately after changes, and when returning to the tab/window. Hidden tabs pause polling. Connection failures show a stale-stock warning and retry automatically; no Refresh button is needed.

## Scanner and lookup

### Touch-only tablet mode

Tap **Tablet mode** at the top of the page, or open/bookmark **http://localhost:8080/?tablet=1** (use the host's LAN IP instead of localhost on a separate tablet). **Exit tablet mode** restores the regular layout and removes the parameter. Reloading/bookmarking the tablet URL keeps it enabled; it is not silently enabled for other devices.

For a Raspberry Pi with a 7-inch **800 x 480 landscape** screen, use tablet mode and a browser at 100% zoom. Scroll the inventory and, when needed, the add/edit or scan dialog; their actions remain available at the bottom of the dialog.

Tablet mode requires **no physical or on-screen keyboard**. While the browser page is active, scan anywhere using a keyboard-wedge scanner configured with an **Enter/CR suffix** and less than 250 ms between characters. There is no barcode field to focus. The app checks current stock: if the barcode is in storage, a popup shows its product/photo, total quantity and earliest-expiring batch, with **Add stock** or **Remove 1**. Add prefills a new batch; Remove consumes exactly one unit from the displayed earliest-expiring batch (oldest batch ID breaks expiry ties), deleting that batch only when its last unit is used. It never removes an arbitrary batch or the whole product. If another client already removed that batch, cancel and rescan to see current stock.

An out-of-stock barcode opens Add immediately and looks up its details. A new scan never overwrites an existing batch being edited, and scanning alone never changes inventory. After **Add stock**, tap one of the distinct existing batch dates to reuse it, or choose a new date with the native touch date picker. The configured default is preselected for a new batch. The **+1 day**, **+1 week**, **+1 month**, and **+1 year** buttons add to the selected date, or to today if no date is selected; repeated taps keep advancing it. Month and year increments clamp to the last day of the target month when necessary. Adjust quantity with the large -/+ buttons, then tap Save. Edit, Use 1 and confirmed whole-batch removal also work by touch. Scanner digits and repeated Enter suffixes are intercepted so they cannot trigger a focused button. Touching a control or navigating with the keyboard restores normal Enter behavior.

Free-text search, notes and shelf-entry fields are hidden in tablet mode; product name, package size and quantity are read-only (quantity changes through buttons). Package size is optional: if lookup does not provide it, leave it blank or exit tablet mode to enter it. Existing notes/shelf values are preserved on edits, and a known barcode can reuse saved name/photo/shelf/size details if lookup fails or has no result. Unknown products cannot be saved with invented details: tap Retry lookup, scan another product, or tap **Set up product in desktop mode** for manual setup. All free-text/manual fields remain available in desktop mode. No camera or custom keyboard is included.

1. Pair the scanner with the touchscreen computer/tablet in HID/keyboard mode. No scanner needs attaching to the Docker host.
2. Configure an **Enter/CR suffix**, tap **Add to reserves**, and scan with the barcode field focused. Enter starts the lookup automatically. Without a suffix, tap **Look up**.
3. Check the returned product name and package size, select the printed date with the touch date picker, adjust quantity and save. Matching barcode, date and package size adds to the existing batch; a different date or size creates a separate batch. Empty sizes match only other empty sizes. Batches without a barcode remain separate because their identity cannot be verified.

Existing batch name, shelf, notes and photo are retained when adding to it. Each batch is limited to 9,999 items; additions that exceed the limit are rejected. Existing duplicate batches are retained without changing their metadata, and new additions go to the oldest matching batch.

EAN-8, UPC-A, EAN-13 and GTIN-14 lengths are accepted for lookup. Leading zeroes are preserved. Other numeric barcodes (4-32 digits) can be saved manually. No camera scanning or proprietary scanner integration is included.

Lookup sends the scanned barcode from the server to Open Food Facts Switzerland, requires outbound HTTPS/DNS, and times out after eight seconds. Desktop name entry also sends the typed search text after a short pause (at least two characters), alongside local inventory recommendations. Select a recommendation to fill its available name, brand, barcode, photo and package size; nothing is saved until you confirm the form. Search failures or missing details do not prevent manual entry. Tablet mode remains keyboard-free. Barcode lookup requests the exact barcode with Swiss country context, prefers German, French, then Italian names/front photos, and falls back to the same product's default name/photo. Switzerland context is not a guarantee of Swiss availability or Swiss packaging; an unrelated product is never substituted. Lookup-generated titles include missing brands, for example `Tomatoes - Brand`; brands already present in the name are not repeated. Open Food Facts provides brand labels, not necessarily the legal producer/manufacturer. Missing brand metadata keeps the original title, and existing saved/manual titles are not automatically rewritten. Newly saved lookup titles appear consistently in inventory and tablet scan dialogs. Photos appear during lookup and on saved batches. Existing batches can get a photo and refreshed title by opening Edit and looking up the barcode again.

Products/photos may be missing or incorrect: not-found and service/network errors are shown distinctly, missing/broken images fall back to a product initial, and **manual product entry remains available**. Changing the barcode clears the previous photo. Photo URLs are stored with each batch (existing inventories are migrated automatically without losing stock); images are loaded directly by your browser from `images.openfoodfacts.org`, so images require internet and that service receives the browser's image request/IP. Images are not downloaded into the inventory volume. Photo credits identify Open Food Facts contributors under CC BY-SA; database data is community-maintained under the Open Database License.

When available, Open Food Facts package quantity is prefilled and shown in inventory (for example `500 g` or `1 L`). Verify it against the package; it may describe weight, volume or a count. It can be entered or corrected manually in desktop mode and is stored with each batch. Older batches retain an empty size until edited.

Expiry dates are not encoded in ordinary retail barcodes; enter the date from the package. Inventory, locations and notes are never sent to the product service. Verify product names and photos against labels.

## Persistence, backup and restore

The database is `/data/foodstash.db`, including SQLite WAL files while running. Do not copy just the main file from a running container. The following commands use SQLite's online backup API to create a consistent snapshot and then copy it to the current directory:

```sh
docker compose exec foodstash python -c "import sqlite3; source=sqlite3.connect('/data/foodstash.db'); target=sqlite3.connect('/data/foodstash-backup.db'); source.backup(target); target.execute('PRAGMA journal_mode=DELETE'); target.close(); source.close()"
docker compose cp foodstash:/data/foodstash-backup.db ./foodstash-backup.db
docker compose exec foodstash python -c "from pathlib import Path; Path('/data/foodstash-backup.db').unlink()"
```

Store backups somewhere separate from the Docker host. To restore, stop the app, remove the old database and its sidecars from the volume using a one-off service container, and copy the verified backup in:

```sh
docker compose stop foodstash
docker compose run --rm --no-deps --entrypoint python foodstash -c "from pathlib import Path; [p.unlink(missing_ok=True) for p in (Path('/data/foodstash.db'), Path('/data/foodstash.db-wal'), Path('/data/foodstash.db-shm'))]"
docker compose run --rm --no-deps --entrypoint python -v ./foodstash-backup.db:/backup.db:ro foodstash -c "import sqlite3; source=sqlite3.connect('file:/backup.db?mode=ro', uri=True); target=sqlite3.connect('/data/foodstash.db'); source.backup(target); target.close(); source.close()"
docker compose up -d --no-build
```

Verify the backup opens successfully **before removing the existing database** (for example `python -c "import sqlite3; print(sqlite3.connect('file:foodstash-backup.db?mode=ro',uri=True).execute('PRAGMA integrity_check').fetchone())"` should print `('ok',)`). Restore overwrites inventory; keep an additional backup of the current data first. On Windows PowerShell, use the same commands with Docker Desktop; use an absolute Windows path for the backup bind mount if a relative path is not accepted.

## Development and checks

Python 3.13+ and a modern browser are sufficient; Node.js is needed only for JS syntax checking. No `pip install` or `npm install` is required.

```sh
python foodstash.py
python -m unittest discover -s tests -v
python scripts/check_release.py
node --check static/app.js
node tests/test_tablet.cjs
node tests/test_theme.cjs
docker compose config --quiet
```

Direct Python startup listens on all interfaces at port 8080 by default; set `FOODSTASH_HOST=127.0.0.1` for local-only development. `FOODSTASH_DB` changes the database path (default `data/foodstash.db` locally); `PORT` changes the server port. The Docker configuration uses `/data/foodstash.db` and 8080. For Docker integration validation: `python scripts/test_docker.py` builds a uniquely named local test image, checks real container startup, CRUD/manual entry, persistence after recreation and backup/restore, and cleans up its own containers/volume/image. It does not publish images or affect your Compose inventory.

## Making a release

Ordinary branch pushes and pull requests run checks only: **they do not build or publish a container**. The release workflow is triggered only by a pushed `vX.Y.Z` tag, and rejects prerelease tags, leading zeroes, malformed tags and version/documentation mismatches before reaching the build job.

1. Choose a new stable semantic version. Update `VERSION`, **this README's current release and versioned image example**, and the first release heading/notes in `CHANGELOG.md` in one commit. The app reads `VERSION` directly.
2. Run the checks above, including local Docker validation, and test the app locally. Commit the changes.
3. Obtain approval before pushing. Push the branch, then create and push the matching tag, for example `git tag v0.3.0` and `git push origin v0.3.0`.
4. GitHub Actions validates the tag against release metadata, tests, and refuses an already-published version; then builds `linux/amd64` and `linux/arm64` images and publishes `ghcr.io/lela810/foodstash:X.Y.Z` and `ghcr.io/lela810/foodstash:latest` using `GITHUB_TOKEN` (`packages: write`). Enable Actions for the repository and permit package publishing. No registry password secret is needed.

Release tags and versioned image tags are immutable: never move/reuse them. The `latest` image tag moves with each new release. A workflow rerun after a versioned image exists deliberately fails rather than overwriting it; fix code with a new version/tag. README/changelog updates are intentionally reviewed source changes, not bot commits after publication, so the tagged source, running app and docs agree. No deployment happens automatically.

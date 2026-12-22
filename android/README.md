# FoodStash for Android

The native client connects directly to an existing FoodStash server. It can scan
EAN/UPC food barcodes, look up products through that server, and add, edit,
consume, or delete inventory batches with quantities and expiry dates. Camera
access is requested only when scanning; manual barcode entry also works.

## Build and install

Open the `android` directory as an Android Studio project. Install JDK 17,
Android SDK Platform 35, and Gradle 8.9. Configure Android Studio to use that
Gradle installation and sync the project, then run the `app` configuration
on an Android 7.0 (API 24) or later device. From a shell with Gradle installed,
run `gradle -p android :app:testDebugUnitTest :app:lintDebug :app:assembleDebug` from the
repository root. Dependencies require network access on the first build.
Robolectric launch tests cover first-run setup, a saved server with dark appearance,
and loading a saved pantry with a product image on API 24, 28, and 35.

## Download a test APK from GitHub

The **Android debug APK** workflow runs on pushes to
`lela810-foodstash-android-app` and pull requests targeting that branch. It uses
JDK 17 and Gradle 8.9 (this project does not include a Gradle wrapper), runs the
debug unit tests and lint checks, and builds the debug APK.

1. Open the repository's **Actions** tab and select **Android debug APK**.
2. Open a successful run for the desired branch and commit.
3. Under **Artifacts**, download **FoodStash-debug-apk** while signed in to
   GitHub. Artifacts expire after **14 days**; use a newer successful run after
   expiration.
4. Extract the downloaded ZIP and transfer `app-debug.apk` to an Android 7.0
   (API 24) or later device. Allow installs from that source when Android
   prompts, or install with `adb install -r app-debug.apk`.

This is a **debug-signed APK for test installs**, not a Play Store release.
No release signing secrets are used, and this workflow does not create GitHub
Releases, tags, or container images. Debug signing keys can differ between CI
runs; if Android rejects an update due to a signature mismatch, uninstall the
previous test app first (this removes its saved settings).

## Connect and use

1. Start FoodStash and ensure the phone can reach its port. On the same Wi-Fi,
   enter an origin such as `http://192.168.1.10:8080` using the server's actual
   LAN address. The Android emulator can reach its host at `http://10.0.2.2:8080`.
   Do not use `localhost` for a server running on another device.
2. Connect, grant camera access when prompted, then scan or enter a barcode.
   Scanning checks current inventory by exact barcode, regardless of product
   title. For existing stock, add a new batch or select a batch to remove one.
   Otherwise the lookup fills the batch form; enter expiry and quantity before saving.
   Typing a name suggests products already in the pantry; selecting one fills
   its barcode and image without linking to a product page.
   Products not found can be entered manually. Inventory is grouped into
   separate batches; **Remove 1** consumes one unit from the selected batch
   and removes the batch when its quantity reaches zero.
3. Use **Settings** to change the server or choose system, light, or dark
   appearance. The choice and server address are stored on the device.
   HTTPS always uses platform certificate and hostname verification; there is
   no self-signed-certificate bypass. Configure a trusted certificate or VPN.
   Use **Refresh** after changes made elsewhere. If a mutation reports a
   connection error, refresh before retrying: the server may have applied it.

The server has no built-in authentication or TLS. Plain HTTP is unencrypted and
should only be used on a trusted network; the app asks for confirmation before
connecting. Do not expose the server directly to the Internet. For remote use,
provide a trusted VPN or HTTPS reverse proxy with access controls; the client
does not support interactive proxy login or custom authentication headers.
The bundled scanner processes camera frames on the device. Lookups made by the
server contact Open Food Facts. When a product has an image URL, the app requests
that URL directly to display its image; the image host receives the request.
Image URLs are not followed through redirects. Product images from Open Food
Facts contributors are available under CC BY-SA. App backup is disabled.

Camera hardware and autofocus quality vary. Lookup supports the server's 8, 12,
13 and 14 digit formats; other inventory barcodes can be entered manually.
Physical-device camera, insets, and appearance checks are still required.

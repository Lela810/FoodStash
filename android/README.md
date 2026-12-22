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
run `gradle -p android :app:testDebugUnitTest :app:assembleDebug` from the
repository root. Dependencies require network access on the first build.

## Connect and use

1. Start FoodStash and ensure the phone can reach its port. On the same Wi-Fi,
   enter an origin such as `http://192.168.1.10:8080` using the server's actual
   LAN address. The Android emulator can reach its host at `http://10.0.2.2:8080`.
   Do not use `localhost` for a server running on another device.
2. Connect, grant camera access when prompted, then scan or enter a barcode.
   The lookup fills the batch form; enter expiry and quantity before saving.
   Products not found can be entered manually. Inventory is grouped into
   separate batches; **Remove 1** consumes one unit from the selected batch
   and removes the batch when its quantity reaches zero.
3. Use **Refresh** after changes made elsewhere. If a mutation reports a
   connection error, refresh before retrying: the server may have applied it.

The server has no built-in authentication or TLS. Plain HTTP is unencrypted and
should only be used on a trusted network; the app asks for confirmation before
connecting. Do not expose the server directly to the Internet. For remote use,
provide a trusted VPN or HTTPS reverse proxy with access controls; the client
does not support interactive proxy login or custom authentication headers.
Only scan lookup requests and explicitly requested inventory actions are sent;
the bundled scanner processes camera frames on the device. Lookups made by the
server contact Open Food Facts. The server address is stored on the device; app
backup is disabled.

Camera hardware and autofocus quality vary. Lookup supports the server's 8, 12,
13 and 14 digit formats; other inventory barcodes can be entered manually.

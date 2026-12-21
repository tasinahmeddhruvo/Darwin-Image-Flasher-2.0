# Real-Device Testing Instructions

No physical two-phone USB-C OTG flashing session was executed when generating this repository. Follow this checklist on real hardware before relying on Darwin Image Flasher for daily flashing.

## 1. Build & Install the Debug APK
1. Push this repository to GitHub and run the **Build Darwin Debug APK** workflow (`.github/workflows/build-apk.yml`).
2. Download the `darwin-image-flasher-debug-apk` artifact and install it on your **controller** Android phone (enable "Install unknown apps" for your browser/file manager).
3. Verify the controller supports USB Host mode (no root needed).

## 2. Prepare the Target Phone
1. Unlock the target phone's bootloader following the OEM's official instructions.
2. Confirm the target phone supports Project Treble and note its CPU architecture (`arm64-v8a`).
3. Back up all personal data on the target phone. Darwin never erases `userdata` automatically, but switching OS/GSI builds typically requires a manual factory reset from recovery.
4. Boot the target phone into **Fastboot** mode (usually `Power + Volume Down`).

## 3. Non-Destructive Read Tests (Safe First Run)
1. Connect the **controller phone** to the **target phone** using a data-capable USB-C OTG cable.
2. Open Darwin Image Flasher on the controller phone.
3. Tap **01. Connect Target Device** and approve the Android USB Host permission dialog.
4. Tap **02. Detect Fastboot Mode** — confirm log prints real `TX > getvar:is-userspace` and `RX OKAY`.
5. Tap **03. Detect Fastbootd** — confirm `current-slot`, `partition-size:system`, and `super-partition-name` match known hardware specs.
6. Tap **04. Read Device Information** and check the **Device** tab.
7. Tap **05. Scan Partitions** and check the **Partitions** tab.
8. If the target uses dynamic partitions and is in Bootloader mode, tap **Reboot to Fastbootd** and verify USB re-enumeration and `is-userspace=yes`.
9. Tap **12. Export Logs** and inspect the `.txt` file to confirm real wire responses and zero fabricated fields.

## 4. Image Verification Tests
1. Copy a known-good ARM64 GSI (`.img`, `.img.gz`, or `.img.xz`) to the controller phone.
2. Tap **06. Verify GSI Image**, select it via Android's Storage Access Framework picker.
3. Compare the computed **SHA-256** digest against the upstream release checksum.
4. Confirm container decompression, format detection (`android_sparse` / `ext4` / `erofs`), and `availableStorageBytes`.

## 5. Destructive Flash Test (Only on a Disposable Test Device)
1. Run **07. Check Partition Capacity** and confirm no blockers are reported.
2. Run **08. Prepare Flash** to lock the single-use confirmation plan.
3. Tap **09. Flash GSI**, review target partition, slot, image size vs capacity, and SHA-256, check the confirmation box, and execute.
4. Watch real USB bulk transfer progress (`bytesSent / totalBytes`, `MiB/s`). Do NOT disconnect the cable.
5. Run **10. Verify Flash** to confirm device responsiveness and partition metadata after `OKAY`.
6. Run **11. Reboot Target** -> select **Reboot System** (or **Recovery** if a manual data wipe is needed for first boot).
7. Record any OEM-specific `getvar` quirks, USB PIDs, or bulk transfer speed observations in your issue tracker.

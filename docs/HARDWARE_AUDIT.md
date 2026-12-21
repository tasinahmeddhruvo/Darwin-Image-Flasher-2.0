# Feature & Hardware Verification Audit

This document tracks every requirement honestly and explicitly identifies what has **not** been tested on physical hardware.

| Subsystem | Implementation | Physical Hardware Status | Notes |
| --- | --- | --- | --- |
| USB OTG Host Engine (`UsbHostManager.kt`) | Complete | **Not tested on physical hardware** | Uses `UsbManager`, `PendingIntent` API 31–35 flags, `0xFF/0x42/0x03` interface discovery, 16 KiB safe bulk IN/OUT chunking, timeouts, and detach receiver. |
| Native Fastboot Protocol (`FastbootEngine.kt`) | Complete | **Not tested on physical hardware** | Implements 64-byte ASCII commands, `INFO`/`TEXT`/`OKAY`/`FAIL`/`DATA` framing, streaming `download:<hex>`, `flash:<partition>`, `reboot-*`, and destructive command guard. |
| Target Device Inspector (`TargetDeviceInspector.kt`) | Complete | **Not tested on physical hardware** | Queries variables individually and merges `getvar:all` without assuming uniform bootloader support. |
| Fastbootd Switching & Detection | Complete | **Not tested on physical hardware** | Implements `reboot-fastboot` + USB re-enumeration wait loop on Android; WebUSB requires manual reconnect after re-enumeration. |
| SAF GSI Image Manager (`GsiImageManager.kt`) | Complete | **Not tested on physical hardware** | Supports `.img`, `.img.gz` (`GZIPInputStream`), `.img.xz` (`org.tukaani:xz`), `StatFs` storage check, streaming SHA-256, sparse/ext4/erofs/squashfs header parsing, and honest ARM64 ELF64/build-prop inspection. |
| Browser GSI Verifier (`imageInspector.ts`) | Complete | Verified via build/types only | Uses real WebCrypto / streaming FIPS 180-4 SHA-256 and `DecompressionStream('gzip')`; `.img.xz` decompression requires the native Android APK. |
| GSI Flash Engine (`GsiFlashEngine.kt`) | Complete with noted limitation | **Not tested on physical hardware** | Enforces planId + explicit checkbox confirmation, blocks locked bootloaders and logical-in-bootloader flashes. Automatic sparse resparse splitting for images larger than `max-download-size` is **not implemented**; such images are safely blocked instead of truncated. |
| Post-Flash Verification | Partial (protocol limit) | **Not tested on physical hardware** | Standard Fastboot does not expose raw block readback SHA-256 checksums. Verification checks real `OKAY` response + post-flash `getvar` responsiveness. |
| Rootless Constraint | Enforced | Audited | Zero references to `su`, Magisk, APatch, KernelSU, Termux, or ADB exist anywhere in controller code. |
| GitHub Actions APK Workflow | Complete | **Not yet run on GitHub CI** | Push to GitHub to run Gradle `assembleDebug` and download the APK artifact. |

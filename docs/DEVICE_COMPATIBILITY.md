# Device Compatibility Guide

Darwin Image Flasher operates as a **rootless Android USB Host controller** communicating over USB-C OTG with a second target Android phone in **Fastboot** or **Fastbootd** mode.

## Controller Phone Requirements
- Android 8.0 (API 26) or newer (tested target config: API 35).
- Hardware **USB Host / OTG** support (`android.hardware.usb.host`).
- ARM64 (`arm64-v8a`) recommended for multi-gigabyte image decompression and SHA-256 verification.
- At least **2× the compressed image size + 512 MiB** free internal storage when staging `.img.xz` or `.img.gz` images.
- **No root, Magisk, APatch, KernelSU, Termux, or PC required.**

## Cable & Power Requirements
- Use a **data-capable USB-C to USB-C OTG cable** (or USB-A OTG adapter + certified data cable).
- Charge-only cables do not expose bulk IN/OUT endpoints and will never enumerate.
- Ensure both phones have **>= 60% battery** before flashing; the controller supplies 5V VBUS power to the target during USB Host negotiation.

## Target Phone Compatibility

| OEM / Platform | Bootloader Fastboot | Userspace Fastbootd | Notes |
| --- | --- | --- | --- |
| Google Pixel (Tensor & Snapdragon) | Supported (VID `0x18D1`) | Supported (`is-userspace=yes`) | Standard A/B dynamic partitions on Pixel 4+. |
| OnePlus / Nothing / Fairphone / Motorola | Supported | Supported on Android 10+ dynamic devices | Bootloader must be unlocked before flashing GSI. |
| Xiaomi / Redmi / POCO | Supported (VID `0x2717`) | Supported on Android 10+ dynamic devices | Some older MIUI bootloaders omit keys in `getvar:all`. |
| Qualcomm / MediaTek / Unisoc Treble | Varies by vendor | Varies by vendor | Check `super-partition-name` and `is-logical:*` via **Scan Partitions**. |
| Samsung Galaxy (Odin / Download mode) | **Not supported** | **Not supported** | Samsung uses proprietary Odin protocol, not AOSP Fastboot. |

## Partition Layout Notes
- **A-only legacy**: Single `system` partition flashed from bootloader Fastboot.
- **A/B legacy**: Slotted `system_a` / `system_b` partitions; Darwin queries `current-slot` rather than guessing.
- **Dynamic (`super`) partitions**: Android 10+ devices store `system` / `system_a` / `system_b` as logical partitions inside `super`. They **must** be flashed from userspace **Fastbootd** (`is-userspace=yes`). Darwin blocks flashing logical partitions while in hardware bootloader mode.

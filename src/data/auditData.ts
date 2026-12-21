import type { AuditItem } from '../types/darwin';

export const HARDWARE_AUDIT_ITEMS: AuditItem[] = [
  {
    area: 'Android USB Host Transport (UsbHostManager.kt)',
    status: 'untested_hardware',
    notes:
      'Implemented with UsbManager, Fastboot interface 0xFF/0x42/0x03 detection, bulk IN/OUT endpoints, API 31–35 PendingIntent permission flags, 16 KiB safe bulk chunking, timeouts, and detach BroadcastReceiver. Not yet validated on physical two-phone USB-C OTG hardware.',
  },
  {
    area: 'Native Fastboot Wire Protocol (FastbootEngine.kt)',
    status: 'untested_hardware',
    notes:
      'Implements 64-byte ASCII commands, INFO/TEXT/OKAY/FAIL/DATA framing, streaming download:<hex>, flash:<partition>, reboot variants, destructive command blocklist, and fatal-error halt. Not yet tested against physical OEM bootloaders.',
  },
  {
    area: 'Target Device & Fastbootd Inspector (TargetDeviceInspector.kt)',
    status: 'untested_hardware',
    notes:
      'Queries product, model, version-bootloader, unlocked, is-userspace, current-slot, slot-count, has-slot:system, super-partition-name, partition-size:*, is-logical:*, max-download-size, and getvar:all without assuming every device supports every variable.',
  },
  {
    area: 'SAF GSI Manager (.img / .img.gz / .img.xz)',
    status: 'implemented',
    notes:
      'Native Android uses ACTION_OPEN_DOCUMENT + StatFs free space check + GZIPInputStream + org.tukaani.xz.XZInputStream + SHA-256 DigestInputStream + sparse/ext4/erofs/squashfs header parsing + ELF64/build-prop ARM64 checks. Browser preview supports .img and .img.gz natively; .img.xz decompression requires the Android APK.',
  },
  {
    area: 'GSI Flash Safety Engine (GsiFlashEngine.kt)',
    status: 'untested_hardware',
    notes:
      'Requires explicit planId + user confirmation checkbox, blocks locked bootloaders and oversized images, enforces Fastbootd for logical partitions, never erases userdata, and aborts immediately on USB error. Oversized single-chunk images exceeding max-download-size are safely blocked (automatic sparse resparse splitting is not yet implemented).',
  },
  {
    area: 'Post-Flash Verification',
    status: 'partial',
    notes:
      'Verifies actual Fastboot OKAY acknowledgment and re-queries partition-size and current-slot responsiveness. Standard Fastboot protocol does not expose raw block readback SHA-256 checksums, so full cryptographic readback verification is not possible over Fastboot alone.',
  },
  {
    area: 'WebUSB Browser Transport (webusbFastboot.ts)',
    status: 'untested_hardware',
    notes:
      'Real navigator.usb bulk protocol engine usable in Chrome/Edge over HTTPS. Note: WebUSB requires re-granting device permission after reboot-fastboot re-enumeration.',
  },
  {
    area: 'GitHub Actions APK Build Workflow',
    status: 'implemented',
    notes:
      'Configured in .github/workflows/build-apk.yml using Node 22, JDK 17, Android SDK 35, Capacitor sync, and Gradle assembleDebug. Requires pushing to GitHub to run Gradle compilation and sign/install the debug APK on an ARM64 controller phone.',
  },
  {
    area: 'OEM-Specific Bootloader Quirks',
    status: 'untested_hardware',
    notes:
      'Samsung (Odin/Download mode) is NOT Fastboot compatible. Qualcomm/MediaTek/Pixel/OnePlus/Xiaomi/Motorola fastboot implementations vary in getvar:all truncation, USB-C OTG power delivery role negotiation, and Fastbootd USB PIDs.',
  },
];

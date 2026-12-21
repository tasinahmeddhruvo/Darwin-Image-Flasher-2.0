import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import type {
  FastbootdCheckResult,
  FlashOutcome,
  LogLevel,
  PartitionEntry,
  PreparedFlashPlan,
  RuntimeEnvironment,
  TargetDeviceInfo,
  TransferProgress,
  UsbDeviceSummary,
  VerifiedGsiImage,
  VerifyFlashResult,
} from '../types/darwin';
import { inspectLocalGsiFile } from './imageInspector';
import { isWebUsbSupported, WebUsbFastbootClient } from './webusbFastboot';

interface NativeDarwinFastbootPlugin {
  getEnvironment(): Promise<{
    runtime: 'capacitor-android';
    sdkInt: number;
    abis: string[];
    manufacturer: string;
    model: string;
    rootRequired: false;
    connected: boolean;
    availableStorageBytes: number;
    usbDeviceCount: number;
  }>;
  connectTargetDevice(): Promise<UsbDeviceSummary>;
  disconnectTargetDevice(): Promise<{ connected: boolean }>;
  detectFastbootMode(): Promise<{ mode: 'BOOTLOADER' | 'FASTBOOTD' | 'UNKNOWN'; isUserspace: boolean | null; product: string | null }>;
  detectFastbootd(): Promise<FastbootdCheckResult>;
  rebootToFastbootd(): Promise<{ mode: 'BOOTLOADER' | 'FASTBOOTD' | 'UNKNOWN'; isUserspace: boolean | null; device: UsbDeviceSummary }>;
  readDeviceInfo(): Promise<TargetDeviceInfo>;
  scanPartitions(): Promise<{ partitions: PartitionEntry[] }>;
  pickAndVerifyGsi(): Promise<VerifiedGsiImage>;
  checkPartitionCapacity(options?: { targetPartition?: string }): Promise<PreparedFlashPlan>;
  prepareFlash(options?: { targetPartition?: string }): Promise<PreparedFlashPlan>;
  flashGsi(options: { planId: string; userConfirmed: boolean }): Promise<FlashOutcome>;
  verifyFlash(options?: { targetPartition?: string }): Promise<VerifyFlashResult>;
  rebootTarget(options: { target: '' | 'fastboot' | 'bootloader' | 'recovery' }): Promise<{ status: string; message: string }>;
  cancelOperation(): Promise<{ cancelled: boolean }>;
  exportLogs(): Promise<{ filePath: string; lineCount: number; content: string }>;
  addListener(eventName: 'log', listenerFunc: (data: { timestamp: string; level: LogLevel; source: string; message: string }) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'transferProgress', listenerFunc: (data: TransferProgress) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'usbDetached', listenerFunc: (data: { deviceName: string; connected: boolean }) => void): Promise<PluginListenerHandle>;
}

const NativePlugin = registerPlugin<NativeDarwinFastbootPlugin>('DarwinFastboot');

export interface BridgeCallbacks {
  onLog: (level: LogLevel, source: string, message: string, timestamp?: string) => void;
  onProgress: (progress: TransferProgress) => void;
  onDetached: (deviceName: string) => void;
}

/**
 * Unified zero-mock hardware bridge.
 * - On Android Capacitor builds: routes to native Kotlin UsbHostManager + FastbootEngine + GsiImageManager.
 * - In Chromium/Android Chrome browsers: routes to real WebUSB Fastboot bulk transfers + browser image verifier.
 * - Never fabricates devices, partitions, variables, or flash progress.
 */
export class DarwinBridge {
  public readonly isNative: boolean;
  private readonly webUsb: WebUsbFastbootClient;
  private readonly callbacks: BridgeCallbacks;
  private webFlashableBlob: Blob | null = null;
  private webLastImage: VerifiedGsiImage | null = null;
  private webLastDevice: TargetDeviceInfo | null = null;
  private webActivePlan: PreparedFlashPlan | null = null;
  private webLastFlashedPartition: string | null = null;
  private listeners: PluginListenerHandle[] = [];

  constructor(callbacks: BridgeCallbacks) {
    this.callbacks = callbacks;
    this.isNative = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
    this.webUsb = new WebUsbFastbootClient(
      (level, source, msg) => callbacks.onLog(level, source, msg),
      (name) => callbacks.onDetached(name),
    );
  }

  public async init(): Promise<RuntimeEnvironment> {
    if (this.isNative) {
      const h1 = await NativePlugin.addListener('log', (d) =>
        this.callbacks.onLog(d.level, d.source, d.message, d.timestamp),
      );
      const h2 = await NativePlugin.addListener('transferProgress', (p) => this.callbacks.onProgress(p));
      const h3 = await NativePlugin.addListener('usbDetached', (d) => this.callbacks.onDetached(d.deviceName));
      this.listeners = [h1, h2, h3];

      const env = await NativePlugin.getEnvironment();
      return {
        runtime: 'capacitor-android',
        label: `Android USB Host (${env.manufacturer} ${env.model}, API ${env.sdkInt})`,
        rootRequired: false,
        webUsbAvailable: false,
        availableStorageBytes: env.availableStorageBytes,
        detail: `Native Kotlin UsbManager transport · ABIs: ${env.abis.join(', ')} · ${env.usbDeviceCount} USB device(s) visible`,
      };
    }

    let availableStorageBytes: number | null = null;
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        if (typeof est.quota === 'number' && typeof est.usage === 'number') {
          availableStorageBytes = Math.max(est.quota - est.usage, 0);
        }
      } catch {
        availableStorageBytes = null;
      }
    }

    const webUsbAvailable = isWebUsbSupported();
    return {
      runtime: webUsbAvailable ? 'webusb' : 'unsupported',
      label: webUsbAvailable ? 'WebUSB Fastboot Transport' : 'Browser Preview (No USB Transport)',
      rootRequired: false,
      webUsbAvailable,
      availableStorageBytes,
      detail: webUsbAvailable
        ? 'Direct navigator.usb bulk transfers enabled. Native Kotlin APK provides full USB-C OTG & .img.xz decompression.'
        : 'WebUSB is unavailable in this browser/sandbox. Open in Chrome/Edge over HTTPS or install the Android debug APK.',
    };
  }

  public async destroy(): Promise<void> {
    for (const h of this.listeners) {
      try {
        await h.remove();
      } catch {
        // Ignore teardown errors
      }
    }
    this.listeners = [];
    if (!this.isNative) {
      await this.webUsb.disconnect();
    }
  }

  public async connectTargetDevice(): Promise<UsbDeviceSummary> {
    if (this.isNative) return NativePlugin.connectTargetDevice();
    return this.webUsb.connect();
  }

  public async disconnectTargetDevice(): Promise<void> {
    if (this.isNative) {
      await NativePlugin.disconnectTargetDevice();
      return;
    }
    await this.webUsb.disconnect();
    this.webLastDevice = null;
  }

  public async detectFastbootMode(): Promise<{
    mode: 'BOOTLOADER' | 'FASTBOOTD' | 'UNKNOWN';
    isUserspace: boolean | null;
    product: string | null;
  }> {
    if (this.isNative) return NativePlugin.detectFastbootMode();
    return this.webUsb.detectMode();
  }

  public async detectFastbootd(): Promise<FastbootdCheckResult> {
    if (this.isNative) return NativePlugin.detectFastbootd();
    return this.webUsb.detectFastbootd();
  }

  public async rebootToFastbootd(): Promise<{ mode: 'BOOTLOADER' | 'FASTBOOTD' | 'UNKNOWN'; isUserspace: boolean | null }> {
    if (this.isNative) return NativePlugin.rebootToFastbootd();
    const resp = await this.webUsb.reboot('fastboot');
    if (resp.status !== 'OKAY') {
      throw new Error(`Target rejected reboot-fastboot: ${resp.payload}`);
    }
    throw new Error(
      'Sent reboot-fastboot. After the target re-enumerates in Fastbootd, click Connect Target Device again to re-grant WebUSB permission.',
    );
  }

  public async readDeviceInfo(): Promise<TargetDeviceInfo> {
    if (this.isNative) return NativePlugin.readDeviceInfo();
    const info = await this.webUsb.readDeviceInfo();
    this.webLastDevice = info;
    return info;
  }

  public async scanPartitions(): Promise<PartitionEntry[]> {
    if (this.isNative) {
      const r = await NativePlugin.scanPartitions();
      return r.partitions;
    }
    const parts = await this.webUsb.scanPartitions();
    if (this.webLastDevice) {
      this.webLastDevice = { ...this.webLastDevice, partitions: parts };
    }
    return parts;
  }

  public async verifyGsiNative(): Promise<VerifiedGsiImage> {
    if (!this.isNative) {
      throw new Error('Use file picker in browser mode.');
    }
    return NativePlugin.pickAndVerifyGsi();
  }

  public async verifyGsiBrowserFile(file: File): Promise<VerifiedGsiImage> {
    this.callbacks.onLog('info', 'IMAGE', `Inspecting local file '${file.name}' (${(file.size / (1024 * 1024)).toFixed(1)} MiB)`);
    const bundle = await inspectLocalGsiFile(file, this.callbacks.onProgress);
    this.webLastImage = bundle.metadata;
    this.webFlashableBlob = bundle.flashableBlob;
    this.callbacks.onLog(
      'info',
      'IMAGE',
      `Verified ${bundle.metadata.displayName}: format=${bundle.metadata.imageFormat}, compression=${bundle.metadata.compressionFormat}, sha256=${bundle.metadata.sha256Hex.slice(0, 16)}..., arm64=${bundle.metadata.arm64Status}`,
    );
    return bundle.metadata;
  }

  public async checkPartitionCapacity(targetPartition?: string): Promise<PreparedFlashPlan> {
    if (this.isNative) return NativePlugin.checkPartitionCapacity({ targetPartition });
    return this.buildWebPlan(targetPartition);
  }

  public async prepareFlash(targetPartition?: string): Promise<PreparedFlashPlan> {
    if (this.isNative) return NativePlugin.prepareFlash({ targetPartition });
    if (!this.webUsb.isConnected()) {
      throw new Error('No active USB Fastboot connection.');
    }
    this.webLastDevice = await this.webUsb.readDeviceInfo();
    return this.buildWebPlan(targetPartition);
  }

  private buildWebPlan(requestedPartition?: string): PreparedFlashPlan {
    if (!this.webLastDevice) {
      throw new Error('Read Device Information before checking partition capacity.');
    }
    if (!this.webLastImage) {
      throw new Error('Verify a GSI Image before checking partition capacity.');
    }

    const dev = this.webLastDevice;
    const img = this.webLastImage;
    const partMap = new Map(dev.partitions.map((p) => [p.name, p]));
    const slot = dev.currentSlot;

    const resolvedPartition =
      requestedPartition?.trim() ||
      (slot && partMap.has(`system_${slot}`) ? `system_${slot}` : '') ||
      (partMap.has('system') ? 'system' : '') ||
      (partMap.has('system_a') && !partMap.has('system_b') ? 'system_a' : '');

    const blockers: string[] = [];
    const warnings: string[] = [];

    if (!resolvedPartition || !partMap.has(resolvedPartition)) {
      blockers.push(
        resolvedPartition
          ? `Partition '${resolvedPartition}' was not reported by the connected device.`
          : 'Could not resolve a target system partition from device responses. Scan partitions in Fastbootd mode.',
      );
    }

    if (!img.decompressionSupportedInRuntime) {
      blockers.push(
        `Format '${img.compressionFormat}' requires the native Android APK (org.tukaani.xz) to decompress before flashing.`,
      );
    }

    const entry = resolvedPartition ? partMap.get(resolvedPartition) : undefined;
    const isLogical = entry?.isLogical === true || dev.dynamicPartitions === true;
    const inFastbootd = dev.mode === 'FASTBOOTD';

    if (isLogical && !inFastbootd) {
      blockers.push(`Target uses dynamic/logical partitions. Reboot into Fastbootd before flashing '${resolvedPartition}'.`);
    }

    if (dev.unlocked === 'no') {
      blockers.push('Bootloader reports unlocked=no. Refusing to flash.');
    } else if (dev.unlocked === 'unknown') {
      warnings.push('Bootloader unlock status was not reported by getvar:unlocked.');
    }

    const capacity = entry?.sizeBytes ?? null;
    if (capacity === null) {
      warnings.push(`Target did not report partition-size:${resolvedPartition || 'system'}.`);
    } else if (img.flashableLogicalBytes > capacity) {
      blockers.push(
        `Image logical size (${formatMiB(img.flashableLogicalBytes)}) exceeds '${resolvedPartition}' capacity (${formatMiB(capacity)}).`,
      );
    }

    if (img.arm64Status === 'non_arm64') {
      blockers.push(`Non-ARM64 image detected: ${img.arm64Note}`);
    } else if (img.arm64Status === 'unverified') {
      warnings.push('ARM64 architecture could not be conclusively verified from headers.');
    }

    if (dev.maxDownloadSizeBytes !== null && img.stagedFileBytes > dev.maxDownloadSizeBytes) {
      blockers.push(
        `Staged image (${formatMiB(img.stagedFileBytes)}) exceeds device max-download-size (${formatMiB(dev.maxDownloadSizeBytes)}).`,
      );
    }

    if (!this.webUsb.isConnected()) {
      blockers.push('Target USB Fastboot connection is not active.');
    }

    const plan: PreparedFlashPlan = {
      planId: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `plan-${Date.now()}`,
      targetPartition: resolvedPartition || 'unresolved',
      targetSlot: slot,
      requiresFastbootd: isLogical,
      inFastbootd,
      bootloaderUnlocked: dev.unlocked,
      imageName: img.displayName,
      imageFormat: img.imageFormat,
      stagedFileBytes: img.stagedFileBytes,
      flashableLogicalBytes: img.flashableLogicalBytes,
      partitionCapacityBytes: capacity,
      maxDownloadSizeBytes: dev.maxDownloadSizeBytes,
      chunkCount: 1,
      warnings,
      blockers,
      canFlash: blockers.length === 0,
    };
    this.webActivePlan = plan;
    return plan;
  }

  public async flashGsi(planId: string, userConfirmed: boolean): Promise<FlashOutcome> {
    if (this.isNative) {
      return NativePlugin.flashGsi({ planId, userConfirmed });
    }
    const plan = this.webActivePlan;
    if (!plan || plan.planId !== planId) {
      throw new Error('Prepared flash plan missing or expired. Re-run Prepare Flash.');
    }
    if (!userConfirmed) {
      throw new Error('Explicit user confirmation is required before flashing.');
    }
    if (!plan.canFlash) {
      throw new Error(`Flash blocked: ${plan.blockers.join('; ')}`);
    }
    if (!this.webFlashableBlob) {
      throw new Error('No flashable image buffer available in browser runtime.');
    }

    const resp = await this.webUsb.downloadAndFlash(
      this.webFlashableBlob,
      plan.targetPartition,
      this.callbacks.onProgress,
    );
    this.webActivePlan = null;
    this.webLastFlashedPartition = plan.targetPartition;

    return {
      success: true,
      targetPartition: plan.targetPartition,
      bytesTransferred: this.webFlashableBlob.size,
      fastbootResponseStatus: resp.status,
      fastbootResponseMessage: resp.payload || 'OKAY',
      verificationSummary: `Target acknowledged download and flash:${plan.targetPartition} with OKAY. Run Verify Flash to re-query partition metadata.`,
    };
  }

  public async verifyFlash(targetPartition?: string): Promise<VerifyFlashResult> {
    if (this.isNative) return NativePlugin.verifyFlash({ targetPartition });
    const target = targetPartition || this.webLastFlashedPartition;
    if (!target) {
      throw new Error('No target partition specified or flashed in this session.');
    }
    const mode = await this.webUsb.detectMode();
    const sizeResp = await this.webUsb.getVar(`partition-size:${target}`);
    const slotResp = await this.webUsb.getVar('current-slot');
    const verified = sizeResp.status === 'OKAY' || slotResp.status === 'OKAY';
    return {
      verified,
      targetPartition: target,
      summary: `Mode=${mode.mode}. partition-size:${target}=${sizeResp.status === 'OKAY' ? sizeResp.payload : `FAIL(${sizeResp.payload})`}. current-slot=${slotResp.status === 'OKAY' ? slotResp.payload : 'unsupported'}. Note: Standard Fastboot protocol does not provide raw block readback SHA-256 verification.`,
    };
  }

  public async rebootTarget(target: '' | 'fastboot' | 'bootloader' | 'recovery'): Promise<{ status: string; message: string }> {
    if (this.isNative) return NativePlugin.rebootTarget({ target });
    const resp = await this.webUsb.reboot(target);
    if (resp.status !== 'OKAY') {
      throw new Error(`Reboot rejected: ${resp.payload}`);
    }
    return { status: resp.status, message: resp.payload || `Sent reboot${target ? `-${target}` : ''}` };
  }

  public async cancelOperation(): Promise<void> {
    if (this.isNative) {
      await NativePlugin.cancelOperation();
      return;
    }
    this.webUsb.cancel();
  }

  public async exportLogs(fallbackText: string): Promise<{ filePath: string; lineCount: number }> {
    if (this.isNative) {
      const res = await NativePlugin.exportLogs();
      return { filePath: res.filePath, lineCount: res.lineCount };
    }
    const blob = new Blob([fallbackText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const filename = `darwin-fastboot-log-${Date.now()}.txt`;
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return {
      filePath: `Downloads/${filename}`,
      lineCount: fallbackText ? fallbackText.split('\n').length : 0,
    };
  }
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

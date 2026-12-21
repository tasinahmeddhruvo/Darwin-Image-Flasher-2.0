export type TransportRuntime = 'capacitor-android' | 'webusb' | 'unsupported';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  source: string;
  message: string;
}

export interface UsbDeviceSummary {
  deviceName: string;
  vendorId: number;
  productId: number;
  manufacturerName: string | null;
  productName: string | null;
  serialNumber: string | null;
  interfaceClass: number;
  interfaceSubclass: number;
  interfaceProtocol: number;
  hasPermission: boolean;
  maxPacketSizeIn: number;
  maxPacketSizeOut: number;
}

export interface PartitionEntry {
  name: string;
  sizeBytes: number | null;
  type: string | null;
  isLogical: boolean | null;
  hasSlot: boolean | null;
}

export interface TargetDeviceInfo {
  mode: 'BOOTLOADER' | 'FASTBOOTD' | 'UNKNOWN';
  isUserspace: boolean | null;
  product: string | null;
  model: string | null;
  bootloaderVersion: string | null;
  unlocked: 'yes' | 'no' | 'unknown';
  currentSlot: 'a' | 'b' | null;
  slotCount: number | null;
  hasSlots: boolean | null;
  dynamicPartitions: boolean | null;
  superPartitionName: string | null;
  fastbootdAvailable: 'active' | 'likely' | 'unknown';
  maxDownloadSizeBytes: number | null;
  partitions: PartitionEntry[];
  variables: Record<string, string>;
}

export interface FastbootdCheckResult {
  inFastbootd: boolean;
  isUserspaceRaw: string | null;
  currentSlot: string | null;
  systemPartitionSize: string | null;
  superPartitionName: string | null;
  varCount: number;
}

export interface VerifiedGsiImage {
  displayName: string;
  compressionFormat: 'raw' | 'gzip' | 'xz';
  imageFormat: 'android_sparse' | 'ext4' | 'erofs' | 'squashfs' | 'unknown';
  compressedSizeBytes: number;
  stagedFileBytes: number;
  flashableLogicalBytes: number;
  sha256Hex: string;
  arm64Status: 'confirmed' | 'indicated' | 'non_arm64' | 'unverified';
  arm64Note: string;
  availableStorageBytes: number | null;
  decompressionSupportedInRuntime: boolean;
}

export interface PreparedFlashPlan {
  planId: string;
  targetPartition: string;
  targetSlot: string | null;
  requiresFastbootd: boolean;
  inFastbootd: boolean;
  bootloaderUnlocked: string;
  imageName: string;
  imageFormat: string;
  stagedFileBytes: number;
  flashableLogicalBytes: number;
  partitionCapacityBytes: number | null;
  maxDownloadSizeBytes: number | null;
  chunkCount: number;
  warnings: string[];
  blockers: string[];
  canFlash: boolean;
}

export interface TransferProgress {
  phase: 'downloading' | 'flashing' | 'verifying' | 'decompressing';
  bytesSent: number;
  totalBytes: number;
  bytesPerSec: number;
  chunkIndex: number;
  chunkCount: number;
  detail: string;
}

export interface FlashOutcome {
  success: boolean;
  targetPartition: string;
  bytesTransferred: number;
  fastbootResponseStatus: string;
  fastbootResponseMessage: string;
  verificationSummary: string;
}

export interface VerifyFlashResult {
  verified: boolean;
  targetPartition: string;
  summary: string;
}

export interface RuntimeEnvironment {
  runtime: TransportRuntime;
  label: string;
  rootRequired: false;
  webUsbAvailable: boolean;
  availableStorageBytes: number | null;
  detail: string;
}

export interface AuditItem {
  area: string;
  status: 'implemented' | 'partial' | 'untested_hardware';
  notes: string;
}

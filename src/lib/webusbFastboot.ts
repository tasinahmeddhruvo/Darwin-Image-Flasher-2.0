import type {
  FastbootdCheckResult,
  PartitionEntry,
  TargetDeviceInfo,
  TransferProgress,
  UsbDeviceSummary,
} from '../types/darwin';

// Minimal WebUSB type definitions to avoid needing extra @types/w3c-web-usb dependency
interface WebUsbEndpoint {
  endpointNumber: number;
  direction: 'in' | 'out';
  type: 'bulk' | 'interrupt' | 'isochronous';
  packetSize: number;
}

interface WebUsbAlternate {
  interfaceClass: number;
  interfaceSubclass: number;
  interfaceProtocol: number;
  endpoints: WebUsbEndpoint[];
}

interface WebUsbInterface {
  interfaceNumber: number;
  alternate: WebUsbAlternate;
  alternates: WebUsbAlternate[];
}

interface WebUsbConfiguration {
  configurationValue: number;
  interfaces: WebUsbInterface[];
}

interface WebUsbTransferInResult {
  status: 'ok' | 'stall' | 'babble';
  data?: DataView;
}

interface WebUsbTransferOutResult {
  status: 'ok' | 'stall' | 'babble';
  bytesWritten: number;
}

interface WebUsbDevice {
  vendorId: number;
  productId: number;
  manufacturerName?: string;
  productName?: string;
  serialNumber?: string;
  configuration: WebUsbConfiguration | null;
  configurations: WebUsbConfiguration[];
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface(interfaceNumber: number): Promise<void>;
  transferIn(endpointNumber: number, length: number): Promise<WebUsbTransferInResult>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<WebUsbTransferOutResult>;
}

interface NavigatorWithUsb extends Navigator {
  usb?: {
    requestDevice(options: { filters: Array<{ classCode?: number; subclassCode?: number; protocolCode?: number; vendorId?: number }> }): Promise<WebUsbDevice>;
    getDevices(): Promise<WebUsbDevice[]>;
    addEventListener(type: 'disconnect', listener: (ev: Event & { device: WebUsbDevice }) => void): void;
    removeEventListener(type: 'disconnect', listener: (ev: Event & { device: WebUsbDevice }) => void): void;
  };
}

export interface FastbootResponse {
  status: 'OKAY' | 'FAIL' | 'DATA';
  payload: string;
  infoMessages: string[];
  dataLength: number;
}

const FASTBOOT_CLASS = 0xff;
const FASTBOOT_SUBCLASS = 0x42;
const FASTBOOT_PROTOCOL = 0x03;
const SAFE_CHUNK_BYTES = 16 * 1024;

const BLOCKED_PREFIXES = [
  'erase userdata',
  'erase metadata',
  'erase persist',
  'erase efs',
  'erase modem',
  'erase bootloader',
  'format',
];

export function isWebUsbSupported(): boolean {
  return typeof navigator !== 'undefined' && 'usb' in navigator && Boolean((navigator as NavigatorWithUsb).usb);
}

/**
 * Real WebUSB Fastboot bulk transport implementing the exact AOSP Fastboot wire protocol.
 * Performs genuine USB bulk transfers when running in Chromium/Android Chrome with a physical Fastboot device.
 */
export class WebUsbFastbootClient {
  private device: WebUsbDevice | null = null;
  private interfaceNumber: number | null = null;
  private epIn: WebUsbEndpoint | null = null;
  private epOut: WebUsbEndpoint | null = null;
  private faulted = false;
  private cancelled = false;
  private readonly onLog: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
  private readonly onDisconnect: (name: string) => void;
  private disconnectHandler: ((ev: Event & { device: WebUsbDevice }) => void) | null = null;

  constructor(
    onLog: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void,
    onDisconnect: (name: string) => void,
  ) {
    this.onLog = onLog;
    this.onDisconnect = onDisconnect;
  }

  public isConnected(): boolean {
    return this.device !== null && this.epIn !== null && this.epOut !== null && !this.faulted;
  }

  public cancel(): void {
    this.cancelled = true;
    this.onLog('warn', 'FASTBOOT', 'Cancellation requested by user');
  }

  public async connect(): Promise<UsbDeviceSummary> {
    if (!isWebUsbSupported()) {
      throw new Error(
        'WebUSB is not available in this browser or context. Use Chrome/Edge over HTTPS, or build the Capacitor Android APK for native Android USB Host.',
      );
    }

    const usb = (navigator as NavigatorWithUsb).usb!;
    const dev = await usb.requestDevice({
      filters: [
        { classCode: FASTBOOT_CLASS, subclassCode: FASTBOOT_SUBCLASS, protocolCode: FASTBOOT_PROTOCOL },
        { vendorId: 0x18d1 },
        { vendorId: 0x2717 },
        { vendorId: 0x2a70 },
        { vendorId: 0x22b8 },
        { vendorId: 0x0fce },
        { vendorId: 0x04e8 },
        { vendorId: 0x0e8d },
        { vendorId: 0x05c6 },
        { vendorId: 0x2e04 },
      ],
    });

    await this.openDevice(dev);

    if (!this.disconnectHandler) {
      this.disconnectHandler = (ev) => {
        if (this.device && ev.device === this.device) {
          this.faulted = true;
          const label = dev.productName || `0x${dev.vendorId.toString(16)}:0x${dev.productId.toString(16)}`;
          void this.disconnect();
          this.onDisconnect(label);
        }
      };
      usb.addEventListener('disconnect', this.disconnectHandler);
    }

    return this.buildSummary(dev);
  }

  private async openDevice(dev: WebUsbDevice): Promise<void> {
    await dev.open();
    if (!dev.configuration) {
      if (dev.configurations.length === 0) {
        await dev.close();
        throw new Error('Selected USB device exposes no configurations.');
      }
      await dev.selectConfiguration(dev.configurations[0].configurationValue);
    }

    const cfg = dev.configuration!;
    let matchedIntf: number | null = null;
    let matchedAlt: WebUsbAlternate | null = null;
    let epIn: WebUsbEndpoint | null = null;
    let epOut: WebUsbEndpoint | null = null;

    for (const intf of cfg.interfaces) {
      for (const alt of intf.alternates) {
        const bulkIn = alt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'in') ?? null;
        const bulkOut = alt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'out') ?? null;
        if (
          bulkIn &&
          bulkOut &&
          alt.interfaceClass === FASTBOOT_CLASS &&
          alt.interfaceSubclass === FASTBOOT_SUBCLASS &&
          alt.interfaceProtocol === FASTBOOT_PROTOCOL
        ) {
          matchedIntf = intf.interfaceNumber;
          matchedAlt = alt;
          epIn = bulkIn;
          epOut = bulkOut;
          break;
        }
      }
      if (matchedIntf !== null) break;
    }

    if (matchedIntf === null || !epIn || !epOut || !matchedAlt) {
      await dev.close();
      throw new Error('Selected USB device does not expose a Fastboot bulk interface (0xFF/0x42/0x03).');
    }

    await dev.claimInterface(matchedIntf);

    this.device = dev;
    this.interfaceNumber = matchedIntf;
    this.epIn = epIn;
    this.epOut = epOut;
    this.faulted = false;
    this.cancelled = false;

    this.onLog(
      'info',
      'USB',
      `WebUSB claimed Fastboot interface #${matchedIntf} (VID=0x${dev.vendorId.toString(16)}, PID=0x${dev.productId.toString(16)}, IN=${epIn.packetSize}B, OUT=${epOut.packetSize}B)`,
    );
  }

  private buildSummary(dev: WebUsbDevice): UsbDeviceSummary {
    return {
      deviceName: dev.productName || `USB ${dev.vendorId.toString(16)}:${dev.productId.toString(16)}`,
      vendorId: dev.vendorId,
      productId: dev.productId,
      manufacturerName: dev.manufacturerName ?? null,
      productName: dev.productName ?? null,
      serialNumber: dev.serialNumber ?? null,
      interfaceClass: FASTBOOT_CLASS,
      interfaceSubclass: FASTBOOT_SUBCLASS,
      interfaceProtocol: FASTBOOT_PROTOCOL,
      hasPermission: true,
      maxPacketSizeIn: this.epIn?.packetSize ?? 64,
      maxPacketSizeOut: this.epOut?.packetSize ?? 64,
    };
  }

  public async disconnect(): Promise<void> {
    const dev = this.device;
    const intf = this.interfaceNumber;
    this.device = null;
    this.interfaceNumber = null;
    this.epIn = null;
    this.epOut = null;
    if (dev) {
      try {
        if (intf !== null) await dev.releaseInterface(intf);
      } catch {
        // Best-effort release
      }
      try {
        await dev.close();
      } catch {
        // Best-effort close
      }
    }
  }

  public async sendCommand(command: string): Promise<FastbootResponse> {
    if (!this.isConnected() || !this.device || !this.epOut || !this.epIn) {
      throw new Error('No active WebUSB Fastboot connection.');
    }
    const normalized = command.trim();
    const lower = normalized.toLowerCase();
    if (BLOCKED_PREFIXES.some((p) => lower.startsWith(p))) {
      throw new Error(`Safety guard blocked destructive command: ${normalized}`);
    }

    const encoded = new TextEncoder().encode(normalized);
    if (encoded.byteLength === 0 || encoded.byteLength > 64) {
      throw new Error(`Invalid Fastboot command length (${encoded.byteLength} bytes; max 64).`);
    }

    this.onLog('info', 'FASTBOOT', `TX > ${normalized}`);
    const outRes = await this.device.transferOut(this.epOut.endpointNumber, encoded);
    if (outRes.status !== 'ok') {
      this.faulted = true;
      throw new Error(`USB bulk OUT failed with status '${outRes.status}'. Transport halted.`);
    }
    return this.readResponse();
  }

  private async readResponse(): Promise<FastbootResponse> {
    if (!this.device || !this.epIn) {
      throw new Error('USB device disconnected during read.');
    }
    const decoder = new TextDecoder();
    const infoMessages: string[] = [];

    while (true) {
      if (this.cancelled) {
        throw new Error('Operation cancelled by user.');
      }
      const res = await this.device.transferIn(this.epIn.endpointNumber, 256);
      if (res.status !== 'ok' || !res.data || res.data.byteLength < 4) {
        this.faulted = true;
        throw new Error(`USB bulk IN error (status=${res.status}, bytes=${res.data?.byteLength ?? 0}).`);
      }

      const bytes = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
      const prefix = decoder.decode(bytes.subarray(0, 4));
      const body = decoder.decode(bytes.subarray(4)).replace(/\0+$/, '');

      if (prefix === 'INFO' || prefix === 'TEXT') {
        infoMessages.push(body);
        this.onLog('info', 'FASTBOOT', `RX ${prefix}: ${body}`);
        continue;
      }
      if (prefix === 'OKAY') {
        this.onLog('info', 'FASTBOOT', `RX OKAY: ${body}`);
        return { status: 'OKAY', payload: body, infoMessages, dataLength: 0 };
      }
      if (prefix === 'FAIL') {
        this.onLog('error', 'FASTBOOT', `RX FAIL: ${body}`);
        return { status: 'FAIL', payload: body, infoMessages, dataLength: 0 };
      }
      if (prefix === 'DATA') {
        const len = Number.parseInt(body.trim(), 16);
        if (!Number.isFinite(len) || len < 0) {
          this.faulted = true;
          throw new Error(`Malformed DATA length from target: '${body}'`);
        }
        this.onLog('info', 'FASTBOOT', `RX DATA: 0x${body.trim()} (${len} bytes)`);
        return { status: 'DATA', payload: body, infoMessages, dataLength: len };
      }
      this.faulted = true;
      throw new Error(`Unknown Fastboot response prefix '${prefix}'`);
    }
  }

  public async getVar(key: string): Promise<FastbootResponse> {
    return this.sendCommand(`getvar:${key}`);
  }

  public async getAllVars(): Promise<Record<string, string>> {
    const resp = await this.sendCommand('getvar:all');
    const out: Record<string, string> = {};
    for (const raw of resp.infoMessages) {
      const cleaned = raw.replace(/^\(bootloader\)\s*/i, '').trim();
      const idx = cleaned.indexOf(':');
      if (idx > 0) {
        out[cleaned.slice(0, idx).trim()] = cleaned.slice(idx + 1).trim();
      }
    }
    return out;
  }

  public async detectMode(): Promise<{ mode: 'BOOTLOADER' | 'FASTBOOTD' | 'UNKNOWN'; isUserspace: boolean | null; product: string | null }> {
    const u = await this.getVar('is-userspace');
    const p = await this.getVar('product');
    const isUserspace =
      u.status === 'OKAY'
        ? u.payload.trim().toLowerCase() === 'yes'
          ? true
          : u.payload.trim().toLowerCase() === 'no'
            ? false
            : null
        : null;
    const mode = isUserspace === true ? 'FASTBOOTD' : isUserspace === false ? 'BOOTLOADER' : 'UNKNOWN';
    return { mode, isUserspace, product: p.status === 'OKAY' && p.payload ? p.payload.trim() : null };
  }

  public async detectFastbootd(): Promise<FastbootdCheckResult> {
    const u = await this.getVar('is-userspace');
    const slot = await this.getVar('current-slot');
    const sys = await this.getVar('partition-size:system');
    const sup = await this.getVar('super-partition-name');
    const all = await this.getAllVars();
    const inFastbootd = u.status === 'OKAY' && u.payload.trim().toLowerCase() === 'yes';
    return {
      inFastbootd,
      isUserspaceRaw: u.status === 'OKAY' ? u.payload.trim() : null,
      currentSlot: slot.status === 'OKAY' ? slot.payload.trim() : null,
      systemPartitionSize: sys.status === 'OKAY' ? sys.payload.trim() : null,
      superPartitionName: sup.status === 'OKAY' ? sup.payload.trim() : null,
      varCount: Object.keys(all).length,
    };
  }

  public async readDeviceInfo(): Promise<TargetDeviceInfo> {
    const vars: Record<string, string> = {};
    try {
      Object.assign(vars, await this.getAllVars());
    } catch {
      // Some bootloaders do not implement getvar:all cleanly; fall through to direct queries
    }

    const keys = [
      'product',
      'model',
      'hw-revision',
      'version-bootloader',
      'unlocked',
      'secure',
      'is-userspace',
      'current-slot',
      'slot-count',
      'has-slot:system',
      'super-partition-name',
      'max-download-size',
      'partition-size:system',
      'partition-size:system_a',
      'partition-size:system_b',
      'partition-size:super',
      'is-logical:system',
      'is-logical:system_a',
      'is-logical:system_b',
    ];
    for (const k of keys) {
      if (!(k in vars)) {
        try {
          const r = await this.getVar(k);
          if (r.status === 'OKAY' && r.payload.trim()) vars[k] = r.payload.trim();
        } catch {
          // Optional variable unsupported
        }
      }
    }

    const isUserspace = parseBool(vars['is-userspace']);
    const mode: 'BOOTLOADER' | 'FASTBOOTD' | 'UNKNOWN' =
      isUserspace === true ? 'FASTBOOTD' : isUserspace === false ? 'BOOTLOADER' : 'UNKNOWN';

    const unlockedRaw = vars['unlocked']?.toLowerCase();
    const unlocked: 'yes' | 'no' | 'unknown' =
      unlockedRaw === 'yes' || unlockedRaw === 'true' || unlockedRaw === '1'
        ? 'yes'
        : unlockedRaw === 'no' || unlockedRaw === 'false' || unlockedRaw === '0'
          ? 'no'
          : vars['secure']?.toLowerCase() === 'no'
            ? 'yes'
            : 'unknown';

    const slotRaw = vars['current-slot']?.toLowerCase();
    const currentSlot: 'a' | 'b' | null = slotRaw === 'a' || slotRaw === 'b' ? slotRaw : null;
    const slotCount = vars['slot-count'] ? Number.parseInt(vars['slot-count'], 10) : null;
    const hasSlots =
      parseBool(vars['has-slot:system']) ??
      (slotCount !== null && Number.isFinite(slotCount) ? slotCount >= 2 : null) ??
      (currentSlot !== null ? true : null);

    const superPartitionName = vars['super-partition-name'] || null;
    const dynamicPartitions =
      superPartitionName !== null ||
      'partition-size:super' in vars ||
      Object.entries(vars).some(([k, v]) => k.startsWith('is-logical:') && parseBool(v) === true)
        ? true
        : null;

    return {
      mode,
      isUserspace,
      product: vars['product'] || null,
      model: vars['model'] || vars['hw-revision'] || null,
      bootloaderVersion: vars['version-bootloader'] || null,
      unlocked,
      currentSlot,
      slotCount: slotCount !== null && Number.isFinite(slotCount) ? slotCount : null,
      hasSlots,
      dynamicPartitions,
      superPartitionName,
      fastbootdAvailable: isUserspace === true ? 'active' : dynamicPartitions ? 'likely' : 'unknown',
      maxDownloadSizeBytes: parseBytes(vars['max-download-size']),
      partitions: extractPartitions(vars),
      variables: vars,
    };
  }

  public async scanPartitions(): Promise<PartitionEntry[]> {
    const vars = await this.getAllVars();
    const candidates = [
      'system',
      'system_a',
      'system_b',
      'super',
      'product',
      'product_a',
      'product_b',
      'vendor',
      'vendor_a',
      'vendor_b',
      'boot',
      'boot_a',
      'boot_b',
      'vbmeta',
      'vbmeta_a',
      'vbmeta_b',
    ];
    for (const c of candidates) {
      if (!(`partition-size:${c}` in vars)) {
        const r = await this.getVar(`partition-size:${c}`);
        if (r.status === 'OKAY' && r.payload.trim()) vars[`partition-size:${c}`] = r.payload.trim();
      }
      if (!(`is-logical:${c}` in vars)) {
        const r = await this.getVar(`is-logical:${c}`);
        if (r.status === 'OKAY' && r.payload.trim()) vars[`is-logical:${c}`] = r.payload.trim();
      }
    }
    return extractPartitions(vars);
  }

  public async downloadAndFlash(
    payloadBlob: Blob,
    targetPartition: string,
    onProgress: (p: TransferProgress) => void,
  ): Promise<FastbootResponse> {
    if (!/^[a-zA-Z0-9_]+$/.test(targetPartition)) {
      throw new Error(`Invalid partition name: '${targetPartition}'`);
    }
    if (!this.isConnected() || !this.device || !this.epOut) {
      throw new Error('No active WebUSB connection.');
    }

    this.cancelled = false;
    const total = payloadBlob.size;
    const hex = total.toString(16).padStart(8, '0');
    const initResp = await this.sendCommand(`download:${hex}`);
    if (initResp.status !== 'DATA' || initResp.dataLength !== total) {
      throw new Error(`Target rejected download:${hex} with ${initResp.status}: ${initResp.payload}`);
    }

    const start = performance.now();
    let offset = 0;
    let lastEmit = 0;

    while (offset < total) {
      if (this.cancelled) {
        this.faulted = true;
        throw new Error(`USB transfer cancelled at ${offset}/${total} bytes.`);
      }
      const end = Math.min(offset + SAFE_CHUNK_BYTES, total);
      const buf = await payloadBlob.slice(offset, end).arrayBuffer();
      const res = await this.device.transferOut(this.epOut.endpointNumber, buf);
      if (res.status !== 'ok' || res.bytesWritten <= 0) {
        this.faulted = true;
        throw new Error(`Fatal USB bulk OUT failure at byte ${offset}/${total} (status=${res.status}).`);
      }
      offset += res.bytesWritten;
      const now = performance.now();
      if (now - lastEmit >= 120 || offset === total) {
        lastEmit = now;
        const elapsedSec = Math.max((now - start) / 1000, 0.001);
        onProgress({
          phase: 'downloading',
          bytesSent: offset,
          totalBytes: total,
          bytesPerSec: Math.round(offset / elapsedSec),
          chunkIndex: 1,
          chunkCount: 1,
          detail: 'Streaming image over WebUSB bulk OUT',
        });
      }
    }

    const dlDone = await this.readResponse();
    if (dlDone.status !== 'OKAY') {
      throw new Error(`Target failed after download with ${dlDone.status}: ${dlDone.payload}`);
    }

    onProgress({
      phase: 'flashing',
      bytesSent: total,
      totalBytes: total,
      bytesPerSec: 0,
      chunkIndex: 1,
      chunkCount: 1,
      detail: `Executing fastboot flash:${targetPartition}`,
    });

    const flashResp = await this.sendCommand(`flash:${targetPartition}`);
    if (flashResp.status !== 'OKAY') {
      throw new Error(`Target rejected flash:${targetPartition}: ${flashResp.status} ${flashResp.payload}`);
    }
    return flashResp;
  }

  public async reboot(target: '' | 'fastboot' | 'bootloader' | 'recovery'): Promise<FastbootResponse> {
    const cmd = target === '' ? 'reboot' : `reboot-${target}`;
    const resp = await this.sendCommand(cmd);
    if (resp.status === 'OKAY') {
      await this.disconnect();
    }
    return resp;
  }
}

function parseBool(raw?: string): boolean | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'yes' || v === 'true' || v === '1') return true;
  if (v === 'no' || v === 'false' || v === '0') return false;
  return null;
}

function parseBytes(raw?: string): number | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  const parsed = v.startsWith('0x') ? Number.parseInt(v.slice(2), 16) : Number.parseInt(v, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function extractPartitions(vars: Record<string, string>): PartitionEntry[] {
  const names = new Set<string>();
  for (const key of Object.keys(vars)) {
    if (key.startsWith('partition-size:')) names.add(key.slice('partition-size:'.length));
    else if (key.startsWith('partition-type:')) names.add(key.slice('partition-type:'.length));
    else if (key.startsWith('is-logical:')) names.add(key.slice('is-logical:'.length));
  }
  return Array.from(names)
    .filter(Boolean)
    .sort()
    .map((name) => ({
      name,
      sizeBytes: parseBytes(vars[`partition-size:${name}`]),
      type: vars[`partition-type:${name}`] ?? null,
      isLogical: parseBool(vars[`is-logical:${name}`]),
      hasSlot: parseBool(vars[`has-slot:${name}`]),
    }));
}

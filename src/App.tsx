import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Cpu,
  Download,
  FileArchive,
  HardDrive,
  Layers,
  ListChecks,
  Moon,
  Power,
  ShieldCheck,
  Sun,
  Terminal,
  Usb,
  X,
  Zap,
} from 'lucide-react';
import { AuditView } from './components/AuditView';
import { CircularProgress } from './components/CircularProgress';
import { ConfirmFlashDialog } from './components/ConfirmFlashDialog';
import { DeviceInfoView } from './components/DeviceInfoView';
import { LogsView } from './components/LogsView';
import { PartitionsView } from './components/PartitionsView';
import { RebootDialog } from './components/RebootDialog';
import { DarwinBridge } from './lib/darwinBridge';
import type {
  FastbootdCheckResult,
  FlashOutcome,
  LogEntry,
  LogLevel,
  PartitionEntry,
  PreparedFlashPlan,
  RuntimeEnvironment,
  TargetDeviceInfo,
  TransferProgress,
  UsbDeviceSummary,
  VerifiedGsiImage,
  VerifyFlashResult,
} from './types/darwin';
import { formatBytes, formatHexId, formatSpeed, nowTimestamp, shortHash } from './utils/format';

type TabKey = 'operations' | 'device' | 'partitions' | 'logs' | 'audit';

interface NoticeState {
  tone: 'info' | 'success' | 'error';
  title: string;
  detail: string;
}

export default function App() {
  const [darkMode, setDarkMode] = useState(true);
  const [activeTab, setActiveTab] = useState<TabKey>('operations');
  const [env, setEnv] = useState<RuntimeEnvironment | null>(null);
  const [usbDevice, setUsbDevice] = useState<UsbDeviceSummary | null>(null);
  const [fastbootMode, setFastbootMode] = useState<'BOOTLOADER' | 'FASTBOOTD' | 'UNKNOWN' | null>(null);
  const [fastbootdCheck, setFastbootdCheck] = useState<FastbootdCheckResult | null>(null);
  const [deviceInfo, setDeviceInfo] = useState<TargetDeviceInfo | null>(null);
  const [partitions, setPartitions] = useState<PartitionEntry[]>([]);
  const [selectedPartition, setSelectedPartition] = useState<string>('');
  const [gsiImage, setGsiImage] = useState<VerifiedGsiImage | null>(null);
  const [flashPlan, setFlashPlan] = useState<PreparedFlashPlan | null>(null);
  const [flashOutcome, setFlashOutcome] = useState<FlashOutcome | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyFlashResult | null>(null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [showConfirmFlash, setShowConfirmFlash] = useState(false);
  const [showRebootModal, setShowRebootModal] = useState(false);

  const bridgeRef = useRef<DarwinBridge | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const appendLog = useCallback((level: LogLevel, source: string, message: string, timestamp?: string) => {
    const entry: LogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: timestamp ?? nowTimestamp(),
      level,
      source,
      message,
    };
    setLogs((prev) => {
      const next = [...prev, entry];
      return next.length > 1000 ? next.slice(next.length - 1000) : next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    const bridge = new DarwinBridge({
      onLog: appendLog,
      onProgress: (p) => setProgress(p),
      onDetached: (deviceName) => {
        setUsbDevice(null);
        setFastbootMode(null);
        setFlashPlan(null);
        setProgress(null);
        setNotice({
          tone: 'error',
          title: 'USB device detached',
          detail: `Connection lost to ${deviceName}. All active transfers were aborted immediately.`,
        });
      },
    });
    bridgeRef.current = bridge;

    let mounted = true;
    bridge
      .init()
      .then((runtimeEnv) => {
        if (!mounted) return;
        setEnv(runtimeEnv);
        appendLog('info', 'SYSTEM', `Initialized ${runtimeEnv.label} (no root required)`);
      })
      .catch((err) => {
        if (!mounted) return;
        appendLog('error', 'SYSTEM', err instanceof Error ? err.message : String(err));
      });

    return () => {
      mounted = false;
      void bridge.destroy();
    };
  }, [appendLog]);

  const runAction = useCallback(
    async (actionId: string, label: string, fn: (bridge: DarwinBridge) => Promise<void>) => {
      const bridge = bridgeRef.current;
      if (!bridge) return;
      setBusyAction(actionId);
      setNotice(null);
      try {
        await fn(bridge);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        appendLog('error', actionId.toUpperCase(), `${label} failed: ${message}`);
        setNotice({ tone: 'error', title: `${label} failed`, detail: message });
      } finally {
        setBusyAction(null);
        setProgress(null);
      }
    },
    [appendLog],
  );

  // 1. Connect Target Device
  const handleConnect = () =>
    runAction('connect', 'Connect Target Device', async (bridge) => {
      if (usbDevice) {
        await bridge.disconnectTargetDevice();
        setUsbDevice(null);
        setFastbootMode(null);
        setFastbootdCheck(null);
        setDeviceInfo(null);
        setPartitions([]);
        setFlashPlan(null);
        setNotice({ tone: 'info', title: 'Disconnected', detail: 'Target USB session closed cleanly.' });
        return;
      }
      const summary = await bridge.connectTargetDevice();
      setUsbDevice(summary);
      setNotice({
        tone: 'success',
        title: 'Target device connected',
        detail: `${summary.productName ?? summary.deviceName} (${formatHexId(summary.vendorId)}:${formatHexId(summary.productId)})`,
      });
    });

  // 2. Detect Fastboot Mode
  const handleDetectMode = () =>
    runAction('mode', 'Detect Fastboot Mode', async (bridge) => {
      const res = await bridge.detectFastbootMode();
      setFastbootMode(res.mode);
      setNotice({
        tone: 'success',
        title: `Mode: ${res.mode === 'FASTBOOTD' ? 'Userspace Fastbootd' : res.mode === 'BOOTLOADER' ? 'Bootloader Fastboot' : 'Unknown'}`,
        detail: `is-userspace=${res.isUserspace === null ? 'unsupported' : String(res.isUserspace)}${res.product ? ` · product=${res.product}` : ''}`,
      });
    });

  // 3. Detect Fastbootd
  const handleDetectFastbootd = () =>
    runAction('fastbootd', 'Detect Fastbootd', async (bridge) => {
      const res = await bridge.detectFastbootd();
      setFastbootdCheck(res);
      setFastbootMode(res.inFastbootd ? 'FASTBOOTD' : res.isUserspaceRaw === 'no' ? 'BOOTLOADER' : 'UNKNOWN');
      setNotice({
        tone: res.inFastbootd ? 'success' : 'info',
        title: res.inFastbootd ? 'Fastbootd is active' : 'Target is not in Fastbootd',
        detail: `is-userspace=${res.isUserspaceRaw ?? 'unsupported'} · slot=${res.currentSlot ?? 'n/a'} · super=${res.superPartitionName ?? 'n/a'} · ${res.varCount} vars`,
      });
    });

  const handleRebootFastbootd = () =>
    runAction('reboot-fastbootd', 'Reboot to Fastbootd', async (bridge) => {
      const res = await bridge.rebootToFastbootd();
      setFastbootMode(res.mode);
      setNotice({
        tone: 'success',
        title: 'Target switched to Fastbootd',
        detail: `Re-enumerated over USB OTG · mode=${res.mode}`,
      });
    });

  // 4. Read Device Information
  const handleReadInfo = () =>
    runAction('info', 'Read Device Information', async (bridge) => {
      const info = await bridge.readDeviceInfo();
      setDeviceInfo(info);
      setFastbootMode(info.mode);
      setPartitions(info.partitions);
      if (!selectedPartition) {
        const auto =
          info.currentSlot && info.partitions.some((p) => p.name === `system_${info.currentSlot}`)
            ? `system_${info.currentSlot}`
            : info.partitions.find((p) => p.name === 'system')?.name ?? '';
        if (auto) setSelectedPartition(auto);
      }
      setNotice({
        tone: 'success',
        title: 'Device information updated',
        detail: `${info.product ?? 'Unknown product'} · ${Object.keys(info.variables).length} variables · ${info.partitions.length} partitions`,
      });
    });

  // 5. Scan Partitions
  const handleScanPartitions = () =>
    runAction('scan', 'Scan Partitions', async (bridge) => {
      const parts = await bridge.scanPartitions();
      setPartitions(parts);
      if (deviceInfo) setDeviceInfo({ ...deviceInfo, partitions: parts });
      setNotice({
        tone: 'success',
        title: `Scanned ${parts.length} partition(s)`,
        detail: parts.length > 0 ? 'Inspect sizes and select a system partition under Partitions.' : 'Target reported no partition metadata.',
      });
    });

  // 6. Verify GSI Image
  const handleVerifyImageTrigger = () => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    if (bridge.isNative) {
      void runAction('verify-img', 'Verify GSI Image', async (b) => {
        const img = await b.verifyGsiNative();
        setGsiImage(img);
        setFlashPlan(null);
        setNotice({
          tone: 'success',
          title: 'GSI image staged and verified',
          detail: `${img.displayName} · ${img.imageFormat} · ARM64=${img.arm64Status}`,
        });
      });
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleBrowserFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void runAction('verify-img', 'Verify GSI Image', async (bridge) => {
      const img = await bridge.verifyGsiBrowserFile(file);
      setGsiImage(img);
      setFlashPlan(null);
      setNotice({
        tone: img.arm64Status === 'non_arm64' ? 'error' : 'success',
        title: `Inspected ${img.displayName}`,
        detail: `${img.compressionFormat} / ${img.imageFormat} · ${formatBytes(img.flashableLogicalBytes)} logical · ARM64=${img.arm64Status}`,
      });
    });
  };

  // 7. Check Partition Capacity
  const handleCheckCapacity = () =>
    runAction('capacity', 'Check Partition Capacity', async (bridge) => {
      const plan = await bridge.checkPartitionCapacity(selectedPartition || undefined);
      setFlashPlan(plan);
      setNotice({
        tone: plan.canFlash ? 'success' : 'error',
        title: plan.canFlash ? 'Capacity & safety checks passed' : 'Safety blockers detected',
        detail: plan.canFlash
          ? `${plan.targetPartition}: ${formatBytes(plan.flashableLogicalBytes)} fits ${formatBytes(plan.partitionCapacityBytes)}`
          : plan.blockers[0] ?? 'Review preflight blockers.',
      });
    });

  // 8. Prepare Flash
  const handlePrepareFlash = () =>
    runAction('prepare', 'Prepare Flash', async (bridge) => {
      const plan = await bridge.prepareFlash(selectedPartition || undefined);
      setFlashPlan(plan);
      setNotice({
        tone: plan.canFlash ? 'success' : 'error',
        title: plan.canFlash ? 'Flash plan ready for confirmation' : 'Flash plan blocked',
        detail: plan.canFlash
          ? `Prepared plan for ${plan.targetPartition}. Click Flash GSI to review and confirm.`
          : plan.blockers[0] ?? 'Resolve blockers before flashing.',
      });
    });

  // 9. Flash GSI (gated behind explicit user confirmation dialog)
  const handleOpenFlashDialog = () => {
    if (!flashPlan) {
      setNotice({
        tone: 'error',
        title: 'No prepared flash plan',
        detail: 'Run Check Partition Capacity and Prepare Flash before flashing.',
      });
      return;
    }
    setShowConfirmFlash(true);
  };

  const handleConfirmFlash = () => {
    if (!flashPlan) return;
    setShowConfirmFlash(false);
    void runAction('flash', 'Flash GSI', async (bridge) => {
      const outcome = await bridge.flashGsi(flashPlan.planId, true);
      setFlashOutcome(outcome);
      setFlashPlan(null);
      setNotice({
        tone: 'success',
        title: `Target acknowledged flash:${outcome.targetPartition}`,
        detail: outcome.verificationSummary,
      });
    });
  };

  // 10. Verify Flash
  const handleVerifyFlash = () =>
    runAction('verify-flash', 'Verify Flash', async (bridge) => {
      const res = await bridge.verifyFlash(flashOutcome?.targetPartition || selectedPartition || undefined);
      setVerifyResult(res);
      setNotice({
        tone: res.verified ? 'success' : 'error',
        title: res.verified ? 'Post-flash check responded OKAY' : 'Post-flash check did not confirm',
        detail: res.summary,
      });
    });

  // 11. Reboot Target
  const handleRebootSelect = (target: '' | 'fastboot' | 'bootloader' | 'recovery') => {
    setShowRebootModal(false);
    void runAction('reboot', 'Reboot Target', async (bridge) => {
      const res = await bridge.rebootTarget(target);
      setUsbDevice(null);
      setFastbootMode(null);
      setNotice({
        tone: 'success',
        title: `Reboot sent (${target || 'system'})`,
        detail: res.message,
      });
    });
  };

  // 12. Export Logs
  const handleExportLogs = () =>
    runAction('export-logs', 'Export Logs', async (bridge) => {
      const text = logs.map((l) => `[${l.timestamp}] [${l.level}/${l.source}] ${l.message}`).join('\n');
      const res = await bridge.exportLogs(text);
      setNotice({
        tone: 'success',
        title: 'Logs exported',
        detail: `Saved ${res.lineCount} line(s) to ${res.filePath}`,
      });
    });

  const handleCancelActive = async () => {
    await bridgeRef.current?.cancelOperation();
  };

  const connected = usbDevice !== null;
  const pct =
    progress && progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.bytesSent / progress.totalBytes) * 100))
      : null;

  const operations: Array<{
    step: number;
    id: string;
    label: string;
    description: string;
    icon: React.FC<{ className?: string }>;
    onClick: () => void;
    disabled: boolean;
    primary?: boolean;
  }> = [
    {
      step: 1,
      id: 'connect',
      label: connected ? 'Disconnect Target' : 'Connect Target Device',
      description: connected
        ? `${usbDevice.productName ?? usbDevice.deviceName} connected`
        : 'Request USB Host permission & claim Fastboot endpoints',
      icon: Usb,
      onClick: handleConnect,
      disabled: busyAction !== null,
      primary: !connected,
    },
    {
      step: 2,
      id: 'mode',
      label: 'Detect Fastboot Mode',
      description: fastbootMode ? `Current: ${fastbootMode}` : 'Query is-userspace and product',
      icon: Cpu,
      onClick: handleDetectMode,
      disabled: busyAction !== null || !connected,
    },
    {
      step: 3,
      id: 'fastbootd',
      label: 'Detect Fastbootd',
      description: fastbootdCheck
        ? fastbootdCheck.inFastbootd
          ? 'Userspace Fastbootd active'
          : 'Bootloader mode detected'
        : 'Check userspace, slot, system size & super',
      icon: Layers,
      onClick: handleDetectFastbootd,
      disabled: busyAction !== null || !connected,
    },
    {
      step: 4,
      id: 'info',
      label: 'Read Device Information',
      description: deviceInfo
        ? `${deviceInfo.product ?? 'Target'} · ${Object.keys(deviceInfo.variables).length} vars`
        : 'Fetch bootloader, unlock, slot & getvar:all',
      icon: ListChecks,
      onClick: handleReadInfo,
      disabled: busyAction !== null || !connected,
    },
    {
      step: 5,
      id: 'scan',
      label: 'Scan Partitions',
      description:
        partitions.length > 0
          ? `${partitions.length} partitions · target: ${selectedPartition || 'none'}`
          : 'Query real partition sizes & logical flags',
      icon: HardDrive,
      onClick: handleScanPartitions,
      disabled: busyAction !== null || !connected,
    },
    {
      step: 6,
      id: 'verify-img',
      label: 'Verify GSI Image',
      description: gsiImage
        ? `${gsiImage.displayName} · ${shortHash(gsiImage.sha256Hex)}`
        : 'Select .img, .img.gz or .img.xz for SHA-256 & ARM64 check',
      icon: FileArchive,
      onClick: handleVerifyImageTrigger,
      disabled: busyAction !== null,
    },
    {
      step: 7,
      id: 'capacity',
      label: 'Check Partition Capacity',
      description: flashPlan
        ? `${flashPlan.targetPartition}: ${flashPlan.canFlash ? 'Fits' : 'Blocked'}`
        : 'Compare image logical size to target partition',
      icon: ClipboardCheck,
      onClick: handleCheckCapacity,
      disabled: busyAction !== null || !deviceInfo || !gsiImage,
    },
    {
      step: 8,
      id: 'prepare',
      label: 'Prepare Flash',
      description: flashPlan?.canFlash
        ? `Plan ready for ${flashPlan.targetPartition}`
        : 'Refresh device variables & lock preflight token',
      icon: ShieldCheck,
      onClick: handlePrepareFlash,
      disabled: busyAction !== null || !connected || !gsiImage,
    },
    {
      step: 9,
      id: 'flash',
      label: 'Flash GSI',
      description: 'Requires explicit confirmation dialog before writing',
      icon: Zap,
      onClick: handleOpenFlashDialog,
      disabled: busyAction !== null || !flashPlan || !flashPlan.canFlash,
      primary: Boolean(flashPlan?.canFlash),
    },
    {
      step: 10,
      id: 'verify-flash',
      label: 'Verify Flash',
      description: verifyResult
        ? verifyResult.verified
          ? `Responded OKAY (${verifyResult.targetPartition})`
          : 'Check failed'
        : 'Re-query partition metadata after flash OKAY',
      icon: CheckCircle2,
      onClick: handleVerifyFlash,
      disabled: busyAction !== null || !connected,
    },
    {
      step: 11,
      id: 'reboot',
      label: 'Reboot Target',
      description: 'System, Fastbootd, Bootloader or Recovery',
      icon: Power,
      onClick: () => setShowRebootModal(true),
      disabled: busyAction !== null || !connected,
    },
    {
      step: 12,
      id: 'export-logs',
      label: 'Export Logs',
      description: `${logs.length} protocol log line(s) recorded`,
      icon: Download,
      onClick: handleExportLogs,
      disabled: busyAction !== null,
    },
  ];

  const navItems: Array<{ key: TabKey; label: string }> = [
    { key: 'operations', label: 'Operations' },
    { key: 'device', label: 'Device' },
    { key: 'partitions', label: 'Partitions' },
    { key: 'logs', label: 'Logs' },
    { key: 'audit', label: 'Audit' },
  ];

  return (
    <div className="min-h-screen bg-[#F5F7FA] dark:bg-[#0E1116] text-slate-900 dark:text-slate-100 pb-20 md:pb-12">
      <input
        ref={fileInputRef}
        type="file"
        accept=".img,.gz,.xz,application/octet-stream"
        className="hidden"
        onChange={handleBrowserFileSelected}
      />

      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#F5F7FA]/90 dark:bg-[#0E1116]/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          <a
            href="#operations"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('operations');
            }}
            className="font-display text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            Darwin Image Flasher
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400">
            {navItems.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === item.key
                    ? 'border-[#2553E8] dark:border-[#4F7CFF] text-slate-900 dark:text-slate-100'
                    : 'border-transparent hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <button
            type="button"
            onClick={handleConnect}
            disabled={busyAction !== null}
            className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              connected
                ? 'bg-slate-200 dark:bg-slate-800 text-slate-900 dark:text-slate-100 hover:bg-slate-300 dark:hover:bg-slate-700'
                : 'bg-[#2553E8] dark:bg-[#4F7CFF] text-white hover:opacity-95'
            }`}
          >
            {connected ? 'Disconnect' : 'Connect Target'}
          </button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 pt-6 space-y-6">
        {/* Workspace Headline & Unboxed Runtime Summary */}
        <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="max-w-3xl">
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-balance text-slate-900 dark:text-slate-100">
              Android-to-Android USB Fastboot Workbench
            </h1>
            <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
              <span>{env?.label ?? 'Initializing USB transport…'}</span>
              <span aria-hidden="true" className="mx-2 text-slate-400">
                ·
              </span>
              <span>Rootless controller</span>
              <span aria-hidden="true" className="mx-2 text-slate-400">
                ·
              </span>
              <span>
                {connected ? `${usbDevice.productName ?? 'Fastboot device'} attached` : 'No target phone attached'}
              </span>
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setDarkMode((v) => !v)}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#161C24] text-xs font-medium text-slate-700 dark:text-slate-300 flex items-center gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors whitespace-nowrap"
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{darkMode ? 'Light theme' : 'Dark theme'}</span>
            </button>
          </div>
        </section>

        {/* Active Transfer Progress */}
        {progress && (
          <section className="rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-4 min-w-0 flex-1">
                <CircularProgress
                  percent={pct}
                  label={`${progress.phase} progress`}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 capitalize truncate">
                    {progress.phase}: {progress.detail}
                  </div>
                  <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    {formatBytes(progress.bytesSent)}
                    {progress.totalBytes > 0 ? ` / ${formatBytes(progress.totalBytes)}` : ''}
                    {progress.bytesPerSec > 0 ? ` · ${formatSpeed(progress.bytesPerSec)}` : ''}
                  </div>
                  <div className="mt-2.5 h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full w-full bg-[#2553E8] dark:bg-[#4F7CFF] progress-fill transfer-bar-pulse"
                      style={{ transform: `scaleX(${pct !== null ? pct / 100 : 0.35})` }}
                    />
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCancelActive}
                className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-red-300 dark:border-red-900 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap shrink-0"
              >
                Cancel Transfer
              </button>
            </div>
          </section>
        )}

        {/* Operation Feedback Notice */}
        {notice && (
          <div
            className={`rounded-2xl border px-5 py-4 flex items-start justify-between gap-4 ${
              notice.tone === 'error'
                ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900/70 text-red-900 dark:text-red-200'
                : notice.tone === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/70 text-emerald-900 dark:text-emerald-200'
                  : 'bg-white dark:bg-[#161C24] border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100'
            }`}
            role="status"
          >
            <div className="flex items-start gap-3">
              {notice.tone === 'error' ? (
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
              )}
              <div>
                <div className="text-sm font-semibold">{notice.title}</div>
                <p className="text-xs mt-0.5 opacity-90 leading-relaxed break-words">{notice.detail}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg opacity-70 hover:opacity-100"
              aria-label="Dismiss message"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Tab Views */}
        {activeTab === 'operations' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left / Primary: 12 real Fastboot operations */}
            <section className="lg:col-span-8 rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Fastboot Operations</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Every control sends real USB Host or WebUSB commands and never simulates responses
                  </p>
                </div>
                {connected && fastbootMode === 'BOOTLOADER' && (
                  <button
                    type="button"
                    onClick={handleRebootFastbootd}
                    disabled={busyAction !== null}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    Reboot to Fastbootd
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 divide-y divide-slate-100 dark:divide-slate-800/80 sm:divide-y-0">
                {operations.map((op) => {
                  const Icon = op.icon;
                  const isRunning = busyAction === op.id;
                  return (
                    <button
                      key={op.id}
                      type="button"
                      onClick={op.onClick}
                      disabled={op.disabled}
                      className={`text-left px-5 py-4 min-h-[72px] flex items-start gap-3.5 transition-colors border-b border-slate-100 dark:border-slate-800/80 sm:odd:border-r ${
                        op.primary && !op.disabled
                          ? 'bg-[#2553E8]/5 dark:bg-[#4F7CFF]/10 hover:bg-[#2553E8]/10 dark:hover:bg-[#4F7CFF]/15'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      } disabled:opacity-45 disabled:cursor-not-allowed`}
                    >
                      <span
                        className={`mt-0.5 w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                          op.primary && !op.disabled
                            ? 'bg-[#2553E8] dark:bg-[#4F7CFF] text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-baseline gap-2">
                          <span className="font-mono text-xs text-slate-400 tabular-nums">
                            {String(op.step).padStart(2, '0')}.
                          </span>
                          <span className="truncate">{isRunning ? 'Working…' : op.label}</span>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2 leading-relaxed">
                          {op.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Right / Live Session Summary */}
            <aside className="lg:col-span-4 space-y-6">
              <section className="rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 p-6">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Live Session</h3>
                <dl className="mt-4 space-y-3.5 text-sm">
                  <div className="flex items-baseline justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                    <dt className="text-xs text-slate-500 dark:text-slate-400">USB state</dt>
                    <dd className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                      {connected ? 'Connected' : 'Disconnected'}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                    <dt className="text-xs text-slate-500 dark:text-slate-400">Target mode</dt>
                    <dd className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                      {fastbootMode ?? 'Not queried'}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                    <dt className="text-xs text-slate-500 dark:text-slate-400">Active slot</dt>
                    <dd className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                      {deviceInfo?.currentSlot ? `_${deviceInfo.currentSlot}` : 'Not reported'}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                    <dt className="text-xs text-slate-500 dark:text-slate-400">Target partition</dt>
                    <dd className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                      {selectedPartition || 'Not selected'}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                    <dt className="text-xs text-slate-500 dark:text-slate-400">Unlocked</dt>
                    <dd className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                      {deviceInfo?.unlocked ?? 'Unknown'}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4">
                    <dt className="text-xs text-slate-500 dark:text-slate-400">Controller storage</dt>
                    <dd className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                      {formatBytes(env?.availableStorageBytes)}
                    </dd>
                  </div>
                </dl>
              </section>

              <section className="rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 p-6">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Staged GSI Image</h3>
                {!gsiImage ? (
                  <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    No image verified yet. Select an uncompressed <span className="font-mono">.img</span>,{' '}
                    <span className="font-mono">.img.gz</span>, or <span className="font-mono">.img.xz</span> file in
                    step 06.
                  </p>
                ) : (
                  <dl className="mt-3 space-y-2.5 text-xs">
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">File</dt>
                      <dd className="font-medium text-slate-900 dark:text-slate-100 break-all mt-0.5">
                        {gsiImage.displayName}
                      </dd>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Container</dt>
                        <dd className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                          {gsiImage.compressionFormat}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Format</dt>
                        <dd className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                          {gsiImage.imageFormat}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Logical size</dt>
                        <dd className="font-mono text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">
                          {formatBytes(gsiImage.flashableLogicalBytes)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">ARM64 check</dt>
                        <dd className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                          {gsiImage.arm64Status}
                        </dd>
                      </div>
                    </div>
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">SHA-256</dt>
                      <dd className="font-mono text-[11px] text-slate-800 dark:text-slate-200 break-all mt-0.5">
                        {gsiImage.sha256Hex}
                      </dd>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed pt-1">
                      {gsiImage.arm64Note}
                    </p>
                  </dl>
                )}
              </section>

              {flashPlan && (
                <section className="rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 p-6 space-y-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Preflight Plan</h3>
                    <span
                      className={`text-xs font-medium ${
                        flashPlan.canFlash ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {flashPlan.canFlash ? 'Ready' : 'Blocked'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Target <span className="font-mono text-slate-900 dark:text-slate-100">{flashPlan.targetPartition}</span>{' '}
                    · {formatBytes(flashPlan.flashableLogicalBytes)} vs {formatBytes(flashPlan.partitionCapacityBytes)}
                  </p>
                  {flashPlan.blockers.map((b) => (
                    <p key={b} className="text-xs text-red-700 dark:text-red-400 leading-relaxed">
                      • {b}
                    </p>
                  ))}
                  {flashPlan.warnings.map((w) => (
                    <p key={w} className="text-xs text-amber-700 dark:text-amber-400 leading-relaxed">
                      • {w}
                    </p>
                  ))}
                </section>
              )}
            </aside>
          </div>
        )}

        {activeTab === 'device' && (
          <DeviceInfoView
            deviceInfo={deviceInfo}
            connected={connected}
            busy={busyAction !== null}
            onReadInfo={handleReadInfo}
            onRebootFastbootd={handleRebootFastbootd}
          />
        )}

        {activeTab === 'partitions' && (
          <PartitionsView
            partitions={partitions}
            selectedPartition={selectedPartition}
            onSelectPartition={(name) => {
              setSelectedPartition(name);
              setFlashPlan(null);
            }}
            connected={connected}
            busy={busyAction !== null}
            onScan={handleScanPartitions}
          />
        )}

        {activeTab === 'logs' && (
          <LogsView
            logs={logs}
            onExport={handleExportLogs}
            onClear={() => setLogs([])}
          />
        )}

        {activeTab === 'audit' && <AuditView />}
      </main>

      {/* Mobile Bottom Navigation (compact <=15% height cap) */}
      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-14 bg-white/95 dark:bg-[#12171E]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-5"
        aria-label="Primary navigation"
      >
        {([
          { key: 'operations', label: 'Ops', icon: Zap },
          { key: 'device', label: 'Device', icon: Cpu },
          { key: 'partitions', label: 'Parts', icon: HardDrive },
          { key: 'logs', label: 'Logs', icon: Terminal },
          { key: 'audit', label: 'Audit', icon: ShieldCheck },
        ] as const).map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setActiveTab(item.key)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
                active ? 'text-[#2553E8] dark:text-[#4F7CFF]' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {showConfirmFlash && flashPlan && (
        <ConfirmFlashDialog
          plan={flashPlan}
          image={gsiImage}
          busy={busyAction === 'flash'}
          onCancel={() => setShowConfirmFlash(false)}
          onConfirm={handleConfirmFlash}
        />
      )}

      {showRebootModal && (
        <RebootDialog
          busy={busyAction === 'reboot'}
          onCancel={() => setShowRebootModal(false)}
          onSelect={handleRebootSelect}
        />
      )}
    </div>
  );
}

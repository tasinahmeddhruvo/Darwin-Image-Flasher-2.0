import React, { useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type { TargetDeviceInfo } from '../types/darwin';
import { formatBytes } from '../utils/format';

interface DeviceInfoViewProps {
  deviceInfo: TargetDeviceInfo | null;
  connected: boolean;
  busy: boolean;
  onReadInfo: () => void;
  onRebootFastbootd: () => void;
}

export const DeviceInfoView: React.FC<DeviceInfoViewProps> = ({
  deviceInfo,
  connected,
  busy,
  onReadInfo,
  onRebootFastbootd,
}) => {
  const [query, setQuery] = useState('');

  if (!deviceInfo) {
    return (
      <section className="rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 p-8 text-center">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">No device variables loaded</h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
          {connected
            ? 'Run Read Device Information to query real Fastboot variables from the connected target.'
            : 'Connect a physical Android device in Fastboot or Fastbootd mode over USB-C OTG to read device metadata.'}
        </p>
        <button
          type="button"
          onClick={onReadInfo}
          disabled={!connected || busy}
          className="mt-5 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#2553E8] dark:bg-[#4F7CFF] text-white text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed hover:opacity-95 transition-opacity whitespace-nowrap"
        >
          Read Device Information
        </button>
      </section>
    );
  }

  const varEntries = Object.entries(deviceInfo.variables).filter(([k, v]) => {
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return k.toLowerCase().includes(q) || v.toLowerCase().includes(q);
  });

  const summaryRows: Array<{ label: string; value: string }> = [
    { label: 'Current mode', value: deviceInfo.mode === 'FASTBOOTD' ? 'Userspace Fastbootd' : deviceInfo.mode === 'BOOTLOADER' ? 'Bootloader Fastboot' : 'Unknown' },
    { label: 'Product codename', value: deviceInfo.product ?? 'Not reported' },
    { label: 'Model / revision', value: deviceInfo.model ?? 'Not reported' },
    { label: 'Bootloader version', value: deviceInfo.bootloaderVersion ?? 'Not reported' },
    { label: 'Bootloader unlocked', value: deviceInfo.unlocked },
    { label: 'Current slot', value: deviceInfo.currentSlot ? `_${deviceInfo.currentSlot}` : 'A-only / not reported' },
    { label: 'A/B slot support', value: deviceInfo.hasSlots === null ? 'Unknown' : deviceInfo.hasSlots ? `Yes (${deviceInfo.slotCount ?? 2} slots)` : 'No (A-only)' },
    { label: 'Dynamic partitions', value: deviceInfo.dynamicPartitions === null ? 'Unknown' : deviceInfo.dynamicPartitions ? 'Supported' : 'Not detected' },
    { label: 'Super partition name', value: deviceInfo.superPartitionName ?? 'Not reported' },
    { label: 'Fastbootd status', value: deviceInfo.fastbootdAvailable },
    { label: 'Max download size', value: formatBytes(deviceInfo.maxDownloadSizeBytes) },
  ];

  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Target Device Profile</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Values read directly from Fastboot getvar responses
            </p>
          </div>
          <div className="flex items-center gap-2">
            {deviceInfo.mode === 'BOOTLOADER' && (
              <button
                type="button"
                onClick={onRebootFastbootd}
                disabled={busy}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                Reboot to Fastbootd
              </button>
            )}
            <button
              type="button"
              onClick={onReadInfo}
              disabled={busy || !connected}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium flex items-center gap-2 disabled:opacity-40 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 divide-y sm:divide-y-0 border-collapse">
          {summaryRows.map((row) => (
            <div
              key={row.label}
              className="px-6 py-4 border-b border-slate-100 dark:border-slate-800/70 sm:border-r sm:last:border-r-0"
            >
              <dt className="text-xs text-slate-500 dark:text-slate-400">{row.label}</dt>
              <dd className="mt-1 font-mono text-sm font-medium text-slate-900 dark:text-slate-100 break-words">
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Raw Fastboot Variables</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              {Object.keys(deviceInfo.variables).length} reported keys
            </p>
          </div>
          <label className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter variable name or value"
              className="w-full min-h-[40px] pl-9 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#4F7CFF]"
            />
          </label>
        </div>

        <div className="overflow-x-auto max-h-[420px]">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-[#12171E]">
                <th className="py-2.5 px-6 font-medium">Variable</th>
                <th className="py-2.5 px-6 font-medium">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs font-mono">
              {varEntries.length === 0 ? (
                <tr>
                  <td colSpan={2} className="py-8 px-6 text-center font-sans text-slate-500 dark:text-slate-400">
                    No matching variables.
                  </td>
                </tr>
              ) : (
                varEntries.map(([k, v]) => (
                  <tr key={k} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                    <td className="py-2.5 px-6 text-slate-700 dark:text-slate-300 whitespace-nowrap">{k}</td>
                    <td className="py-2.5 px-6 text-slate-900 dark:text-slate-100 break-all">{v}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

import React from 'react';
import { RefreshCw } from 'lucide-react';
import type { PartitionEntry } from '../types/darwin';
import { formatBytes } from '../utils/format';

interface PartitionsViewProps {
  partitions: PartitionEntry[];
  selectedPartition: string;
  onSelectPartition: (name: string) => void;
  connected: boolean;
  busy: boolean;
  onScan: () => void;
}

export const PartitionsView: React.FC<PartitionsViewProps> = ({
  partitions,
  selectedPartition,
  onSelectPartition,
  connected,
  busy,
  onScan,
}) => {
  if (partitions.length === 0) {
    return (
      <section className="rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 p-8 text-center">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">No partition map scanned</h2>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
          {connected
            ? 'Run Scan Partitions to query real partition-size, partition-type, and is-logical entries from the target.'
            : 'Connect a Fastboot or Fastbootd device first. Darwin never assumes system, system_a, or system_b exist.'}
        </p>
        <button
          type="button"
          onClick={onScan}
          disabled={!connected || busy}
          className="mt-5 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#2553E8] dark:bg-[#4F7CFF] text-white text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
        >
          Scan Partitions
        </button>
      </section>
    );
  }

  return (
    <section className="rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Detected Target Partitions</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            {partitions.length} partitions reported · Select a system partition to target in preflight checks
          </p>
        </div>
        <button
          type="button"
          onClick={onScan}
          disabled={!connected || busy}
          className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium flex items-center gap-2 disabled:opacity-40 whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Rescan</span>
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-[#12171E]">
              <th className="py-2.5 px-6 font-medium">Partition</th>
              <th className="py-2.5 px-4 font-medium">Type</th>
              <th className="py-2.5 px-4 font-medium">Logical</th>
              <th className="py-2.5 px-4 font-medium">Slotted</th>
              <th className="py-2.5 px-6 font-medium text-right">Reported Size</th>
              <th className="py-2.5 px-6 font-medium text-right">Target</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-sm">
            {partitions.map((p) => {
              const isSelected = selectedPartition === p.name;
              const isSystemCandidate = p.name === 'system' || p.name === 'system_a' || p.name === 'system_b';
              return (
                <tr
                  key={p.name}
                  className={
                    isSelected
                      ? 'bg-[#2553E8]/5 dark:bg-[#4F7CFF]/10'
                      : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/30'
                  }
                >
                  <td className="py-3 px-6 font-mono font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {p.name}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-400">
                    {p.type ?? '—'}
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-400">
                    {p.isLogical === null ? '—' : p.isLogical ? 'Yes' : 'No'}
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-400">
                    {p.hasSlot === null ? '—' : p.hasSlot ? 'Yes' : 'No'}
                  </td>
                  <td className="py-3 px-6 text-right font-mono text-xs text-slate-900 dark:text-slate-100 tabular-nums whitespace-nowrap">
                    {formatBytes(p.sizeBytes)}
                  </td>
                  <td className="py-3 px-6 text-right">
                    {isSystemCandidate ? (
                      <button
                        type="button"
                        onClick={() => onSelectPartition(p.name)}
                        className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                          isSelected
                            ? 'bg-[#2553E8] dark:bg-[#4F7CFF] text-white'
                            : 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {isSelected ? 'Selected' : 'Select'}
                      </button>
                    ) : (
                      <span className="text-xs text-slate-400">Non-system</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};

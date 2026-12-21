import React, { useState } from 'react';
import { AlertTriangle, ShieldCheck, X } from 'lucide-react';
import type { PreparedFlashPlan, VerifiedGsiImage } from '../types/darwin';
import { formatBytes, shortHash } from '../utils/format';

interface ConfirmFlashDialogProps {
  plan: PreparedFlashPlan;
  image: VerifiedGsiImage | null;
  onCancel: () => void;
  onConfirm: () => void;
  busy: boolean;
}

export const ConfirmFlashDialog: React.FC<ConfirmFlashDialogProps> = ({
  plan,
  image,
  onCancel,
  onConfirm,
  busy,
}) => {
  const [checked, setChecked] = useState(false);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-flash-title"
    >
      <div className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="sm:hidden w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mt-3" />

        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 id="confirm-flash-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Confirm Target Partition Flash
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Writes image bytes directly to the connected device over USB Fastboot.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            aria-label="Close confirmation dialog"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-4 max-h-[65vh] overflow-y-auto">
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Target partition</dt>
              <dd className="font-mono font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                {plan.targetPartition}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Active slot</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                {plan.targetSlot ? `_${plan.targetSlot}` : 'A-only / unspecified'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Transport mode</dt>
              <dd className="text-slate-900 dark:text-slate-100 mt-0.5">
                {plan.inFastbootd ? 'Userspace Fastbootd' : 'Bootloader Fastboot'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Bootloader unlock</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                {plan.bootloaderUnlocked}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Image logical size</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                {formatBytes(plan.flashableLogicalBytes)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Reported capacity</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                {formatBytes(plan.partitionCapacityBytes)}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-slate-500 dark:text-slate-400">Image file &amp; SHA-256</dt>
              <dd className="text-slate-900 dark:text-slate-100 mt-0.5 break-all">
                <span className="font-medium">{plan.imageName}</span>
                {image?.sha256Hex && (
                  <span className="block font-mono text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {shortHash(image.sha256Hex)}
                  </span>
                )}
              </dd>
            </div>
          </dl>

          {plan.warnings.length > 0 && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 p-3.5 text-sm text-amber-900 dark:text-amber-200 space-y-1.5">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Preflight notices</span>
              </div>
              <ul className="list-disc pl-5 space-y-1 text-xs leading-relaxed">
                {plan.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {plan.blockers.length > 0 && (
            <div className="rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 p-3.5 text-sm text-red-900 dark:text-red-200 space-y-1.5">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Flashing blocked by safety checks</span>
              </div>
              <ul className="list-disc pl-5 space-y-1 text-xs leading-relaxed">
                {plan.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          )}

          {plan.canFlash && (
            <label className="flex items-start gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 cursor-pointer min-h-[48px]">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => setChecked(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[#4F7CFF]"
              />
              <span className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                I confirm the USB-C OTG cable will not be disconnected, both phones have sufficient battery, and I want
                to overwrite <span className="font-mono font-semibold">{plan.targetPartition}</span>. Userdata will not
                be erased automatically.
              </span>
            </label>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#12171E]">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!plan.canFlash || !checked || busy}
            onClick={onConfirm}
            className="min-h-[44px] px-5 py-2 rounded-xl text-sm font-semibold text-white bg-[#2553E8] dark:bg-[#4F7CFF] hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{busy ? 'Flashing…' : `Flash ${plan.targetPartition}`}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

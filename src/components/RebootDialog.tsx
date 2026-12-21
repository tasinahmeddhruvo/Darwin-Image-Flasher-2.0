import React from 'react';
import { Power, X } from 'lucide-react';

interface RebootDialogProps {
  onCancel: () => void;
  onSelect: (target: '' | 'fastboot' | 'bootloader' | 'recovery') => void;
  busy: boolean;
}

const REBOOT_OPTIONS: Array<{
  target: '' | 'fastboot' | 'bootloader' | 'recovery';
  title: string;
  description: string;
}> = [
  { target: '', title: 'Reboot System', description: 'Exits Fastboot and boots Android OS normally.' },
  {
    target: 'fastboot',
    title: 'Reboot to Fastbootd',
    description: 'Sends fastboot reboot-fastboot to enter userspace Fastbootd for dynamic partitions.',
  },
  {
    target: 'bootloader',
    title: 'Reboot to Bootloader',
    description: 'Restarts back into hardware bootloader Fastboot mode.',
  },
  {
    target: 'recovery',
    title: 'Reboot to Recovery',
    description: 'Boots into target recovery (if you need to manually wipe data after a GSI change).',
  },
];

export const RebootDialog: React.FC<RebootDialogProps> = ({ onCancel, onSelect, busy }) => {
  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reboot-dialog-title"
    >
      <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="sm:hidden w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mt-3" />
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-slate-200 dark:border-slate-800">
          <h2 id="reboot-dialog-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Reboot Target Device
          </h2>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Close reboot dialog"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {REBOOT_OPTIONS.map((opt) => (
            <button
              key={opt.target || 'system'}
              type="button"
              disabled={busy}
              onClick={() => onSelect(opt.target)}
              className="w-full text-left px-6 py-4 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors flex items-start gap-3 min-h-[56px]"
            >
              <Power className="w-4 h-4 mt-1 text-[#2553E8] dark:text-[#4F7CFF] shrink-0" />
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{opt.title}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{opt.description}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

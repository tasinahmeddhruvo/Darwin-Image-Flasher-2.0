import React from 'react';
import { HARDWARE_AUDIT_ITEMS } from '../data/auditData';

const STATUS_LABEL: Record<string, string> = {
  implemented: 'Implemented (software)',
  partial: 'Partial (protocol limit)',
  untested_hardware: 'Not tested on physical hardware',
};

const STATUS_CLASS: Record<string, string> = {
  implemented: 'text-emerald-700 dark:text-emerald-400',
  partial: 'text-amber-700 dark:text-amber-400',
  untested_hardware: 'text-slate-600 dark:text-slate-400',
};

export const AuditView: React.FC = () => {
  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 p-6">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Implementation &amp; Hardware Audit
        </h2>
        <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 max-w-3xl leading-relaxed">
          Every component in Darwin Image Flasher is built for real rootless USB Host communication without APatch,
          Magisk, KernelSU, Termux, ADB, or a PC. No physical two-phone USB-C OTG flashing session was executed in this
          environment, so all physical transport paths are explicitly flagged below for real-device testing.
        </p>

        <div className="mt-6 divide-y divide-slate-200 dark:divide-slate-800">
          {HARDWARE_AUDIT_ITEMS.map((item) => (
            <div key={item.area} className="py-4 flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-6">
              <div className="sm:w-64 shrink-0">
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{item.area}</div>
                <div className={`text-xs font-medium mt-0.5 ${STATUS_CLASS[item.status]}`}>
                  {STATUS_LABEL[item.status]}
                </div>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{item.notes}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};

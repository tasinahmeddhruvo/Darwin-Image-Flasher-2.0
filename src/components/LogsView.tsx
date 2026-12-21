import React, { useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import type { LogEntry, LogLevel } from '../types/darwin';

interface LogsViewProps {
  logs: LogEntry[];
  onExport: () => void;
  onClear: () => void;
}

export const LogsView: React.FC<LogsViewProps> = ({ logs, onExport, onClear }) => {
  const [filter, setFilter] = useState<'all' | LogLevel>('all');

  const visible = filter === 'all' ? logs : logs.filter((l) => l.level === filter);

  return (
    <section className="rounded-2xl bg-white dark:bg-[#161C24] border border-slate-200 dark:border-slate-800 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Protocol Log</h2>
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg">
            {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setFilter(lvl)}
                className={`min-h-[32px] px-2.5 py-1 text-xs font-medium rounded-md transition-colors capitalize whitespace-nowrap ${
                  filter === lvl
                    ? 'bg-white dark:bg-[#1E2631] text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {lvl}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClear}
            className="min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear</span>
          </button>
          <button
            type="button"
            onClick={onExport}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Logs</span>
          </button>
        </div>
      </div>

      <div className="p-4 bg-slate-950 text-slate-200 font-mono text-xs leading-relaxed max-h-[520px] overflow-y-auto space-y-1">
        {visible.length === 0 ? (
          <p className="py-10 text-center text-slate-500 font-sans">No log entries recorded for this filter.</p>
        ) : (
          visible.map((entry) => (
            <div key={entry.id} className="flex flex-wrap sm:flex-nowrap items-baseline gap-x-3 gap-y-0.5 py-0.5">
              <span className="text-slate-500 tabular-nums shrink-0">{entry.timestamp}</span>
              <span
                className={`w-12 shrink-0 uppercase font-medium ${
                  entry.level === 'error'
                    ? 'text-red-400'
                    : entry.level === 'warn'
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                }`}
              >
                {entry.level}
              </span>
              <span className="text-sky-400 w-20 shrink-0">{entry.source}</span>
              <span className="text-slate-200 break-all">{entry.message}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
};

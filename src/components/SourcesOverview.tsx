import React from 'react';
import { Check } from 'lucide-react';
import { ACADEMIC_SOURCES, SearchSourceId, SourceStat } from '../types/research';

interface SourcesOverviewProps {
  selectedSources: SearchSourceId[];
  sourceStats: SourceStat[];
  onToggleSource: (id: SearchSourceId) => void;
  onSelectAll: () => void;
}

export const SourcesOverview: React.FC<SourcesOverviewProps> = ({
  selectedSources,
  sourceStats,
  onToggleSource,
  onSelectAll,
}) => {
  const statsMap = new Map(sourceStats.map((s) => [s.source, s]));

  return (
    <section id="sources" className="py-12 border-t border-slate-800/80">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-100">
            محركات البحث والمستودعات العلمية المتصلة
          </h2>
          <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">
            يستعلم النظام بالتوازي عن {ACADEMIC_SOURCES.length} قاعدة بيانات ومحرك بحث أكاديمي عالمي لاستخراج أكبر عدد من المقالات المجانية القابلة للتحميل بصيغة PDF مباشرة.
          </p>
        </div>

        <button
          type="button"
          onClick={onSelectAll}
          className="px-4 py-2 text-xs font-medium text-cyan-300 border border-slate-700 hover:border-cyan-500/60 bg-[#0C1220] rounded-lg transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto cursor-pointer"
        >
          تفعيل جميع المصادر ({ACADEMIC_SOURCES.length})
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {ACADEMIC_SOURCES.map((source) => {
          const active = selectedSources.includes(source.id);
          const stat = statsMap.get(source.id);

          return (
            <button
              key={source.id}
              type="button"
              onClick={() => onToggleSource(source.id)}
              className={`text-right p-4 rounded-xl border transition-colors cursor-pointer flex flex-col justify-between gap-3 ${
                active
                  ? 'bg-[#0E1628] border-cyan-500/50'
                  : 'bg-[#0A0F1B] border-slate-800/80 opacity-65 hover:opacity-100'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-slate-100">{source.name}</span>
                  <span
                    className={`w-5 h-5 rounded flex items-center justify-center border ${
                      active
                        ? 'bg-cyan-500 border-cyan-400 text-slate-950'
                        : 'border-slate-700 text-transparent'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5" />
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-slate-400">{source.arabicName}</div>
                <p className="mt-2.5 text-xs text-slate-400 leading-relaxed">
                  {source.specialty}
                </p>
              </div>

              <div className="pt-2.5 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                <span dir="ltr">{source.domain}</span>
                {stat ? (
                  <span
                    className={
                      stat.status === 'ok'
                        ? 'text-cyan-400'
                        : stat.status === 'timeout'
                          ? 'text-amber-400'
                          : 'text-rose-400'
                    }
                  >
                    {stat.status === 'ok'
                      ? `${stat.count} نتيجة`
                      : stat.status === 'timeout'
                        ? 'انتهى الوقت'
                        : 'غير متاح مؤقتاً'}
                  </span>
                ) : (
                  <span className="text-slate-500">{active ? 'مفعّل' : 'متوقف'}</span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { GameEngine, RealFpsSnapshot } from '../game/engine';
import type { TargetFpsCap } from '../game/saveData';

interface FpsSnapshot {
  currentFps: number;
  avgFps: number;
  minFps: number;
  maxFps: number;
  frameTimeMs: number;
}

interface FpsMonitorProps {
  isOpen: boolean;
  onToggle: () => void;
  enabled?: boolean;
  engine?: GameEngine | null;
  targetFps: TargetFpsCap;
  onChangeTargetFps: (fps: TargetFpsCap) => void;
}

const FPS_CAPS: TargetFpsCap[] = [30, 60, 120];

export const FpsMonitor: React.FC<FpsMonitorProps> = React.memo(
  ({ isOpen, onToggle, enabled = true, engine = null, targetFps, onChangeTargetFps }) => {
    const [snapshot, setSnapshot] = useState<FpsSnapshot | null>(() =>
      engine ? engine.getRealFpsSnapshot() : null
    );
    const isOpenRef = useRef(isOpen);
    isOpenRef.current = isOpen;
    const latestSnapshotRef = useRef<FpsSnapshot | null>(snapshot);

    // Keep fallback rAF metrics clean if engine is not yet attached
    const rafMetricsRef = useRef({
      lastTimestamp: 0,
      timestamps: [] as number[],
      recentDeltas: [] as number[],
      framesCount: 0,
      activeFrames: 0,
      activeMs: 0,
      minFps: Infinity,
      maxFps: 0,
      lastNotifyMs: 0,
    });

    useEffect(() => {
      if (isOpen && latestSnapshotRef.current) {
        setSnapshot(latestSnapshotRef.current);
      }
    }, [isOpen]);

    // Primary mode: coupled 1:1 to real rendered WebGL frames from GameEngine
    useEffect(() => {
      if (!enabled || !engine) return;

      const unsub = engine.subscribeFrameMetrics((realSnap: RealFpsSnapshot) => {
        const next: FpsSnapshot = {
          currentFps: realSnap.currentFps,
          avgFps: realSnap.avgFps,
          minFps: realSnap.minFps,
          maxFps: realSnap.maxFps,
          frameTimeMs: realSnap.frameTimeMs,
        };
        latestSnapshotRef.current = next;
        if (isOpenRef.current) {
          setSnapshot(next);
        }
      });

      return () => {
        unsub();
      };
    }, [enabled, engine]);

    // Fallback mode (only when GameEngine is not mounted yet): pure sliding-window requestAnimationFrame
    useEffect(() => {
      if (!enabled || engine) return;

      let rafId = 0;
      let cancelled = false;
      const m = rafMetricsRef.current;

      const resetFrameAnchor = () => {
        m.lastTimestamp = 0;
        m.timestamps.length = 0;
        m.recentDeltas.length = 0;
      };

      const onVisibilityChange = () => {
        resetFrameAnchor();
      };
      document.addEventListener('visibilitychange', onVisibilityChange);

      const step = (timestamp: number) => {
        if (cancelled) return;
        const now =
          typeof timestamp === 'number' && timestamp > 0
            ? timestamp
            : performance.now();

        if (document.visibilityState === 'visible') {
          m.framesCount += 1;
          if (m.lastTimestamp > 0) {
            const deltaMs = now - m.lastTimestamp;
            if (deltaMs > 0 && deltaMs < 1500) {
              m.recentDeltas.push(deltaMs);
              if (m.recentDeltas.length > 45) m.recentDeltas.shift();
              if (m.framesCount > 3) {
                m.activeFrames += 1;
                m.activeMs += deltaMs;
              }
            } else if (deltaMs >= 1500) {
              m.timestamps.length = 0;
              m.recentDeltas.length = 0;
            }
          }
          m.lastTimestamp = now;

          m.timestamps.push(now);
          const cutoff = now - 1000;
          while (m.timestamps.length > 2 && m.timestamps[0] < cutoff) {
            m.timestamps.shift();
          }

          let exactFps = 0;
          if (m.timestamps.length >= 2) {
            const spanMs = now - m.timestamps[0];
            if (spanMs >= 100) {
              exactFps = ((m.timestamps.length - 1) * 1000) / spanMs;
            }
          }
          if (exactFps > 0) {
            const currentFps = Math.max(1, Math.round(exactFps));
            let frameTimeMs = 1000 / exactFps;
            if (m.recentDeltas.length > 0) {
              const count = Math.min(m.recentDeltas.length, 15);
              let sum = 0;
              for (let i = m.recentDeltas.length - count; i < m.recentDeltas.length; i++) {
                sum += m.recentDeltas[i];
              }
              frameTimeMs = sum / count;
            }
            if (m.framesCount > 3) {
              if (currentFps < m.minFps) m.minFps = currentFps;
              if (currentFps > m.maxFps) m.maxFps = currentFps;
            }
            const avgFps =
              m.activeMs > 0
                ? Math.max(1, Math.round((m.activeFrames * 1000) / m.activeMs))
                : currentFps;

            if (!latestSnapshotRef.current || now - m.lastNotifyMs >= 250) {
              m.lastNotifyMs = now;
              const nextSnapshot: FpsSnapshot = {
                currentFps,
                avgFps,
                minFps: Number.isFinite(m.minFps) ? m.minFps : currentFps,
                maxFps: m.maxFps > 0 ? m.maxFps : currentFps,
                frameTimeMs,
              };
              latestSnapshotRef.current = nextSnapshot;
              if (isOpenRef.current) {
                setSnapshot(nextSnapshot);
              }
            }
          }
        } else {
          resetFrameAnchor();
        }

        rafId = requestAnimationFrame(step);
      };

      rafId = requestAnimationFrame(step);

      return () => {
        cancelled = true;
        cancelAnimationFrame(rafId);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    }, [enabled, engine]);

    const currentFps = snapshot?.currentFps ?? null;
    const fpsTextColor =
      currentFps === null
        ? 'text-stone-300'
        : currentFps >= 50
          ? 'text-emerald-400'
          : currentFps >= 28
            ? 'text-amber-300'
            : 'text-rose-400';

    const dotColorClass = !isOpen
      ? 'bg-amber-400/90'
      : currentFps === null
        ? 'bg-stone-400'
        : currentFps >= 50
          ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.75)]'
          : currentFps >= 28
            ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.75)]'
            : 'bg-rose-400 shadow-[0_0_6px_rgba(251,113,133,0.75)]';

    return (
      <div className="flex flex-col items-start gap-1.5 pointer-events-auto">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={isOpen}
          aria-label="مراقبة FPS"
          className={`h-7 px-2.5 rounded-xl border text-[10px] font-black flex items-center gap-1.5 shadow-md active:scale-95 transition-all ${
            isOpen
              ? 'bg-stone-900/95 border-amber-400/75 text-amber-200'
              : 'bg-stone-950/75 hover:bg-stone-900/90 border-stone-700/80 text-stone-200'
          }`}
        >
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotColorClass}`} />
          <span className="tracking-wider">FPS</span>
        </button>

        {isOpen && (
          <div
            dir="rtl"
            className="w-[198px] bg-stone-950/95 border border-amber-500/40 rounded-2xl p-2 shadow-xl text-right space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2 pb-1 border-b border-stone-800/80">
              <span className="text-[10px] font-black text-amber-300 tracking-wide">
                مراقبة الفريمات
              </span>
              <button
                type="button"
                onClick={onToggle}
                aria-label="إغلاق قائمة الفريمات"
                title="إغلاق قائمة الفريمات"
                className="w-5 h-5 rounded-md bg-stone-900 hover:bg-stone-800 border border-stone-700/80 text-stone-300 hover:text-white flex items-center justify-center transition-colors active:scale-95"
              >
                <X className="w-3 h-3" />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 pb-1 border-b border-stone-800/80">
              <div className="flex flex-col">
                <span className="text-[9px] font-bold text-stone-400 leading-none">
                  FPS الحالي
                </span>
                <span
                  className={`text-base font-black tabular-nums leading-tight mt-0.5 ${fpsTextColor}`}
                >
                  {snapshot ? snapshot.currentFps : '--'}
                </span>
              </div>
              <div className="flex flex-col items-end">
                <span className="text-[9px] font-bold text-stone-400 leading-none">
                  Frame Time
                </span>
                <span
                  dir="ltr"
                  className="text-[11px] font-black text-sky-300 tabular-nums leading-tight mt-1"
                >
                  {snapshot ? `${snapshot.frameTimeMs.toFixed(1)} ms` : '-- ms'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1 text-center">
              <div className="bg-stone-900/80 rounded-lg py-1 px-1">
                <div className="text-[8px] font-bold text-stone-400 leading-none">
                  متوسط FPS
                </div>
                <div className="text-[11px] font-black text-amber-300 tabular-nums leading-tight mt-0.5">
                  {snapshot ? snapshot.avgFps : '--'}
                </div>
              </div>
              <div className="bg-stone-900/80 rounded-lg py-1 px-1">
                <div className="text-[8px] font-bold text-stone-400 leading-none">
                  أقل FPS
                </div>
                <div className="text-[11px] font-black text-rose-300 tabular-nums leading-tight mt-0.5">
                  {snapshot ? snapshot.minFps : '--'}
                </div>
              </div>
              <div className="bg-stone-900/80 rounded-lg py-1 px-1">
                <div className="text-[8px] font-bold text-stone-400 leading-none">
                  أعلى FPS
                </div>
                <div className="text-[11px] font-black text-emerald-300 tabular-nums leading-tight mt-0.5">
                  {snapshot ? snapshot.maxFps : '--'}
                </div>
              </div>
            </div>

            <div className="pt-1 border-t border-stone-800/80 space-y-1">
              <div className="flex items-center justify-between text-[9px] font-bold text-stone-400">
                <span>اختيار الفريمات</span>
                <span dir="ltr" className="text-amber-300 tabular-nums">
                  {targetFps} FPS
                </span>
              </div>
              <div dir="ltr" className="grid grid-cols-3 gap-1">
                {FPS_CAPS.map((cap) => {
                  const active = targetFps === cap;
                  return (
                    <button
                      key={cap}
                      type="button"
                      onClick={() => onChangeTargetFps(cap)}
                      aria-pressed={active}
                      className={`min-h-[28px] rounded-lg border text-[10px] font-black tabular-nums transition-all active:scale-95 ${
                        active
                          ? 'bg-amber-500 text-stone-950 border-amber-300 shadow-sm'
                          : 'bg-stone-900 text-stone-300 border-stone-700 hover:border-amber-500/45'
                      }`}
                    >
                      {cap} FPS
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }
);

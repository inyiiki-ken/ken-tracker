"use client";

import { useEffect, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Ellipsis } from 'lucide-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';

export interface BottomNavTab<K extends string> {
  key: K;
  label: string;
  Icon: LucideIcon;
}

interface Props<K extends string> {
  tabs: BottomNavTab<K>[];
  active: K | null;
  onSelect: (key: K) => void;
}

/** How many tabs fit in the bar before the rest move to "More". */
const MAX_SLOTS = 5;

/**
 * Phone navigation: an app-style tab bar pinned to the bottom of the screen,
 * in thumb reach, with big icons. When there are more tabs than fit, the last
 * slot becomes "More", which opens a sheet with the rest. Tapping the tab
 * you're already on scrolls back to the top, like a native app.
 * Hidden from tablet width up, where the top tab strip is used.
 */
export default function BottomNav<K extends string>({ tabs, active, onSelect }: Props<K>) {
  const [moreOpen, setMoreOpen] = useState(false);

  // Tell the page (and fixed bars like Dispatch's bulk actions) to leave room.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('kt-has-bottomnav');
    return () => root.classList.remove('kt-has-bottomnav');
  }, []);

  const overflow = tabs.length > MAX_SLOTS;
  const primary = overflow ? tabs.slice(0, MAX_SLOTS - 1) : tabs;
  const extra = overflow ? tabs.slice(MAX_SLOTS - 1) : [];
  const activeInExtra = extra.find(t => t.key === active);

  const choose = (key: K) => {
    setMoreOpen(false);
    if (key === active) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    try { navigator.vibrate?.(8); } catch { /* not supported */ }
    onSelect(key);
    window.scrollTo({ top: 0 });
  };

  return (
    <>
      <nav
        aria-label="Main"
        className="kt-bottomnav md:hidden fixed inset-x-0 bottom-0 z-40 border-t border-border/60 bg-card/85 backdrop-blur-xl"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex items-stretch justify-around px-1">
          {primary.map(t => (
            <NavButton key={t.key} label={t.label} Icon={t.Icon} active={t.key === active} onClick={() => choose(t.key)} />
          ))}
          {overflow && (
            <NavButton
              label={activeInExtra ? activeInExtra.label : 'More'}
              Icon={activeInExtra ? activeInExtra.Icon : Ellipsis}
              active={!!activeInExtra}
              onClick={() => setMoreOpen(true)}
            />
          )}
        </div>
      </nav>

      {overflow && (
        <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
          <SheetContent side="bottom" className="md:hidden pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
            <SheetHeader>
              <SheetTitle className="text-left text-base">More</SheetTitle>
            </SheetHeader>
            <div className="mt-4 grid grid-cols-3 gap-3">
              {extra.map(t => {
                const on = t.key === active;
                return (
                  <button
                    key={t.key}
                    onClick={() => choose(t.key)}
                    aria-current={on ? 'page' : undefined}
                    className={`flex flex-col items-center justify-center gap-2 rounded-2xl border px-2 py-4 text-xs font-semibold transition-colors active:scale-[0.97] ${
                      on ? 'border-primary/50 bg-primary/15 text-primary' : 'border-border/60 bg-muted/40 text-foreground hover:bg-muted'
                    }`}
                  >
                    <t.Icon className="h-6 w-6" strokeWidth={on ? 2.2 : 1.8} />
                    <span className="leading-tight text-center line-clamp-2">{t.label}</span>
                  </button>
                );
              })}
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}

function NavButton({ label, Icon, active, onClick }: { label: string; Icon: LucideIcon; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={`group relative flex min-w-0 flex-1 flex-col items-center justify-center gap-1 pt-2 pb-1.5 transition-colors ${
        active ? 'text-primary' : 'text-muted-foreground'
      }`}
    >
      <span
        className={`flex h-8 w-14 items-center justify-center rounded-full transition-all duration-200 group-active:scale-90 ${
          active ? 'bg-primary/15' : 'bg-transparent'
        }`}
      >
        <Icon className="h-[22px] w-[22px]" strokeWidth={active ? 2.3 : 1.8} />
      </span>
      <span className={`max-w-full truncate px-0.5 text-[10.5px] leading-none ${active ? 'font-bold' : 'font-medium'}`}>{label}</span>
    </button>
  );
}

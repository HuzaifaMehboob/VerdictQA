'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { NAV, findNavItem } from './nav';
import { UserMenu } from './user-menu';

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      href="/overview"
      className={cn(
        'flex h-10 items-center gap-2.5 rounded-md px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring',
        compact && 'md:collapsed:justify-center md:collapsed:px-0',
      )}
    >
      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-brand text-brand-foreground">
        <svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden>
          <path
            d="M5 12.5l4.2 4.2L19 7"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span className={cn('grid leading-tight', compact && 'md:collapsed:hidden')}>
        <span className="text-sm font-semibold text-sidebar-accent-foreground">VerdictQA</span>
        <span className="text-xs text-muted-foreground">PR testing &amp; review</span>
      </span>
    </Link>
  );
}

/**
 * The navigation, shared by the desktop sidebar and the mobile sheet. With
 * `compact`, the desktop sidebar can collapse to icons with tooltips.
 */
export function SidebarNav({
  compact = false,
  onNavigate,
}: {
  compact?: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const active = findNavItem(pathname)?.item.href;

  return (
    <nav aria-label="Main" className="flex flex-col gap-5">
      {NAV.map((section) => (
        <div key={section.label} className="flex flex-col gap-1">
          {section.label && (
            <p
              className={cn(
                'px-2 pb-1 text-xs font-medium text-muted-foreground',
                compact && 'md:collapsed:sr-only',
              )}
            >
              {section.label}
            </p>
          )}
          {section.items.map(({ href, label, icon: Icon }) => {
            const link = (
              <Link
                href={href}
                onClick={onNavigate}
                aria-current={active === href ? 'page' : undefined}
                className={cn(
                  'flex h-9 items-center gap-2.5 rounded-md px-2 text-sm text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring',
                  'aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium aria-[current=page]:text-sidebar-accent-foreground',
                  compact && 'md:collapsed:justify-center md:collapsed:px-0',
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden />
                <span className={cn('truncate', compact && 'md:collapsed:sr-only')}>{label}</span>
              </Link>
            );
            if (!compact) return <div key={href}>{link}</div>;
            return (
              <Tooltip key={href}>
                <TooltipTrigger asChild>{link}</TooltipTrigger>
                {/* Only shown while collapsed, where the label is hidden. */}
                <TooltipContent side="right" className="hidden md:collapsed:block">
                  {label}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/**
 * The desktop sidebar: full width, or icons only when collapsed. Hidden on
 * phones. It is fixed to the window so it always runs top to bottom (a sticky
 * one stops at the end of its parent); the spacer keeps its width in the layout.
 */
export function AppSidebar() {
  const width = 'w-64 transition-[width] duration-200 md:collapsed:w-16';
  return (
    <>
      <div className={cn('hidden shrink-0 md:block', width)} aria-hidden />
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-20 hidden flex-col border-r border-sidebar-border bg-sidebar md:flex',
          width,
        )}
        aria-label="Sidebar"
      >
        <div className="p-3">
          <Logo compact />
        </div>
        <div className="flex-1 overflow-y-auto px-3 py-2">
          <SidebarNav compact />
        </div>
        <div className="border-t border-sidebar-border p-3">
          <UserMenu compact />
        </div>
      </aside>
    </>
  );
}

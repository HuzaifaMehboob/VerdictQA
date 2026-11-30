'use client';

import { BookOpen, ChevronRight, Menu, PanelLeft } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { isSidebarCollapsed, setSidebarCollapsed } from '@/lib/theme';
import { Logo, SidebarNav } from './app-sidebar';
import { findNavItem } from './nav';
import { ThemeToggle } from './theme-toggle';
import { UserMenu } from './user-menu';

const DOCS_URL = 'https://github.com/HuzaifaMehboob/VerdictQA#readme';

/** The sticky top bar: sidebar toggle (a sheet on phones), breadcrumb and docs link. */
export function SiteHeader() {
  const pathname = usePathname();
  const found = findNavItem(pathname);
  const [open, setOpen] = useState(false);
  // A detail page (e.g. /runs/12) adds its own crumb after the section's page.
  const detail = found && pathname !== found.item.href ? pathname.split('/').at(-1) : undefined;

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background/85 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/70 md:px-6">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="-ml-1 md:hidden" aria-label="Open menu">
            <Menu />
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="p-3">
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">Pages of the VerdictQA dashboard</SheetDescription>
          <Logo />
          <div className="mt-4 flex-1 overflow-y-auto">
            <SidebarNav onNavigate={() => setOpen(false)} />
          </div>
          <div className="border-t pt-3">
            <UserMenu />
          </div>
        </SheetContent>
      </Sheet>
      <Button
        variant="ghost"
        size="icon-sm"
        className="-ml-1 hidden md:inline-flex"
        aria-label="Collapse or expand the sidebar"
        onClick={() => setSidebarCollapsed(!isSidebarCollapsed())}
      >
        <PanelLeft />
      </Button>
      <Separator orientation="vertical" className="mx-1 h-4!" />

      <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
        <ol className="flex items-center gap-1.5 text-sm text-muted-foreground">
          {found?.section && <li className="hidden sm:block">{found.section}</li>}
          {found?.section && (
            <li className="hidden sm:block" aria-hidden>
              <ChevronRight className="size-3.5" />
            </li>
          )}
          <li className="truncate">
            {found && detail ? (
              <Link href={found.item.href} className="hover:text-foreground">
                {found.item.label}
              </Link>
            ) : (
              <span className="font-medium text-foreground" aria-current="page">
                {found?.item.label ?? 'VerdictQA'}
              </span>
            )}
          </li>
          {detail && (
            <>
              <li aria-hidden>
                <ChevronRight className="size-3.5" />
              </li>
              <li className="truncate font-medium text-foreground" aria-current="page">
                #{detail}
              </li>
            </>
          )}
        </ol>
      </nav>

      <ThemeToggle />
      <Button asChild variant="ghost" size="sm" className="text-muted-foreground">
        <a href={DOCS_URL} target="_blank" rel="noreferrer">
          <BookOpen aria-hidden />
          <span className="hidden sm:inline">Docs</span>
        </a>
      </Button>
    </header>
  );
}

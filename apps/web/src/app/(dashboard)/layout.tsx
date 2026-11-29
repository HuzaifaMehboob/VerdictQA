'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { FolderGit2, History, LogOut, MessageSquareCode, Settings } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { getMe, logout } from '@/lib/api';
import { cn } from '@/lib/utils';

const NAV = [
  { href: '/repos', label: 'Repos', icon: FolderGit2 },
  { href: '/runs', label: 'Runs', icon: History },
  { href: '/reviews', label: 'Reviews', icon: MessageSquareCode },
  { href: '/settings', label: 'Settings', icon: Settings },
];

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const me = useQuery({ queryKey: ['me'], queryFn: getMe });
  const signOut = useMutation({
    mutationFn: logout,
    onSuccess: () => window.location.assign('/login'),
  });

  return (
    <div className="flex min-h-screen">
      <aside className="flex w-56 shrink-0 flex-col border-r p-4">
        <div className="mb-6 px-2 text-lg font-semibold">VerdictQA</div>
        <nav className="flex flex-1 flex-col gap-1">
          {NAV.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              className={cn(
                'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent',
                pathname.startsWith(href) && 'bg-accent font-medium',
              )}
            >
              <Icon className="size-4" aria-hidden />
              {label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-2 border-t pt-4">
          {me.data ? (
            <>
              {me.data.avatarUrl && (
                <img src={me.data.avatarUrl} alt="" className="size-6 rounded-full" />
              )}
              <span className="flex-1 truncate text-sm">{me.data.login}</span>
            </>
          ) : (
            <Skeleton className="h-6 flex-1" />
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label="Log out"
            onClick={() => signOut.mutate()}
            disabled={signOut.isPending}
          >
            <LogOut className="size-4" />
          </Button>
        </div>
      </aside>
      <main className="flex-1 p-8">{children}</main>
    </div>
  );
}

'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronsUpDown, LogOut } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { getMe, logout } from '@/lib/api';
import { cn } from '@/lib/utils';

/** The signed-in user at the foot of the sidebar, with log out. */
export function UserMenu({ compact = false }: { compact?: boolean }) {
  const me = useQuery({ queryKey: ['me'], queryFn: getMe });
  const signOut = useMutation({
    mutationFn: logout,
    onSuccess: () => window.location.assign('/login'),
  });

  if (!me.data) return <Skeleton className="h-10 w-full" />;
  const initials = me.data.login.slice(0, 2).toUpperCase();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          'flex w-full items-center gap-2 rounded-md p-2 text-left text-sm outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-sidebar-accent',
          compact && 'md:collapsed:justify-center md:collapsed:p-1',
        )}
        aria-label="Account"
      >
        <Avatar className="size-7 rounded-md">
          {me.data.avatarUrl && <AvatarImage src={me.data.avatarUrl} alt="" />}
          <AvatarFallback className="rounded-md">{initials}</AvatarFallback>
        </Avatar>
        <span className={cn('grid flex-1 leading-tight', compact && 'md:collapsed:hidden')}>
          <span className="truncate font-medium text-sidebar-accent-foreground">
            {me.data.login}
          </span>
          <span className="truncate text-xs text-muted-foreground">GitHub</span>
        </span>
        <ChevronsUpDown
          className={cn('size-4 text-muted-foreground', compact && 'md:collapsed:hidden')}
          aria-hidden
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuLabel className="truncate">{me.data.login}</DropdownMenuLabel>
        <DropdownMenuSeparator />

        <DropdownMenuItem
          variant="destructive"
          disabled={signOut.isPending}
          onSelect={() => signOut.mutate()}
        >
          <LogOut aria-hidden /> Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

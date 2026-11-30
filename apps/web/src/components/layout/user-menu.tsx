'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronsUpDown, LogOut, Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { getMe, logout } from '@/lib/api';
import { applyTheme, savedTheme, type Theme } from '@/lib/theme';
import { cn } from '@/lib/utils';

const THEMES = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
] as const;

/** The signed-in user at the foot of the sidebar: theme choice and log out. */
export function UserMenu({ compact = false }: { compact?: boolean }) {
  const me = useQuery({ queryKey: ['me'], queryFn: getMe });
  const [theme, setTheme] = useState<Theme>('system');
  useEffect(() => setTheme(savedTheme()), []);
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
        aria-label="Account and theme"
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
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Theme
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(value) => {
            setTheme(value as Theme);
            applyTheme(value as Theme);
          }}
        >
          {THEMES.map(({ value, label, icon: Icon }) => (
            <DropdownMenuRadioItem key={value} value={value}>
              <Icon aria-hidden /> {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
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

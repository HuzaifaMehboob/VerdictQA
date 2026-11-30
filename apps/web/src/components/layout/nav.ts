import {
  FlaskConical,
  FolderGit2,
  LayoutDashboard,
  MessageSquareCode,
  Settings2,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

/** The sidebar's sections, in order. The header's breadcrumb reads the same list. */
export const NAV: { label: string; items: NavItem[] }[] = [
  // No section label: the one item names itself.
  { label: '', items: [{ href: '/overview', label: 'Overview', icon: LayoutDashboard }] },
  {
    label: 'Activity',
    items: [
      { href: '/runs', label: 'Test runs', icon: FlaskConical },
      { href: '/reviews', label: 'Code reviews', icon: MessageSquareCode },
    ],
  },
  {
    label: 'Configure',
    items: [
      { href: '/repos', label: 'Repositories', icon: FolderGit2 },
      { href: '/settings', label: 'Settings', icon: Settings2 },
    ],
  },
];

export function findNavItem(pathname: string): { section: string; item: NavItem } | undefined {
  for (const section of NAV) {
    const item = section.items.find(
      ({ href }) => pathname === href || pathname.startsWith(`${href}/`),
    );
    if (item) return { section: section.label, item };
  }
  return undefined;
}

'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { UserDTO } from '@rag/shared';
import { api, ApiError } from '../lib/api';
import { redirectToLogin } from '../lib/nav';
import { AccountMenu } from './AccountMenu';
import { MockBanner } from './MockBanner';

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [user, setUser] = useState<UserDTO | null>(null);
  const [provider, setProvider] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    api<{ user: UserDTO }>('/auth/me')
      .then((r) => setUser(r.user))
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 401) redirectToLogin();
        else setLoadError(err instanceof ApiError ? err.message : 'Could not load your account.');
      });
    api<{ llmProvider: string }>('/meta')
      .then((m) => setProvider(m.llmProvider))
      .catch(() => {});
  }, []);

  const nav = (href: string, label: string) => (
    <Link
      href={href}
      aria-current={pathname.startsWith(href) ? 'page' : undefined}
      className={`rounded px-2 py-1 text-sm ${pathname.startsWith(href) ? 'font-semibold text-accent' : 'text-muted hover:text-ink'}`}
    >
      {label}
    </Link>
  );

  return (
    <div className="flex h-screen flex-col">
      <MockBanner provider={provider} />
      <header className="flex items-center justify-between border-b border-line bg-surface px-4 py-2">
        <nav aria-label="Main" className="flex items-center gap-3">
          <span className="mr-2 font-semibold">Chat With Your Documents</span>
          {nav('/documents', 'Documents')}
          {nav('/chat', 'Chat')}
        </nav>
        {user && <AccountMenu user={user} />}
      </header>
      <div className="min-h-0 flex-1 overflow-auto">{user ? (
          children
        ) : loadError ? (
          <p role="alert" className="p-6 text-danger">
            {loadError} Reload the page to try again.
          </p>
        ) : (
          <p className="p-6 text-muted">Loading…</p>
        )}</div>
    </div>
  );
}

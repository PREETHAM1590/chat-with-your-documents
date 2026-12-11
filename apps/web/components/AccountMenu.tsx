'use client';
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { UserDTO } from '@rag/shared';
import { api, ApiError } from '../lib/api';

export function AccountMenu({ user }: { user: UserDTO }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    window.location.assign('/login');
  }

  async function deleteAccount(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api('/account', { method: 'DELETE', json: { email } });
      window.location.assign('/signup');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete the account.');
      setBusy(false);
    }
  }

  return (
    <div
      className="relative"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          setOpen(false);
          setConfirming(false);
          trigger.current?.focus();
        }
      }}
    >
      <button ref={trigger} type="button" className="btn-quiet" aria-expanded={open} aria-controls="account-panel" onClick={() => setOpen((o) => !o)}>
        {user.email}
      </button>
      {open && (
        <div id="account-panel" className="absolute right-0 z-10 mt-2 w-80 space-y-3 rounded-md border border-line bg-surface p-3 text-sm shadow-sm">
          <button type="button" className="btn-quiet w-full" onClick={() => void logout()}>
            Log out
          </button>
          {!confirming ? (
            <button type="button" className="w-full text-left text-danger underline underline-offset-2" onClick={() => setConfirming(true)}>
              Delete account…
            </button>
          ) : (
            <form onSubmit={deleteAccount} className="space-y-2" aria-label="Delete account">
              <p>
                This permanently deletes your account, documents and conversations. Type your email <strong>{user.email}</strong> to confirm.
              </p>
              <label htmlFor="delete-email" className="sr-only">
                Confirm email
              </label>
              <input id="delete-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="input" autoComplete="off" />
              {error && (
                <p role="alert" className="text-danger">
                  {error}
                </p>
              )}
              <div className="flex gap-2">
                <button type="submit" disabled={busy} className="btn-danger">
                  Delete my account
                </button>
                <button type="button" className="btn-quiet" onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

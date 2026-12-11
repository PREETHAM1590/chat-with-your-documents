'use client';
import Link from 'next/link';
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { UserDTO } from '@rag/shared';
import { api, ApiError } from '../lib/api';

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signup = mode === 'signup';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api<{ user: UserDTO }>(`/auth/${mode}`, { method: 'POST', json: { email, password } });
      window.location.assign('/documents');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4">
      <h1 className="text-xl font-semibold">{signup ? 'Create an account' : 'Sign in'}</h1>
      <p className="mt-1 text-sm text-muted">Chat With Your Documents. Answers come only from files you upload.</p>
      <form onSubmit={submit} className="mt-6 space-y-4">
        <div>
          <label htmlFor="email" className="mb-1 block text-sm font-medium">
            Email
          </label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="input" />
        </div>
        <div>
          <label htmlFor="password" className="mb-1 block text-sm font-medium">
            Password
          </label>
          <input
            id="password"
            type="password"
            autoComplete={signup ? 'new-password' : 'current-password'}
            required
            minLength={signup ? 8 : 1}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby={signup ? 'pw-hint' : undefined}
            className="input"
          />
          {signup && (
            <p id="pw-hint" className="mt-1 text-xs text-muted">
              At least 8 characters.
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy} className="btn w-full">
          {busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
        </button>
      </form>
      <p className="mt-4 text-sm text-muted">
        {signup ? 'Already have an account? ' : 'No account yet? '}
        <Link href={signup ? '/login' : '/signup'} className="link">
          {signup ? 'Sign in' : 'Create one'}
        </Link>
      </p>
    </main>
  );
}

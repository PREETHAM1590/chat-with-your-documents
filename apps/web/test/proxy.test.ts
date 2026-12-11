// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '../proxy';

describe('proxy (auth redirect)', () => {
  it('redirects to /login when there is no session cookie', () => {
    const res = proxy(new NextRequest('http://localhost:3000/documents'));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('http://localhost:3000/login');
  });
  it('lets the request through when a session cookie is present', () => {
    const res = proxy(new NextRequest('http://localhost:3000/chat', { headers: { cookie: 'session=abc' } }));
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });
});

import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

// Cookie presence only: it keeps signed-out visitors off the app pages. The API still verifies the
// session on every request, so a forged cookie shows an empty shell and then bounces to /login on 401.
export function proxy(req: NextRequest) {
  if (!req.cookies.has('session')) {
    return NextResponse.redirect(new URL('/login', req.url));
  }
  return NextResponse.next();
}

export const config = { matcher: ['/documents/:path*', '/chat/:path*', '/chat'] };

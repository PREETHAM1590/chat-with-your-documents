import type { UserDTO } from '@rag/shared';
import { query } from '../db/pool';

export type UserRow = { id: string; email: string; password_hash: string; created_at: Date };

export const toDTO = (r: UserRow): UserDTO => ({ id: r.id, email: r.email, createdAt: r.created_at.toISOString() });

/** Returns null if the email is already taken (unique violation). */
export async function createUser(email: string, passwordHash: string): Promise<UserRow | null> {
  try {
    const rows = await query<UserRow>(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, password_hash, created_at',
      [email, passwordHash],
    );
    return rows[0] ?? null;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return null;
    throw err;
  }
}

// Pre-auth lookup: there is no user yet, so no userId to scope by.
export async function findUserByEmail(email: string): Promise<UserRow | null> {
  const rows = await query<UserRow>(
    'SELECT id, email, password_hash, created_at FROM users WHERE email = $1',
    [email],
  );
  return rows[0] ?? null;
}

export async function findUserById(userId: string): Promise<UserRow | null> {
  const rows = await query<UserRow>(
    'SELECT id, email, password_hash, created_at FROM users WHERE id = $1',
    [userId],
  );
  return rows[0] ?? null;
}

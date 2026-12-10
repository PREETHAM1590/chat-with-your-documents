import bcrypt from 'bcryptjs';

const COST = 12;

export const hashPassword = (p: string): Promise<string> => bcrypt.hash(p, COST);
export const verifyPassword = (p: string, hash: string): Promise<boolean> => bcrypt.compare(p, hash);

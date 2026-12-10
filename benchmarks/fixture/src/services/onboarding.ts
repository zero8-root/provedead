import { persistUserRecord } from './user-store.js';

export async function onboardUser(email: string): Promise<{ ok: boolean; email: string }> {
  const createdUser = await persistUserRecord(email);
  return { ok: true, email: email.trim().toLowerCase() };
}

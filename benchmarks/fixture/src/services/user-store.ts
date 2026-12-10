export type UserRecord = {
  id: string;
  email: string;
  createdAt: number;
};

const users: UserRecord[] = [];

export async function persistUserRecord(email: string): Promise<UserRecord> {
  const record: UserRecord = {
    id: `usr_${users.length + 1}`,
    email: email.trim().toLowerCase(),
    createdAt: Date.now()
  };
  users.push(record);
  return record;
}

export function listUsers(): UserRecord[] {
  return [...users];
}

export function clearUsers(): void {
  users.length = 0;
}

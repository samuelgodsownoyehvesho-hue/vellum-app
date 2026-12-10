import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { storeAdmins, users } from './schema.ts';

export async function getOrCreateUser(uid: string, email: string, isAnonymous = false) {
  try {
    const result = await db
      .insert(users)
      .values({ uid, email, isAnonymous })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email, isAnonymous },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function isUserAdmin(uid: string): Promise<boolean> {
  if (!uid) return false;
  try {
    const rows = await db
      .select({ id: storeAdmins.id })
      .from(storeAdmins)
      .where(eq(storeAdmins.uid, uid))
      .limit(1);
    return rows.length > 0;
  } catch (error) {
    console.error('Database admin check failed:', error);
    return false;
  }
}

export async function promoteAdmin(uid: string, email: string) {
  try {
    const result = await db
      .insert(storeAdmins)
      .values({ uid, email })
      .onConflictDoUpdate({
        target: storeAdmins.uid,
        set: { email },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database admin promote failed:', error);
    throw new Error('Failed to update admin status.', { cause: error });
  }
}

// Server-side input schemas for every API route. Kept free of Next/alias imports so scripts/validation-check.mjs can load it.
import { z } from 'zod';

export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const password = z.string().min(10).max(128); // same length as PASSWORD_MIN in lib/password-rules.ts
const id = z.uuid();
const fullName = z.string().trim().min(1).max(100);
const role = z.enum(['cashier', 'inventory', 'accountant', 'manager', 'custom']);
// Keys are whitelisted against PERMISSIONS in the route; stale keys from older profiles must not block an edit.
const permissions = z.record(z.string().max(64), z.boolean()).refine((map) => Object.keys(map).length <= 100);

export const staffCreateSchema = z.strictObject({ full_name: fullName, email, password, role: role.optional(), permissions: permissions.optional() });
export const staffUpdateSchema = z.strictObject({ id, full_name: fullName.optional(), role: role.optional(), permissions: permissions.optional(), is_active: z.boolean().optional(), password: password.optional() });
export const staffDeleteSchema = z.strictObject({ id });

export const orgIdSchema = id;
export const orgPatchSchema = z.strictObject({
  orgId: id,
  action: z.enum(['activate', 'extend_trial', 'lifetime', 'suspend', 'set_days', 'update_notes', 'reset_password', 'update_email']),
  days: z.number().int().min(-3660).max(3660).optional(),
  mode: z.enum(['add', 'exact']).optional(),
  notes: z.string().max(2000).optional(),
  password: password.optional(),
  newEmail: email.optional(),
});

// Same-origin path only: blocks //host and /\host, and control characters (URL parsing drops tabs/newlines, so /\t/host becomes //host).
export const authCallbackSchema = z.object({ code: z.string().min(1).max(512), next: z.string().max(2048).regex(/^\/(?![/\\])[^\x00-\x1f\x7f]*$/).default('/dashboard') });

export const invalidInput = () => Response.json({ error: 'البيانات المرسلة غير صالحة' }, { status: 400 });

export async function parseJson<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T> | null> {
  const result = schema.safeParse(await request.json().catch(() => undefined));
  return result.success ? result.data : null;
}

// Self-check for API input schemas: node scripts/validation-check.mjs
import assert from 'node:assert/strict';
import { PASSWORD_MIN } from '../lib/password-rules.ts';
import { authCallbackSchema, orgPatchSchema, staffCreateSchema, staffDeleteSchema, staffUpdateSchema } from '../lib/validation.ts';

const ok = (schema, value) => schema.safeParse(value).success;
const id = '3f1c2b9e-8a7d-4c6b-9e5f-1a2b3c4d5e6f';
const staff = { full_name: 'Ali', email: '  Ali@Example.com ', password: 'secret1234', role: 'cashier', permissions: { pos: true } };

assert.equal(staffCreateSchema.parse(staff).email, 'ali@example.com');
assert.ok(!ok(staffCreateSchema, { ...staff, is_super_admin: true }), 'unknown field rejected');
assert.ok(!ok(staffCreateSchema, { ...staff, email: `${'a'.repeat(250)}@x.io` }), 'email > 254 rejected');
assert.ok(!ok(staffCreateSchema, { ...staff, email: 'not-an-email' }));
assert.ok(!ok(staffCreateSchema, { ...staff, password: 'short' }), 'short password rejected');
assert.ok(!ok(staffCreateSchema, { ...staff, password: 'x'.repeat(PASSWORD_MIN - 1) }) && ok(staffCreateSchema, { ...staff, password: 'x'.repeat(PASSWORD_MIN) }), 'same minimum as the pages');
assert.ok(!ok(staffCreateSchema, { ...staff, password: 'x'.repeat(129) }), 'password > 128 rejected');
assert.ok(ok(staffCreateSchema, { ...staff, password: 'x'.repeat(128) }));
assert.ok(!ok(staffCreateSchema, { ...staff, full_name: '   ' }));
assert.ok(!ok(staffCreateSchema, { ...staff, permissions: { pos: 'yes' } }));
assert.ok(!ok(staffCreateSchema, null));
for (const role of ['owner', 'admin', 'unknown', '', null]) {
  assert.ok(!ok(staffCreateSchema, { ...staff, role }));
  assert.ok(!ok(staffUpdateSchema, { id, role }));
}

assert.ok(ok(staffUpdateSchema, { id, is_active: false }));
assert.ok(!ok(staffUpdateSchema, { id: 'nope', is_active: false }));
assert.ok(!ok(staffUpdateSchema, { id, organization_id: id }), 'cannot move staff to another org');
assert.ok(ok(staffDeleteSchema, { id }));
assert.ok(!ok(staffDeleteSchema, { id, extra: 1 }));

assert.ok(ok(orgPatchSchema, { orgId: id, action: 'activate', days: 30, mode: 'add', notes: '' }));
assert.ok(!ok(orgPatchSchema, { orgId: id, action: 'drop_table' }));
assert.ok(!ok(orgPatchSchema, { orgId: id, action: 'activate', days: 1.5 }));
assert.ok(!ok(orgPatchSchema, { orgId: id, action: 'activate', days: 99999 }));
assert.ok(!ok(orgPatchSchema, { orgId: id, action: 'update_notes', notes: 'x'.repeat(2001) }));

assert.equal(authCallbackSchema.parse({ code: 'abc' }).next, '/dashboard');
assert.equal(authCallbackSchema.parse({ code: 'abc', next: '/reset-password' }).next, '/reset-password');
for (const next of ['//evil.com', '/\\evil.com', 'https://evil.com', 'evil.com', '/\t/evil.com', '/\n/evil.com', '/\r/evil.com']) assert.ok(!ok(authCallbackSchema, { code: 'abc', next }), next);
assert.ok(!ok(authCallbackSchema, {}));

console.log('validation-check: all passed');

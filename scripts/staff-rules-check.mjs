// Self-check for staff grant rules: node scripts/staff-rules-check.mjs
import assert from 'node:assert/strict';
import { canAssignRole, canManageTarget, grantsBeyondActor } from '../lib/staff-rules.ts';

const owner = { id: 'o', role: 'owner' };
const hr = { id: 'h', role: 'custom', is_active: true, permissions: { manage_users: true, pos_sell: true } };
const cashier = { id: 'c', role: 'cashier', permissions: { pos_sell: true } };

assert.equal(grantsBeyondActor(owner, { delete_records: true, manage_settings: true }), false);
assert.equal(grantsBeyondActor(hr, { pos_sell: true, manage_users: true, delete_records: false }), false, 'may grant what they hold');
assert.equal(grantsBeyondActor(hr, { pos_sell: true, delete_records: true }), true, 'may not grant what they lack');
assert.equal(grantsBeyondActor({ ...hr, is_active: false }, { pos_sell: true }), true, 'inactive actor holds nothing');
assert.equal(grantsBeyondActor({ id: 's', is_super_admin: true }, { manage_settings: true }), false);

assert.equal(canAssignRole(owner, 'manager'), true);
assert.equal(canAssignRole(hr, 'manager'), false);
assert.equal(canAssignRole(hr, 'cashier'), true);
assert.equal(canAssignRole(owner, 'owner'), false);
assert.equal(canManageTarget(hr, { id: 'm', role: 'manager' }), false);
assert.equal(canManageTarget(hr, cashier), true);
assert.equal(canManageTarget(hr, { id: 'a', role: 'admin' }), false, 'no touching admins');
assert.equal(canManageTarget(hr, { id: 'p', role: 'custom', permissions: { manage_users: true } }), false, 'no touching peer user managers');
assert.equal(canManageTarget(hr, hr), true, 'own row');
assert.equal(canManageTarget(owner, { id: 'a', role: 'admin' }), true);

assert.equal(canManageTarget(hr, { id: 'finance', permissions: { manage_finance: true } }), false);
assert.equal(canManageTarget(hr, owner), false);
assert.equal(canManageTarget({ ...owner, is_active: false }, cashier), false);
assert.equal(canManageTarget(null, cashier), false);
assert.equal(grantsBeyondActor({ ...owner, is_active: false }, { pos_sell: true }), true);

console.log('staff-rules-check: all passed');

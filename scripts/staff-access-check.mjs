import assert from 'node:assert/strict';
import { invoiceAccess, invalidInvoiceGrants, costConflict, effectivePermissions, canAccessRoute, firstAllowedRoute, hasPermission, PERMISSIONS, presetPermissions } from '../lib/staff-access.ts';

const actors = {
  owner: { role: 'owner' },
  manager: { role: 'manager', permissions: presetPermissions('manager') },
  cashier: { role: 'cashier', permissions: presetPermissions('cashier') },
  accountant: { role: 'accountant', permissions: presetPermissions('accountant') },
  inventory: { role: 'inventory', permissions: presetPermissions('inventory') },
  custom: { role: 'custom', permissions: presetPermissions('custom') },
  finance: { role: 'custom', permissions: { manage_finance: true } },
  reports: { role: 'custom', permissions: { view_reports: true } },
};
for (const actor of [actors.owner, { role: 'admin' }, { is_super_admin: true }]) {
  assert.equal(canAccessRoute(actor, '/dashboard/shift/'), false);
  assert.equal(canAccessRoute(actor, '/dashboard'), true);
}
for (const actor of [actors.cashier, actors.manager, actors.accountant, actors.inventory, actors.finance]) {
  assert.equal(canAccessRoute(actor, '/dashboard/shift'), true);
  assert.equal(canAccessRoute({ ...actor, is_active: false }, '/dashboard/shift'), false);
}
assert.equal(canAccessRoute(actors.custom, '/dashboard/shift'), false);
const sales = ['invoicing', 'sales', 'customers'];
const finance = ['accounts', 'closing', 'finance'];
const reports = ['reports', 'reports/accounting/profit', 'reports/inventory/valuation'];
const accounting = ['', 'sales', 'returns', 'purchases', ...finance, ...reports];
const management = [...accounting, 'debts', 'inventory', 'customers', 'invoicing', 'audit-log'];
const expected = {
  owner: [...management, 'settings', 'users', 'trash', 'import'],
  manager: management, cashier: sales, accountant: accounting,
  inventory: ['inventory', 'purchases'], custom: [], finance, reports: ['reports'],
};
for (const [name, actor] of Object.entries(actors)) {
  for (const route of [...expected.owner, 'account', 'admin', 'sales-extra']) {
    const path = route ? '/dashboard/' + route : '/dashboard';
    const allowed = route === 'account' || expected[name].includes(route);
    assert.equal(canAccessRoute(actor, path), allowed, name + ' ' + path);
    assert.equal(canAccessRoute({ ...actor, is_active: false }, path), false);
    assert.equal(canAccessRoute(null, path), false);
  }
  for (const permission of PERMISSIONS) {
    assert.equal(hasPermission({ ...actor, is_active: false }, permission), false);
  }
}
assert.equal(canAccessRoute(actors.finance, '/dashboard/debts'), false);
assert.equal(canAccessRoute({ role: 'custom', permissions: { manage_finance: true, view_sales: true, manage_customers: true } }, '/dashboard/debts'), true);
assert.equal(canAccessRoute({ role: 'custom', permissions: { manage_returns: true } }, '/dashboard/returns'), false);
assert.deepEqual(PERMISSIONS.filter(p => hasPermission(actors.cashier, p)), ['pos_sell', 'view_sales', 'manage_customers']);
assert.equal(firstAllowedRoute(actors.cashier), '/dashboard/invoicing');
assert.equal(firstAllowedRoute(actors.inventory), '/dashboard/inventory');
assert.equal(firstAllowedRoute(actors.finance), '/dashboard/accounts');
assert.equal(firstAllowedRoute(actors.custom), '/dashboard/account');
assert.equal(canAccessRoute(actors.cashier, '/dashboard/sales/invoices'), true);
assert.equal(canAccessRoute(actors.cashier, '/dashboard/settings/currencies'), false);
assert.equal(canAccessRoute({ is_super_admin: true }, '/dashboard/admin'), true);
assert.equal(canAccessRoute({ role: 'cashier', permissions: { view_dashboard_profits: 'false' } }, '/dashboard/'), false);
for (const view_cost_prices of [false, true]) {
  for (const manage_purchases of [false, true]) {
    for (const view_dashboard_profits of [false, true]) {
      const permissions = { view_cost_prices, manage_purchases, view_dashboard_profits, pos_sell: true, view_reports: true };
      const actor = { role: 'custom', permissions };
      assert.equal(costConflict(permissions), !view_cost_prices && (manage_purchases || view_dashboard_profits));
      assert.equal(canAccessRoute(actor, '/dashboard/purchases'), manage_purchases && view_cost_prices);
      assert.equal(canAccessRoute(actor, '/dashboard'), view_dashboard_profits && view_cost_prices);
      const next = effectivePermissions(permissions);
      assert.equal(costConflict(next), false);
      assert.equal(next.manage_purchases, manage_purchases && view_cost_prices);
      assert.equal(next.view_dashboard_profits, view_dashboard_profits && view_cost_prices);
      assert.ok(next.pos_sell && next.view_reports);
      assert.equal(permissions.manage_purchases, manage_purchases);
    }
  }
}
const base=presetPermissions('cashier')
assert.equal(invalidInvoiceGrants('cashier',{...base,edit_own_invoices:true}),false)
assert.equal(invalidInvoiceGrants('cashier',{...base,request_invoice_edit:true}),false)
assert.equal(invalidInvoiceGrants('cashier',{...base,edit_own_invoices:true,request_invoice_edit:true}),true)
assert.equal(invalidInvoiceGrants('cashier',{...base,edit_invoices:true}),true)
assert.equal(invalidInvoiceGrants('cashier',{...base,approve_invoice_edits:true}),true)
assert.equal(invalidInvoiceGrants('cashier',{...base,view_sales:false,edit_own_invoices:true}),true)
assert.equal(invalidInvoiceGrants('manager',presetPermissions('manager')),false)
assert.equal(hasPermission({role:'cashier',permissions:{...base,delete_records:true}},'edit_invoices'),false)
const access = (permissions, role = 'cashier') =>
  invoiceAccess({ id: 'staff', role, permissions: { ...base, ...permissions } }, 'staff');
const own = {user_id:'staff', status:'completed'};
assert.equal(access({delete_records:true}).full, false);
assert.equal(access({edit_invoices:true}).full, false);
assert.equal(access({edit_invoices:true}, 'manager').full, true);
assert.equal(access({edit_invoices:true, view_sales:false}, 'manager').full, false);
assert.equal(access({manage_finance:true}, 'accountant').full, false);
assert.equal(access({approve_invoice_edits:true}, 'manager').full, false);
assert.equal(access({approve_invoice_edits:true}, 'manager').review, true);
assert.equal(invoiceAccess({id:'owner', role:'owner'},'owner').full, true);
assert.equal(invoiceAccess({id:'other', role:'owner'},'owner').full, false);
assert.equal(invoiceAccess({id:'owner', role:'owner', is_active:false},'owner').full, false);
for (const grant of ['request_invoice_edit','edit_own_invoices']) {
  const mode = access({ [grant]:true });
  assert.equal(mode.canCorrect(own), true);
  assert.equal(mode.canCorrect({ ...own, user_id:'peer' }), false);
  assert.equal(mode.canCorrect({ ...own, status:'returned' }), false);
  assert.equal(mode.canCorrect({}), false);
  assert.equal(access({ [grant]:true, pos_sell:false }).canCorrect(own), false);
  assert.equal(access({ [grant]:true, view_sales:false }).canCorrect(own), false);
}
console.log('staff-access-check: all passed');

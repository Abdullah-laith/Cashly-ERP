// Role-based access check: owner / cashier / inventory keeper.
// Usage: node scripts/rbac-e2e.mjs   (needs `npm run dev` running)
// .env.local: TEST_EMAIL/TEST_PASSWORD (owner), optional CASHIER_EMAIL/CASHIER_PASSWORD,
// INVENTORY_EMAIL/INVENTORY_PASSWORD. Missing staff credentials = that role is skipped.
// Set RBAC_SELL=1 to let the cashier actually save a test invoice.
import fs from 'node:fs';
import { chromium } from 'playwright';

const env = { ...process.env };
for (const line of fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
  if (m && !env[m[1]]) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
}
const base = env.QA_BASE_URL || 'http://localhost:3000';
const results = [];
const check = (role, name, ok, detail = '') => { results.push({ role, name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} [${role}] ${name}${detail ? ` — ${detail}` : ''}`); };

const SIDEBAR = { dashboard: 'لوحة التحكم', users: 'المستخدمون', settings: 'الإعدادات', finance: 'المالية', reports: 'التقارير', inventory: 'المخزون والمنتجات' };

async function login(browser, email, password) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto(`${base}/login`, { waitUntil: 'networkidle', timeout: 120000 });
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.getByRole('button', { name: /دخول|login|sign in/i }).click();
  await page.waitForURL(url => url.pathname.startsWith('/dashboard'), { timeout: 90000, waitUntil: 'commit' })
    .catch(async error => { throw new Error(`login failed for ${email}: ${(await page.locator('[role=alert], .text-rose-300, .text-red-500').allInnerTexts()).join(' | ') || error.message}`); });
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  return page;
}
const sidebarHas = async (page, label) => (await page.locator('aside.sidebar-slot').getByText(label, { exact: true }).count()) > 0;
const denied = async (page, path) => {
  await page.goto(`${base}${path}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  return (await page.getByText('ليس لديك صلاحية للوصول لهذه الصفحة').count()) > 0 || !page.url().includes(path);
};
const optionCount = page => page.locator('select option').evaluateAll(opts => opts.filter(o => o.value).length);

async function owner(browser) {
  const page = await login(browser, env.TEST_EMAIL, env.TEST_PASSWORD);
  for (const label of Object.values(SIDEBAR)) check('owner', `sidebar shows ${label}`, await sidebarHas(page, label));
  for (const path of ['/dashboard', '/dashboard/users', '/dashboard/settings', '/dashboard/accounts', '/dashboard/reports']) check('owner', `can open ${path}`, !(await denied(page, path)));
  await page.goto(`${base}/dashboard/invoicing`, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(4000);
  check('owner', 'POS has warehouses', (await optionCount(page)) > 0);
}

async function cashier(browser) {
  const page = await login(browser, env.CASHIER_EMAIL, env.CASHIER_PASSWORD);
  check('cashier', 'lands on POS', page.url().includes('/dashboard/invoicing'), page.url());
  await page.waitForTimeout(4000);
  check('cashier', 'POS has warehouses', (await optionCount(page)) > 0);
  const cards = await page.locator('button:has-text("د.ع"), button:has-text("$")').count();
  check('cashier', 'POS shows products', cards > 0, `${cards} product buttons`);
  for (const key of ['dashboard', 'users', 'settings', 'finance', 'reports']) check('cashier', `sidebar hides ${SIDEBAR[key]}`, !(await sidebarHas(page, SIDEBAR[key])));
  for (const path of ['/dashboard/users', '/dashboard/settings', '/dashboard/accounts']) check('cashier', `blocked from ${path}`, await denied(page, path));
  await page.goto(`${base}/dashboard/sales`, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(4000);
  check('cashier', 'sales log hides cost/profit', (await page.getByText(/صافي الربح|إجمالي الأرباح|^التكلفة$/).count()) === 0);
  if (env.RBAC_SELL === '1') {
    await page.goto(`${base}/dashboard/invoicing`, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(4000);
    await page.locator('button:has-text("د.ع"), button:has-text("$")').first().click();
    await page.getByRole('button', { name: /حفظ|إتمام|دفع/ }).last().click();
    await page.waitForTimeout(4000);
    check('cashier', 'sale saved', (await page.getByText(/تم حفظ|تم إنشاء|بنجاح/).count()) > 0);
  }
}

async function inventory(browser) {
  const page = await login(browser, env.INVENTORY_EMAIL, env.INVENTORY_PASSWORD);
  check('inventory', 'lands on inventory', page.url().includes('/dashboard/inventory'), page.url());
  await page.waitForTimeout(4000);
  check('inventory', 'sees products', (await page.locator('table tbody tr').count()) > 0);
  for (const key of ['dashboard', 'users', 'settings', 'finance', 'reports']) check('inventory', `sidebar hides ${SIDEBAR[key]}`, !(await sidebarHas(page, SIDEBAR[key])));
  for (const path of ['/dashboard/users', '/dashboard/settings', '/dashboard/accounts', '/dashboard/reports']) check('inventory', `blocked from ${path}`, await denied(page, path));
}

const browser = await chromium.launch({ headless: true });
try {
  await owner(browser);
  if (env.CASHIER_EMAIL) await cashier(browser); else console.log('SKIP cashier (CASHIER_EMAIL not set)');
  if (env.INVENTORY_EMAIL) await inventory(browser); else console.log('SKIP inventory (INVENTORY_EMAIL not set)');
} finally { await browser.close(); }
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);

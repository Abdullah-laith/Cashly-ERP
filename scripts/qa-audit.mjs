import fs from 'node:fs';
import { chromium } from 'playwright';

const ROOT = new URL('..', import.meta.url);
const env = {};
// .env.qa (isolated QA accounts, ignored) wins over .env.local, so the audit never signs in as a real store by default.
for (const file of ['.env.local', '.env.qa']) {
  const url = new URL(file, ROOT);
  if (!fs.existsSync(url)) continue;
  for (const line of fs.readFileSync(url, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (match) env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}
// Shell env wins over both files.
for (const key of ['TEST_EMAIL', 'TEST_PASSWORD', 'QA_BASE_URL', 'CASHIER_EMAIL', 'CASHIER_PASSWORD', 'STOREKEEPER_EMAIL', 'STOREKEEPER_PASSWORD']) if (process.env[key]) env[key] = process.env[key];
const baseUrl = env.QA_BASE_URL || 'http://localhost:3000';
const reportPath = new URL('qa-report.json', ROOT);
const issues = [];
const visited = [];
const smoke = [];
let currentPage = '(startup)';
const add = (type, message, extra = {}) => {
  const key = `${currentPage}|${type}|${message}`;
  if (!issues.some((item) => item.key === key)) issues.push({ key, page: currentPage, type, message, ...extra });
};

if (!env.TEST_EMAIL || !env.TEST_PASSWORD) throw new Error('TEST_EMAIL / TEST_PASSWORD missing from .env.qa / .env.local');

async function main() {
  const browser = await chromium.launch({ headless: false, slowMo: 150 });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const responseBody = async (response) => {
    try { return (await response.text()).slice(0, 500); } catch { return ''; }
  };

  const watch = (target) => {
    target.on('pageerror', (error) => add('pageerror', String(error.message || error).slice(0, 500)));
    target.on('console', (message) => {
      if (message.type() === 'error') add('console.error', message.text().slice(0, 500));
    });
    target.on('requestfailed', (request) => {
      const failure = request.failure()?.errorText || '';
      if (!failure.includes('ERR_ABORTED')) add('network.failed', `${request.method()} ${request.url()} - ${failure}`);
    });
    target.on('response', async (response) => {
      if (response.status() < 400) return;
      const url = response.url();
      const isSupabase = url.includes('supabase');
      const isApp = url.startsWith(baseUrl) && !/\/(favicon|_next\/static)/.test(url);
      if (isSupabase || isApp) add(isSupabase ? 'supabase.error' : 'http.error', `${response.status()} ${response.request().method()} ${url}`, { response: await responseBody(response) });
    });
  };
  const login = async (target, email, password) => {
    await target.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await target.fill('input[type="email"]', email);
    await target.fill('input[type="password"]', password);
    await target.getByRole('button', { name: /دخول|login|sign in/i }).click();
    await target.waitForURL((url) => url.pathname.startsWith('/dashboard'), { timeout: 45000, waitUntil: 'commit' });
  };
  watch(page);

  try {
    currentPage = '/login';
    await login(page, env.TEST_EMAIL, env.TEST_PASSWORD);
  } catch (error) {
    add('login.failed', String(error.message || error).split('\n')[0]);
    await finish(browser);
    return;
  }

  const expandSidebar = async () => {
    const buttons = page.locator('nav button').filter({ hasNotText: /تسجيل الخروج/ });
    for (let index = 0, count = await buttons.count(); index < count; index += 1) await buttons.nth(index).click().catch(() => {});
  };
  const sidebarHrefs = () => page.locator('nav a[href^="/"]').evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute('href')?.split('?')[0]).filter(Boolean));
  const linksFromSidebar = async () => {
    await page.locator('nav a[href^="/dashboard"]').first().waitFor({ timeout: 60000 });
    // Group buttons toggle, so union the links seen before and after clicking them all.
    const before = await sidebarHrefs();
    await expandSidebar();
    return [...new Set([...before, ...(await sidebarHrefs())])];
  };
  const navigate = async (href) => {
    currentPage = href;
    await page.goto(`${baseUrl}${href}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(500);
  };

  const links = await linksFromSidebar();
  if (!links.includes('/dashboard')) links.unshift('/dashboard');
  for (const href of links) {
    try {
      await navigate(href);
      const text = (await page.locator('body').innerText()).trim();
      if (page.url().includes('/login')) add('page.redirected', 'Redirected to /login');
      if (/This page could not be found|404/i.test(text)) add('page.404', 'Page shows 404');
      if (text.length < 5) add('page.empty', 'Page is blank');
      if (/قيد التطوير/.test(text)) add('page.stub', 'Page is a placeholder (قيد التطوير)');
      visited.push({ href, url: page.url(), ok: true });
    } catch (error) {
      add('page.load', String(error.message || error).split('\n')[0]);
      visited.push({ href, url: page.url(), ok: false });
    }
  }

  const step = async (name, fn) => {
    currentPage = `smoke:${name}`;
    try { await fn(); smoke.push({ name, ok: true }); }
    catch (error) { const note = String(error.message || error).split('\n')[0]; smoke.push({ name, ok: false, note }); add('smoke.failed', note); }
  };
  const saveCustomerForm = async (name) => {
    const form = page.locator('form');
    await form.getByPlaceholder('مثال: أحمد محمد', { exact: true }).fill(name);
    await form.getByPlaceholder('07xxxxxxxxx', { exact: true }).fill('07700000000');
    await form.getByRole('button', { name: 'حفظ العميل', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/dashboard/customers', { timeout: 30000, waitUntil: 'commit' });
  };
  const deleteRow = async (value) => {
    const row = page.locator('tr', { hasText: value }).first();
    if (!(await row.count())) throw new Error(`Created record "${value}" not visible`);
    const deleteButton = row.locator('button').filter({ hasText: /حذف|delete/i }).or(row.locator('button:has(svg.lucide-trash-2), button:has(svg.lucide-trash)')).first();
    if (!(await deleteButton.count())) throw new Error('Delete button not found');
    const nativeConfirmation = page.waitForEvent('dialog', { timeout: 3000 })
      .then((dialog) => dialog.accept())
      .catch(() => {});
    await deleteButton.click();
    await nativeConfirmation;
    const confirmationDialog = page.getByRole('dialog');
    if (await confirmationDialog.count()) {
      await confirmationDialog.getByRole('button', { name: /تأكيد|حذف|confirm|delete/i }).last().click();
    }
    await page.locator('tr', { hasText: value }).first().waitFor({ state: 'detached', timeout: 15000 })
      .catch(() => { throw new Error(`Record "${value}" remains after delete`); });
  };

  const stamp = Date.now();
  await step('product add and delete', async () => {
    const productName = `QA-Product-${stamp}`;
    await navigate('/dashboard/inventory/products');
    await page.getByRole('button', { name: 'إضافة منتج', exact: true }).click();
    const form = page.locator('form');
    await form.getByLabel(/اسم المنتج/).fill(productName);
    await form.getByLabel(/سعر التكلفة/).fill('1000');
    await form.getByLabel(/سعر البيع/).fill('1500');
    await form.getByLabel(/الكمية في المخزن/).fill('1');
    const warehouse = form.getByLabel(/^المخزن/);
    if (!(await warehouse.inputValue())) await warehouse.selectOption({ index: 1 });
    await form.getByRole('button', { name: 'حفظ المنتج', exact: true }).click();
    await page.locator('tr', { hasText: productName }).first().waitFor({ state: 'visible', timeout: 15000 });
    await deleteRow(productName);
  });
  await step('customer add and verify', async () => {
    const customerName = `QA-Customer-${stamp}`;
    await navigate('/dashboard/customers');
    await page.getByRole('button', { name: 'إضافة عميل جديد', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/dashboard/customers/new', { timeout: 30000, waitUntil: 'commit' });
    await saveCustomerForm(customerName);
    const row = page.locator('tr', { hasText: customerName }).first();
    try {
      await row.waitFor({ state: 'visible', timeout: 10000 });
    } catch {
      const search = page.getByPlaceholder('بحث بالاسم أو الهاتف...');
      await search.fill(customerName);
      await row.waitFor({ state: 'visible', timeout: 10000 });
    }
    if (!(await row.getByText('07700000000', { exact: true }).count())) throw new Error(`Created customer "${customerName}" has no matching phone`);
    await deleteRow(customerName);
  });
  let saleNumber = '';
  await step('complete sales invoice', async () => {
    await navigate('/dashboard/invoicing');
    const product = page.locator('button').filter({ hasText: /المتوفر:/ }).filter({ hasNotText: /نافد/ }).first();
    if (!(await product.count())) throw new Error('No in-stock product card found');
    await product.click();
    await page.getByRole('button', { name: 'إتمام البيع', exact: true }).click();
    await page.getByText(/تم إتمام البيع|تم حفظ البيع|فشل حفظ الفاتورة/).first().waitFor({ state: 'visible', timeout: 15000 });
    if (await page.getByText(/فشل حفظ الفاتورة/).count()) throw new Error('Invoice save reported failure');
    saleNumber = (await page.getByText('رقم الفاتورة:').locator('strong').innerText()).trim();
  });
  // Returning the sale also puts its stock back, so repeated runs keep the QA store stable.
  await step('return the sale', async () => {
    if (!saleNumber) throw new Error('No invoice number from the sale step');
    await navigate('/dashboard/sales');
    await page.getByPlaceholder('بحث برقم الفاتورة أو العميل أو الهاتف...').fill(saleNumber);
    const row = page.locator('tr', { hasText: saleNumber }).first();
    await row.waitFor({ state: 'visible', timeout: 15000 });
    await row.getByRole('button', { name: 'المزيد' }).click();
    await page.getByRole('menuitem', { name: 'إرجاع الفاتورة' }).click();
    await page.getByRole('button', { name: 'تأكيد الإرجاع' }).click();
    await page.getByText(/تم إرجاع الطلب|تم تسجيل الطلب الراجع|تم الإرجاع الجزئي|فشل إرجاع الفاتورة/).first().waitFor({ state: 'visible', timeout: 15000 });
    if (await page.getByText(/فشل إرجاع الفاتورة/).count()) throw new Error('Return reported failure');
    await navigate('/dashboard/returns');
    await page.getByPlaceholder('بحث بالاسم أو الهاتف أو رقم الفاتورة').fill(saleNumber);
    await page.locator('tr', { hasText: saleNumber }).first().waitFor({ state: 'visible', timeout: 15000 })
      .catch(() => { throw new Error(`Returned invoice ${saleNumber} not on the returns page`); });
  });
  await step('expense add and delete', async () => {
    const note = `QA-Expense-${stamp}`;
    await navigate('/dashboard/finance/expenses');
    await page.getByRole('button', { name: 'تسجيل مصروف' }).click();
    await page.getByPlaceholder('مثال: ١٥٠٬٠٠٠').fill('1000');
    await page.getByPlaceholder('اكتب تفاصيل الحركة...').fill(note);
    await page.getByRole('button', { name: 'حفظ المصروف' }).click();
    await page.locator('tr', { hasText: note }).first().waitFor({ state: 'visible', timeout: 15000 });
    await deleteRow(note);
  });
  // Signs a staff account in on its own context: allowed routes must be in the sidebar and open,
  // blocked ones must be absent from the sidebar and refused when opened directly.
  const staffCheck = async (who, email, password, { allowed, blocked, extra }) => {
    const staffContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const staff = await staffContext.newPage();
    watch(staff);
    const opens = async (href) => {
      await staff.goto(`${baseUrl}${href}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await staff.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
      return new URL(staff.url()).pathname.startsWith(href) && !/ليس لديك صلاحية|غير مصرح/.test(await staff.locator('body').innerText());
    };
    try {
      await login(staff, email, password);
      await staff.locator('nav a[href^="/dashboard"]').first().waitFor({ timeout: 60000 });
      const hrefs = () => staff.locator('nav a[href^="/"]').evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute('href')?.split('?')[0]));
      const before = await hrefs();
      const toggles = staff.locator('nav button').filter({ hasNotText: /تسجيل الخروج/ });
      for (let index = 0, count = await toggles.count(); index < count; index += 1) await toggles.nth(index).click().catch(() => {});
      const links = new Set([...before, ...(await hrefs())]);
      const missing = allowed.filter((href) => !links.has(href));
      if (missing.length) throw new Error(`${who} sidebar is missing ${missing.join(', ')}`);
      const leaked = blocked.filter((href) => links.has(href));
      if (leaked.length) throw new Error(`${who} sidebar shows ${leaked.join(', ')}`);
      for (const href of allowed) if (!(await opens(href))) throw new Error(`${who} cannot open ${href}`);
      for (const href of blocked) if (await opens(href)) throw new Error(`${who} can open ${href}`);
      if (extra) await extra(staff, opens);
    } finally { await staffContext.close(); }
  };
  if (env.CASHIER_EMAIL && env.CASHIER_PASSWORD) await step('cashier permissions', () => staffCheck('Cashier', env.CASHIER_EMAIL, env.CASHIER_PASSWORD, {
    allowed: ['/dashboard/invoicing', '/dashboard/sales', '/dashboard/customers'],
    blocked: ['/dashboard/reports', '/dashboard/inventory', '/dashboard/purchases', '/dashboard/finance/expenses', '/dashboard/users', '/dashboard/settings'],
  }));
  if (env.STOREKEEPER_EMAIL && env.STOREKEEPER_PASSWORD) await step('storekeeper permissions', () => staffCheck('Storekeeper', env.STOREKEEPER_EMAIL, env.STOREKEEPER_PASSWORD, {
    allowed: ['/dashboard/inventory', '/dashboard/purchases'],
    blocked: ['/dashboard/invoicing', '/dashboard/sales', '/dashboard/customers', '/dashboard/reports', '/dashboard/finance/expenses', '/dashboard/users', '/dashboard/settings'],
    // The inventory preset includes view_cost_prices.
    extra: async (staff, opens) => {
      if (!(await opens('/dashboard/inventory/products'))) throw new Error('Storekeeper cannot open products');
      await staff.getByRole('columnheader', { name: 'التكلفة', exact: true }).waitFor({ timeout: 15000 })
        .catch(() => { throw new Error('Storekeeper does not see the cost column'); });
    },
  }));

  await finish(browser);
}

async function finish(browser) {
  await browser.close();
  const cleanIssues = issues.map(({ key, ...item }) => item);
  fs.writeFileSync(reportPath, JSON.stringify({ date: new Date().toISOString(), pagesVisited: visited, smoke, issueCount: cleanIssues.length, issues: cleanIssues }, null, 2));
  console.log(`QA complete: ${cleanIssues.length} issue(s); report written to ${reportPath.pathname}`);
  process.exitCode = cleanIssues.length ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});

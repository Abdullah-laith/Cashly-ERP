'use client';

import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { MessageCircle, Plus, Trash2 } from 'lucide-react';
import { logTransaction } from '@/lib/ledger';
import { useToast } from '@/components/ui/toast-provider';
import { useOrganization } from '@/components/organization-provider';

export default function AccountsPage() {
  useCurrencySubscription();
  const { showToast } = useToast();
  const { organizationId } = useOrganization();
  const [activeTab, setActiveTab] = useState<'debts' | 'expenses'>('debts');
  const [debts, setDebts] = useState<any[]>([]);
  const [expenses, setExpenses] = useState<any[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [newExpense, setNewExpense] = useState({ title: '', amount: 0, date: '' });

  useEffect(() => {
    setNewExpense(prev => ({ ...prev, date: new Date().toISOString().split('T')[0] }));
    fetchData();
  }, [organizationId]);

  const fetchData = async () => {
    let debtQuery = supabase.from('invoices').select('*').is('deleted_at', null).neq('status', 'returned').gt('remaining_debt', 0);
    let expenseQuery = supabase.from('expenses').select('*').order('created_at', { ascending: false });
    if (organizationId) {
      debtQuery = debtQuery.eq('organization_id', organizationId);
      expenseQuery = expenseQuery.eq('organization_id', organizationId);
    }
    const [{ data: d, error: debtError }, { data: e, error: expenseError }] = await Promise.all([debtQuery, expenseQuery]);
    if (debtError) showToast(`تعذر تحميل الديون: ${debtError.message}`);
    if (expenseError) showToast(`تعذر تحميل المصروفات: ${expenseError.message}`);
    setDebts(d || []);
    setExpenses(e || []);
  };

  const addExpense = async () => {
    if (!newExpense.title.trim() || !newExpense.amount) return showToast('يرجى ملء البيانات');

    const payload: Record<string, unknown> = {
      title: newExpense.title.trim(),
      amount: newExpense.amount,
      created_at: `${newExpense.date}T00:00:00+03:00`,
    };
    if (organizationId) payload.organization_id = organizationId;
    const { data, error } = await supabase.from('expenses').insert(payload).select().single();

    if (error || !data) return showToast(`تعذر حفظ المصروف في قاعدة البيانات: ${error?.message || 'لم تُرجع قاعدة البيانات السجل المحفوظ'}`);

    await logTransaction('EXPENSE', data.id, newExpense.amount, `مصروف: ${newExpense.title}`);
    setNewExpense({ title: '', amount: 0, date: new Date().toISOString().split('T')[0] });
    showToast('تم تسجيل المصروف بنجاح');
    fetchData();
  };

  const settleDebt = async (id: string, current: number) => {
    const amount = prompt('أدخل المبلغ المسدد:');
    if (!amount || isNaN(Number(amount))) return;
    const val = Number(amount);
    await supabase.from('invoices').update({ remaining_debt: current - val }).eq('id', id);
    await logTransaction('DEBT_SETTLEMENT', id, val, `تسديد دين - فاتورة ${id.substring(0,8)}`);
    showToast('تم تسديد الدين بنجاح');
    fetchData();
  };

  return (
    <div className="p-8 space-y-6 bg-[#0B1120] min-h-screen text-slate-100">
      <div className="flex bg-[#111C2E] p-1 rounded-xl border border-[#263752]/80 w-fit">
        <button className={`px-6 py-2 rounded-lg transition-all ${activeTab === 'debts' ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md' : 'text-slate-500'}`} onClick={() => setActiveTab('debts')}>سجل الديون</button>
        <button className={`px-6 py-2 rounded-lg transition-all ${activeTab === 'expenses' ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md' : 'text-slate-500'}`} onClick={() => setActiveTab('expenses')}>المصاريف التشغيلية</button>
      </div>

      {activeTab === 'debts' ? (
        <div className="space-y-6">
          <Card className="w-full max-w-xl border-[#263752]/80 bg-[#111C2E]"><CardHeader className="pb-2"><CardTitle className="text-sm text-slate-300">إجمالي الديون لنا</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold text-[#FF6B5B]">{debts.reduce((s,d) => s + d.remaining_debt, 0).toLocaleString('en-US')} {currencySymbol()}</p></CardContent></Card>
          <Input className="bg-[#111C2E] border-[#263752]/80 max-w-sm" placeholder="بحث بالاسم أو الهاتف..." onChange={e => setSearchTerm(e.target.value)} />
          <Table className="bg-[#111C2E] border border-[#263752]/80 rounded-xl">
            <TableHeader><TableRow className="border-[#263752]/80 hover:bg-transparent"><TableHead>الزبون</TableHead><TableHead>المتبقي</TableHead><TableHead className="text-center">إجراءات</TableHead></TableRow></TableHeader>
            <TableBody>
              {debts.filter(d => d.customer_name.includes(searchTerm)).map(d => (
                <TableRow key={d.id} className="border-[#263752]/80 hover:bg-[#18263D]">
                  <TableCell>{d.customer_name}<br/><span className="text-xs text-slate-500">{d.customer_phone}</span></TableCell>
                  <TableCell className="font-bold text-[#FF6B5B]">{d.remaining_debt.toLocaleString('en-US')} {currencySymbol()}</TableCell>
                  <TableCell className="flex justify-center gap-2">
                    <Button size="sm" variant="secondary" onClick={() => settleDebt(d.id, d.remaining_debt)}>تسديد</Button>
                    <Button size="sm" variant="outline" className="text-green-500" onClick={() => window.open(`https://wa.me/${d.customer_phone.replace(/[^0-9]/g, '')}?text=${encodeURIComponent(`أهلاً ${d.customer_name}، المتبقي بذمتك ${d.remaining_debt.toLocaleString('en-US')} ${currencySymbol()}.`)}`)}><MessageCircle className="w-4 h-4"/></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div className="space-y-6">
          <Card className="bg-[#111C2E] border-[#263752]/80 w-fit"><CardHeader className="pb-2"><CardTitle className="text-sm text-slate-500">إجمالي المصاريف</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold text-[#EF4444]">{expenses.reduce((s,e) => s + Number(e.amount), 0).toLocaleString('en-US')} {currencySymbol()}</p></CardContent></Card>
          <Card className="bg-[#111C2E] border-[#263752]/80 p-6 space-y-4">
            <div className="flex gap-2">
              <Input placeholder="عنوان المصروف" value={newExpense.title} onChange={e => setNewExpense({...newExpense, title: e.target.value})} />
              <CurrencyInput placeholder={"المبلغ (د.ع)".replaceAll('د.ع', currencySymbol())} value={newExpense.amount ? String(newExpense.amount) : ''} onValueChange={value => setNewExpense({...newExpense, amount: Number(value) || 0})} />
              <Input type="date" value={newExpense.date} onChange={e => setNewExpense({...newExpense, date: e.target.value})} className="w-40" />
              <Button onClick={addExpense} className="bg-blue-600"><Plus className="w-4 h-4 mr-2"/> تسجيل</Button>
            </div>
          </Card>
          <Table className="bg-[#111C2E] border border-[#263752]/80 rounded-xl">
            <TableHeader><TableRow className="border-[#263752]/80"><TableHead>العنوان</TableHead><TableHead>التاريخ</TableHead><TableHead>المبلغ</TableHead><TableHead>إجراءات</TableHead></TableRow></TableHeader>
            <TableBody>
              {expenses.map(e => (
                <TableRow key={e.id} className="border-[#263752]/80">
                  <TableCell>{e.title}</TableCell>
                  <TableCell>{new Date(e.created_at).toLocaleDateString('ar-IQ')}</TableCell>
                  <TableCell className="font-bold">{Number(e.amount).toLocaleString('en-US')} {currencySymbol()}</TableCell>
                  <TableCell><Button variant="ghost" className="text-red-500" onClick={() => supabase.from('expenses').delete().eq('id', e.id).then(() => {fetchData(); showToast('تم الحذف');})}><Trash2 className="w-4 h-4"/></Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

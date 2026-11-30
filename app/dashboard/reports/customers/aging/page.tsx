import { redirect } from 'next/navigation';

export default function DebtAgingReportRedirect() {
  redirect('/dashboard/reports?tab=debts');
}

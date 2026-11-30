import { redirect } from 'next/navigation';

export default function ProfitReportRedirect() {
  redirect('/dashboard/reports?tab=profit');
}

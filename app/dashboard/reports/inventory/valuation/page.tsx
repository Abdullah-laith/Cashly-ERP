import { redirect } from 'next/navigation';

export default function InventoryValuationReportRedirect() {
  redirect('/dashboard/reports?tab=inventory');
}

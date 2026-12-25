import { redirect } from 'next/navigation';

export default function NewVoucherPage() { redirect('/dashboard/accounts?action=new-receipt'); }

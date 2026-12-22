import { useEffect, useState } from 'react';
import { localDataClient } from './uiBridge';

export default function AnalyticsTab() {
  const [stats, setStats] = useState({ todayVolume: 0, pendingInvoices: 0 });

  useEffect(() => {
    let active = true;
    (async () => {
      const { data } = await localDataClient.from('invoices').select('*');
      if (!active || !Array.isArray(data)) return;
      const todayKey = new Date().toISOString().slice(0, 10);
      let todayVolume = 0;
      let pendingInvoices = 0;
      data.forEach((inv) => {
        const status = String(inv.status || '').toLowerCase();
        if (status === 'pending' || status === 'unpaid') {
          pendingInvoices += 1;
        }
        const invDate = String(inv.created_at || '').slice(0, 10);
        if (invDate === todayKey && (status === 'paid' || status === 'completed')) {
          todayVolume += Number(inv.amount) || 0;
        }
      });
      setStats({ todayVolume, pendingInvoices });
    })();
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="max-w-4xl">
      <h2 className="text-2xl font-bold text-white mb-6">Payments Analytics</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 mb-8">
        <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-6">
          <p className="text-sm text-slate-400 font-medium mb-2">Today&apos;s Volume</p>
          <p className="text-3xl font-bold text-white">৳ {stats.todayVolume.toLocaleString()}</p>
        </div>
        <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-6">
          <p className="text-sm text-slate-400 font-medium mb-2">Pending Invoices</p>
          <p className="text-3xl font-bold text-white">{stats.pendingInvoices}</p>
        </div>
      </div>
    </div>
  );
}

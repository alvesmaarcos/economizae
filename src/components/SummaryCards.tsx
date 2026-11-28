'use client';

import { MonthlySummary } from '@/types/finance';
import { formatBRL, formatDateBR } from '@/lib/finance-calculations';

interface SummaryCardsProps {
  summary: MonthlySummary;
  balanceDate: string | null;
  onEditBalance: () => void;
  onSelectIncome: () => void;
  onSelectPaid: () => void;
  onSelectBills: () => void;
}

export default function SummaryCards({
  summary,
  balanceDate,
  onEditBalance,
  onSelectIncome,
  onSelectPaid,
  onSelectBills
}: SummaryCardsProps) {
  const billWarnings = [
    summary.overdueBillsCount > 0 && `${summary.overdueBillsCount} em atraso`,
    summary.dueTodayCount > 0 && `${summary.dueTodayCount} com vencimento hoje`
  ].filter(Boolean).join(' · ');
  const metrics = [
    {
      label: 'Entradas',
      amount: summary.incomeTotal,
      detail: `${formatBRL(summary.incomeReceived)} recebido`,
      onSelect: onSelectIncome
    },
    {
      label: 'Saídas pagas',
      amount: summary.expensePaid,
      detail: `${summary.expensePaidCount} ${summary.expensePaidCount === 1 ? 'lançamento' : 'lançamentos'}`,
      onSelect: onSelectPaid
    },
    {
      label: 'A pagar',
      amount: summary.billsToPayTotal,
      detail: billWarnings || `${summary.billsToPayCount} em aberto`,
      onSelect: onSelectBills
    }
  ];

  return (
    <section className="overview" aria-label="Resumo financeiro">
      <div className="overview-balance">
        <div>
          <div className="balance-label">Saldo real em caixa</div>
          <div className="balance-amount">{balanceDate ? formatBRL(summary.currentBalance) : '—'}</div>
          {balanceDate && <div className="balance-date">Até {formatDateBR(balanceDate)}</div>}
        </div>
        <button type="button" className="app-icon-button balance-edit" onClick={onEditBalance}
          aria-label="Editar saldo real" title="Editar saldo real">
          <i className="pi pi-pencil" aria-hidden="true" />
        </button>
        <div className="balance-projection">
          <span>Previsto no fim do mês</span>
          <strong>{balanceDate ? formatBRL(summary.projectedBalance) : '—'}</strong>
        </div>
      </div>
      <div className="overview-metrics">
        {metrics.map((metric) => (
          <button type="button" key={metric.label} className="overview-metric" onClick={metric.onSelect}>
            <span className="metric-label">{metric.label}</span>
            <strong>{balanceDate ? formatBRL(metric.amount) : '—'}</strong>
            {balanceDate && (
              <span className={metric.label === 'A pagar' && billWarnings ? 'metric-warning' : 'metric-detail'}>
                {metric.detail}
              </span>
            )}
            <i className="pi pi-chevron-right" aria-hidden="true" />
          </button>
        ))}
      </div>
    </section>
  );
}

'use client';

import React from 'react';
import { Chart } from 'primereact/chart';
import { ProgressBar } from 'primereact/progressbar';
import {
  Category,
  MonthlySummary,
  Transaction
} from '@/types/finance';
import {
  calculateCategoryBreakdown,
  formatBRL
} from '@/lib/finance-calculations';

interface CategoryChartsProps {
  transactions: Transaction[];
  categories: Category[];
  summary: MonthlySummary;
  darkMode: boolean;
  hasInvoicePayments: boolean;
}

export default function CategoryCharts({
  transactions,
  categories,
  summary,
  darkMode,
  hasInvoicePayments
}: CategoryChartsProps) {
  const expenseBreakdown = React.useMemo(
    () => calculateCategoryBreakdown(transactions, categories, 'expense'),
    [transactions, categories]
  );

  const textColor = darkMode ? '#E5E7EB' : '#334155';
  const gridColor = darkMode ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';

  const doughnutData = React.useMemo(() => {
    return {
      labels: expenseBreakdown.map((item) => item.categoryName),
      datasets: [
        {
          data: expenseBreakdown.map((item) => item.totalAmount),
          backgroundColor: expenseBreakdown.map((item) => item.color),
          hoverOffset: 6,
          borderWidth: 2,
          borderColor: darkMode ? '#192720' : '#FFFFFF'
        }
      ]
    };
  }, [expenseBreakdown, darkMode]);

  const doughnutOptions = React.useMemo(() => {
    return {
      cutout: '65%',
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }
      }
    };
  }, []);

  const barData = React.useMemo(() => {
    return {
      labels: [
        'Recebido',
        'A receber',
        'Pago',
        'A pagar'
      ],
      datasets: [
        {
          label: 'Valores no Mês (R$)',
          backgroundColor: ['#3f765d', '#80ab91', '#47646b', '#b48444'],
          borderRadius: 3,
          data: [
            summary.incomeReceived,
            summary.incomePending,
            summary.expensePaid,
            summary.billsToPayTotal
          ]
        }
      ]
    };
  }, [summary]);

  const barOptions = React.useMemo(() => {
    return {
      maintainAspectRatio: false,
      indexAxis: 'y' as const,
      plugins: {
        legend: {
          display: false
        }
      },
      scales: {
        x: {
          ticks: {
            color: textColor,
            maxTicksLimit: 5
          },
          grid: {
            color: gridColor
          }
        },
        y: {
          ticks: {
            color: textColor
          },
          grid: {
            display: false
          }
        }
      }
    };
  }, [textColor, gridColor]);

  return (
    <div className="analysis-grid">
      <section className="ledger-panel" aria-labelledby="category-chart-title">
        <div className="ledger-heading ledger-section-heading">
          <h2 id="category-chart-title">Despesas por categoria</h2>
        </div>
        {expenseBreakdown.length === 0 ? (
          <p className="empty-state">Nenhuma despesa neste mês.</p>
        ) : (
          <div className="analysis-content">
            <Chart type="doughnut" data={doughnutData} options={doughnutOptions}
              className="category-chart" aria-hidden="true" />
            <ul className="category-breakdown">
              {expenseBreakdown.map((item) => (
                <li key={item.categoryId}>
                  <div className="category-breakdown-value">
                    <span><i style={{ background: item.color }} aria-hidden="true" />{item.categoryName}</span>
                    <strong>{formatBRL(item.totalAmount)}</strong>
                  </div>
                  <ProgressBar value={item.percentage} showValue={false} color={item.color}
                    aria-label={`Parcela das despesas em ${item.categoryName}`} className="invoice-progress" />
                  {!hasInvoicePayments && (
                    <div className="category-breakdown-value ledger-meta">
                      <span>Pago {formatBRL(item.paidAmount)}</span>
                      <span>Pendente {formatBRL(item.pendingAmount)}</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
      <section className="ledger-panel" aria-labelledby="cash-flow-title">
        <div className="ledger-heading ledger-section-heading">
          <h2 id="cash-flow-title">Fluxo do mês</h2>
        </div>
        <div className="analysis-content">
          <Chart type="bar" data={barData} options={barOptions} className="cash-flow-chart" aria-hidden="true" />
          <dl className="cash-flow-values">
            {barData.labels.map((label, index) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{formatBRL(barData.datasets[0].data[index])}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </div>
  );
}

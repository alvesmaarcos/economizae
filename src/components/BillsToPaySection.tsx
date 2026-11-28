'use client';

import React from 'react';
import { Paginator } from 'primereact/paginator';
import { ProgressBar } from 'primereact/progressbar';
import {
  Category,
  CardInvoicePayment,
  CardInvoiceSummary,
  CreateTransactionInput,
  DashboardTransaction,
  PAYMENT_METHOD_LABELS,
  PaymentCard,
  Transaction
} from '@/types/finance';
import {
  formatBRL,
  formatDateBR,
  getDueStatus
} from '@/lib/finance-calculations';

interface BillsToPaySectionProps {
  transactions: DashboardTransaction[];
  categories: Category[];
  cards: PaymentCard[];
  invoices: CardInvoiceSummary[];
  creditUsage: ReadonlyMap<string, number>;
  onTogglePaid: (tx: Transaction) => void;
  onPayCardInvoice: (invoice: CardInvoiceSummary, settleFull: boolean) => void;
  onUndoInvoicePayment: (payment: CardInvoicePayment) => void;
  onEdit: (tx: Transaction) => void;
  onOpenNewBill: (preset?: Partial<CreateTransactionInput>) => void;
}

export default function BillsToPaySection({
  transactions,
  categories,
  cards,
  invoices,
  creditUsage,
  onTogglePaid,
  onPayCardInvoice,
  onUndoInvoicePayment,
  onEdit,
  onOpenNewBill
}: BillsToPaySectionProps) {
  const categoryMap = React.useMemo(() => {
    const map = new Map<string, Category>();
    categories.forEach((c) => map.set(c.id, c));
    return map;
  }, [categories]);

  const cardMap = React.useMemo(() => {
    const map = new Map<string, PaymentCard>();
    cards.forEach((c) => map.set(c.id, c));
    return map;
  }, [cards]);

  const pendingBills = React.useMemo(() => {
    return transactions
      .filter((tx) => tx.type === 'expense' && tx.status === 'pending')
      .sort((a, b) => a.due_date.localeCompare(b.due_date));
  }, [transactions]);

  const [first, setFirst] = React.useState(0);
  const rows = 5;
  const pageStart = Math.min(first, Math.max(0, Math.ceil(pendingBills.length / rows) - 1) * rows);

  return (
    <div className="bills-view">
      <section className="ledger-panel" aria-labelledby="bills-title">
        <div className="ledger-heading ledger-section-heading">
          <h2 id="bills-title">Contas a pagar</h2>
          <div className="bill-create-actions">
            <button type="button" className="app-button app-button-secondary"
              onClick={() => onOpenNewBill({ type: 'expense', status: 'pending', payment_method: 'credit_card' })}>
              Compra no cartão
            </button>
            <button type="button" className="app-button app-button-primary"
              onClick={() => onOpenNewBill({ type: 'expense', status: 'pending' })}>
              <i className="pi pi-plus" aria-hidden="true" /> Nova conta
            </button>
          </div>
        </div>
        {pendingBills.length === 0 ? (
          <p className="empty-state">Nenhuma conta em aberto neste mês.</p>
        ) : (
          <ul className="ledger-list">
            {pendingBills.slice(pageStart, pageStart + rows).map((tx) => {
              const category = tx.category_id ? categoryMap.get(tx.category_id)?.name : null;
              const card = tx.card_id ? cardMap.get(tx.card_id)?.name : null;
              const payment = tx.payment_method ? PAYMENT_METHOD_LABELS[tx.payment_method].label : null;
              const status = getDueStatus(tx);
              const purchaseDate = tx.purchase_date !== tx.due_date ? tx.purchase_date : null;
              return (
                <li key={tx.id} className="ledger-row">
                  <div className="ledger-row-main">
                    <div className="ledger-description">
                      {tx.description}
                      {tx.recurrence_type === 'installment' && tx.installment_total && (
                        <small>{tx.installment_current}/{tx.installment_total}</small>
                      )}
                      {tx.recurrence_type === 'fixed' && <small>Fixa</small>}
                    </div>
                    <span className="ledger-meta">
                      <time dateTime={tx.due_date}>{formatDateBR(tx.due_date)}</time>
                      {category && ` · ${category}`}
                      {(card || payment) && ` · ${card || payment}`}
                      {purchaseDate && ` · Compra em ${formatDateBR(purchaseDate)}`}
                    </span>
                  </div>
                  <div className="ledger-row-total">
                    <strong>{formatBRL(tx.amount)}</strong>
                    <span className={status.severity === 'danger' ? 'metric-warning' : 'ledger-meta'}>{status.label}</span>
                  </div>
                  {tx.invoiceEntry !== 'balance' && (
                    <div className="ledger-row-actions">
                      <button type="button" className="app-button app-button-text" aria-label={`Pagar ${tx.description}`}
                        onClick={() => onTogglePaid(tx)}>Pagar</button>
                      <button type="button" className="app-icon-button" aria-label={`Editar ${tx.description}`}
                        title="Editar" onClick={() => onEdit(tx)}>
                        <i className="pi pi-pencil" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {pendingBills.length > rows && (
          <Paginator first={pageStart} rows={rows} totalRecords={pendingBills.length}
            template="PrevPageLink CurrentPageReport NextPageLink"
            currentPageReportTemplate="{first}–{last} de {totalRecords}"
            onPageChange={(event) => setFirst(event.first)} />
        )}
      </section>

      {invoices.length > 0 && (
        <section className="ledger-panel" aria-labelledby="invoices-title">
          <div className="ledger-heading ledger-section-heading">
            <h2 id="invoices-title">Faturas de cartão</h2>
          </div>
          <ul className="ledger-list">
            {invoices.map((invoice) => {
              const committed = creditUsage.get(invoice.card.id) ?? 0;
              const limit = invoice.card.credit_limit;
              const usage = limit && limit > 0 ? Math.round((committed / limit) * 1000) / 10 : null;
              return (
                <li key={invoice.card.id} className="invoice-row">
                  <div className="ledger-row-main">
                    <div className="ledger-description">{invoice.card.name}</div>
                    <span className="ledger-meta">Vence em {formatDateBR(invoice.dueDateISO)} · {invoice.dueStatus.label}</span>
                  </div>
                  <div className="ledger-row-total">
                    <strong>{formatBRL(invoice.pendingAmount)}</strong>
                    <span className="ledger-meta">Em aberto</span>
                  </div>
                  <details className="invoice-details">
                    <summary>Detalhes da fatura</summary>
                    <dl>
                      <div><dt>Total da fatura</dt><dd>{formatBRL(invoice.totalAmount)}</dd></div>
                      <div><dt>Já pago</dt><dd>{formatBRL(invoice.paidAmount)}</dd></div>
                      <div><dt>Compras</dt><dd>{invoice.totalCount}</dd></div>
                      {usage !== null && limit !== null && (
                        <div className="invoice-limit">
                          <dt>Limite utilizado</dt>
                          <dd>
                            {formatBRL(committed)} de {formatBRL(limit)} ({usage.toLocaleString('pt-BR')}%)
                            <ProgressBar aria-label="Limite utilizado" value={Math.min(usage, 100)} showValue={false}
                              className="invoice-progress" color={invoice.card.color} />
                          </dd>
                        </div>
                      )}
                    </dl>
                    {invoice.payments.length > 0 && (
                      <>
                        <h3>Histórico de pagamentos</h3>
                        <ul className="invoice-payments">
                          {invoice.payments.map((payment) => (
                            <li key={payment.id}>
                              <span>{formatDateBR(payment.paid_at)} · {formatBRL(payment.amount)}</span>
                              <button type="button" className="app-button app-button-text"
                                aria-label={`Desfazer pagamento de ${formatBRL(payment.amount)} em ${formatDateBR(payment.paid_at)}`}
                                onClick={() => onUndoInvoicePayment(payment)}>Desfazer</button>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </details>
                  <div className="invoice-actions">
                    <button type="button" className="app-button app-button-text" onClick={() => onOpenNewBill({
                      type: 'expense', status: 'pending', payment_method: 'credit_card', card_id: invoice.card.id
                    })}>Nova compra</button>
                    {invoice.pendingAmount > 0 && (
                      <>
                        <button type="button" className="app-button app-button-secondary"
                          onClick={() => onPayCardInvoice(invoice, false)}>Adiantar</button>
                        <button type="button" className="app-button app-button-primary"
                          onClick={() => onPayCardInvoice(invoice, true)}>Pagar fatura</button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

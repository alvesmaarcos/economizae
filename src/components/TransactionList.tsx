'use client';

import React from 'react';
import { Paginator } from 'primereact/paginator';
import { Dropdown } from 'primereact/dropdown';
import { InputText } from 'primereact/inputtext';
import {
  Category,
  DashboardTransaction,
  PAYMENT_METHOD_LABELS,
  PaymentCard,
  PaymentMethod,
  Transaction
} from '@/types/finance';
import {
  formatBRL,
  formatDateBR,
  getDueStatus
} from '@/lib/finance-calculations';

export type TransactionTabFilter =
  | 'all'
  | 'income'
  | 'expense_paid'
  | 'bills_to_pay';

interface TransactionListProps {
  transactions: DashboardTransaction[];
  categories: Category[];
  cards: PaymentCard[];
  activeTab: TransactionTabFilter;
  onTabChange: (tab: TransactionTabFilter) => void;
  onToggleStatus: (tx: Transaction) => void;
  onEdit: (tx: Transaction) => void;
  onDeleteRequest: (tx: Transaction) => void;
}

const TAB_OPTIONS: { label: string; value: TransactionTabFilter }[] = [
  { label: 'Todos', value: 'all' },
  { label: 'Entradas', value: 'income' },
  { label: 'Saídas pagas', value: 'expense_paid' },
  { label: 'A pagar', value: 'bills_to_pay' }
];
const SORT_OPTIONS = {
  due_date: 'Vencimento',
  description: 'Descrição',
  status: 'Situação',
  amount: 'Valor'
};

export default function TransactionList({
  transactions,
  categories,
  cards,
  activeTab,
  onTabChange,
  onToggleStatus,
  onEdit,
  onDeleteRequest
}: TransactionListProps) {
  const [first, setFirst] = React.useState(0);
  const [rows, setRows] = React.useState(10);
  const [sortField, setSortField] = React.useState<keyof typeof SORT_OPTIONS>('due_date');
  const [descending, setDescending] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [selectedCategoryId, setSelectedCategoryId] = React.useState<
    string | null
  >(null);
  const [selectedPaymentMethod, setSelectedPaymentMethod] =
    React.useState<PaymentMethod | null>(null);
  const [selectedCardId, setSelectedCardId] = React.useState<string | null>(
    null
  );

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

  const paymentOptions = React.useMemo(() => {
    return Object.entries(PAYMENT_METHOD_LABELS).map(([key, val]) => ({
      label: val.label,
      value: key as PaymentMethod
    }));
  }, []);

  const filteredTransactions = React.useMemo(() => {
    return transactions.filter((tx) => {
      if (activeTab === 'income' && tx.type !== 'income') return false;
      if (
        activeTab === 'expense_paid' &&
        !(tx.type === 'expense' && tx.status === 'paid')
      ) {
        return false;
      }
      if (
        activeTab === 'bills_to_pay' &&
        !(tx.type === 'expense' && tx.status === 'pending')
      ) {
        return false;
      }

      if (selectedCategoryId && tx.category_id !== selectedCategoryId) {
        return false;
      }

      if (selectedPaymentMethod && tx.payment_method !== selectedPaymentMethod) {
        return false;
      }

      if (selectedCardId && tx.card_id !== selectedCardId) {
        return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const catName = tx.category_id
          ? categoryMap.get(tx.category_id)?.name?.toLowerCase() || ''
          : '';
        const cardName = tx.card_id
          ? cardMap.get(tx.card_id)?.name?.toLowerCase() || ''
          : '';
        const notes = tx.notes?.toLowerCase() || '';
        if (
          !tx.description.toLowerCase().includes(q) &&
          !catName.includes(q) &&
          !cardName.includes(q) &&
          !notes.includes(q)
        ) {
          return false;
        }
      }

      return true;
    });
  }, [
    transactions,
    activeTab,
    selectedCategoryId,
    selectedPaymentMethod,
    selectedCardId,
    searchQuery,
    categoryMap,
    cardMap
  ]);

  const sortedTransactions = React.useMemo(() => {
    return [...filteredTransactions].sort((a, b) => {
      const order = sortField === 'amount'
        ? Number(a.amount) - Number(b.amount)
        : a[sortField].localeCompare(b[sortField], 'pt-BR');
      return descending ? -order : order;
    });
  }, [filteredTransactions, sortField, descending]);

  const pageStart = Math.min(first, Math.max(0, Math.ceil(sortedTransactions.length / rows) - 1) * rows);

  return (
    <section className="ledger-panel" aria-labelledby="transactions-title">
      <div className="ledger-controls">
        <div className="ledger-heading">
          <h2 id="transactions-title" className="sr-only">Lançamentos</h2>
          <div className="ledger-types" role="group" aria-label="Tipo de lançamento">
            {TAB_OPTIONS.map(({ label, value }) => (
              <button type="button" key={value} aria-pressed={activeTab === value}
                onClick={() => { onTabChange(value); setFirst(0); }}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="ledger-search">
          <span className="p-input-icon-left">
            <i className="pi pi-search" aria-hidden="true" />
            <InputText value={searchQuery} aria-label="Buscar lançamentos" type="search"
              placeholder="Buscar" className="w-full"
              onChange={(event) => { setSearchQuery(event.target.value); setFirst(0); }} />
          </span>
          <details className="ledger-filters">
            <summary>
              <i className="pi pi-sliders-h" aria-hidden="true" />
              Filtros{(selectedCategoryId || selectedPaymentMethod || selectedCardId) && ' ativos'}
            </summary>
            <div className="ledger-filter-fields">
              <Dropdown value={selectedCategoryId} options={categories} optionLabel="name" optionValue="id"
                aria-label="Categoria" placeholder="Categoria" showClear
                onChange={(event) => { setSelectedCategoryId(event.value); setFirst(0); }} />
              <Dropdown value={selectedPaymentMethod} options={paymentOptions}
                aria-label="Forma de pagamento" placeholder="Forma de pagamento" showClear
                onChange={(event) => { setSelectedPaymentMethod(event.value); setFirst(0); }} />
              <Dropdown value={selectedCardId} options={cards} optionLabel="name" optionValue="id"
                aria-label="Cartão" placeholder="Cartão" showClear
                onChange={(event) => { setSelectedCardId(event.value); setFirst(0); }} />
              <div className="ledger-sort">
                <select aria-label="Ordenar lançamentos por" value={sortField} onChange={(event) => {
                  setSortField(event.target.value as keyof typeof SORT_OPTIONS);
                  setFirst(0);
                }}>
                  {Object.entries(SORT_OPTIONS).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
                <button type="button" className="app-icon-button" aria-label="Ordem decrescente"
                  aria-pressed={descending} onClick={() => { setDescending(!descending); setFirst(0); }}>
                  <i className={descending ? 'pi pi-sort-amount-down' : 'pi pi-sort-amount-up-alt'} aria-hidden="true" />
                </button>
              </div>
            </div>
          </details>
        </div>
      </div>

      {sortedTransactions.length === 0 ? (
        <p className="empty-state">{transactions.length === 0 ? 'Nenhum lançamento neste mês.' : 'Nenhum lançamento com esses filtros.'}</p>
      ) : (
        <ul className="ledger-list">
          {sortedTransactions.slice(pageStart, pageStart + rows).map((tx) => {
            const category = tx.category_id ? categoryMap.get(tx.category_id) : undefined;
            const card = tx.card_id ? cardMap.get(tx.card_id) : undefined;
            const payment = tx.payment_method ? PAYMENT_METHOD_LABELS[tx.payment_method].label : null;
            const purchaseDate = tx.purchase_date !== tx.due_date ? tx.purchase_date : null;
            const paidDate = tx.status === 'paid' && tx.invoiceEntry !== 'payment' ? tx.paid_at : null;
            const status = getDueStatus(tx);
            const isInvoiceEntry = tx.invoiceEntry === 'payment' || tx.invoiceEntry === 'balance';
            const isIncome = tx.type === 'income';
            const isPaid = tx.status === 'paid';
            const toggleLabel = isPaid
              ? (isIncome ? 'Marcar como a receber' : 'Marcar como a pagar')
              : (isIncome ? 'Confirmar recebimento' : 'Pagar conta');

            return (
              <li className="ledger-row" key={tx.id}>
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
                    {category && ` · ${category.name}`}
                    {card && ` · ${card.name}`}
                  </span>
                  {(payment || purchaseDate || paidDate || tx.notes) && (
                    <details className="ledger-details">
                      <summary>Detalhes</summary>
                      <div className="ledger-meta">
                        {payment && <div>{payment}</div>}
                        {purchaseDate && <div>Compra em {formatDateBR(purchaseDate)}</div>}
                        {paidDate && <div>Baixa em {formatDateBR(paidDate)}</div>}
                        {tx.notes && <div>{tx.notes}</div>}
                      </div>
                    </details>
                  )}
                </div>
                <div className="ledger-row-total">
                  <strong className={isIncome ? 'amount-income' : undefined}>
                    {isIncome ? '+' : '−'} {formatBRL(tx.amount)}
                  </strong>
                  <span className={tx.invoiceEntry !== 'purchase' && status.severity === 'danger' ? 'metric-warning' : 'ledger-meta'}>
                    {tx.invoiceEntry === 'purchase' ? 'Na fatura' : status.label}
                  </span>
                </div>
                {!isInvoiceEntry && (
                  <div className="ledger-row-actions">
                    {tx.invoiceEntry !== 'purchase' && (
                      <button type="button" className="app-icon-button" aria-label={toggleLabel} title={toggleLabel}
                        onClick={() => onToggleStatus(tx)}>
                        <i className={isPaid ? 'pi pi-undo' : 'pi pi-check'} aria-hidden="true" />
                      </button>
                    )}
                    <button type="button" className="app-icon-button" aria-label={`Editar ${tx.description}`}
                      title="Editar" onClick={() => onEdit(tx)}>
                      <i className="pi pi-pencil" aria-hidden="true" />
                    </button>
                    <button type="button" className="app-icon-button" aria-label={`Excluir ${tx.description}`}
                      title="Excluir" onClick={() => onDeleteRequest(tx)}>
                      <i className="pi pi-trash" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {sortedTransactions.length > 5 && (
        <Paginator first={pageStart} rows={rows} totalRecords={sortedTransactions.length}
          rowsPerPageOptions={[5, 10, 25, 50]}
          template="PrevPageLink CurrentPageReport NextPageLink RowsPerPageDropdown"
          currentPageReportTemplate="{first}–{last} de {totalRecords}"
          onPageChange={(event) => { setFirst(event.first); setRows(event.rows); }} />
      )}
    </section>
  );
}

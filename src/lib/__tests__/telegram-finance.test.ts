import { describe, expect, it } from 'vitest';
import { prepareTelegramTransaction, prepareInvoicePayment, readTelegramExtraction, resolveCategoryReply, saoPauloDate, type TelegramExtraction } from '@/lib/telegram-finance';
import type { PaymentCard } from '@/types/finance';

const today = '2026-11-24';
const card: PaymentCard = {
  id: 'c709f7ba-02c0-4d9a-88dc-328908332d92', name: 'Nubank', color: '#000000', modality: 'credit',
  closing_day: 3, due_day: 10, credit_limit: null
};

function expense(fields: Partial<TelegramExtraction> = {}): TelegramExtraction {
  return {
    intent: 'expense', description: 'corte de cabelo', amount_cents: 2500, amount_kind: null, status: 'paid',
    method: null, card_name: null, purchase_date: null, due_date: null, paid_date: null,
    current: null, total: null, remaining: null, remaining_includes_current: null, question: null,
    category_name: null, category_kind: 'none', invoice_month: null, invoice_full: null, ...fields
  };
}

describe('Telegram expense drafts', () => {
  it('uses today in São Paulo for a simple paid expense without dates', () => {
    expect(saoPauloDate(new Date('2026-11-25T01:00:00Z'))).toBe(today);
    expect(prepareTelegramTransaction(expense(), [], today, [])).toMatchObject({ status: 'ready', transactions: [{
      description: 'corte de cabelo', amount: 25, status: 'paid', paid_at: today, due_date: today
    }] });
  });

  it('asks for the due date of a pending bill and rejects impossible dates', () => {
    const pending = expense({ status: 'pending', method: 'boleto' });
    expect(prepareTelegramTransaction(pending, [], today, [])).toMatchObject({ status: 'clarify', summary: expect.stringContaining('vencimento') });
    expect(prepareTelegramTransaction({ ...pending, due_date: '2026-02-30' }, [], today, [])).toMatchObject({ status: 'clarify' });
    expect(prepareTelegramTransaction({ ...pending, due_date: '2026-12-09' }, [], today, [])).toMatchObject({
      status: 'ready', transactions: [{ status: 'pending', paid_at: null, due_date: '2026-12-09', payment_method: 'boleto' }]
    });
  });

  it('keeps the original installment numbering and only records the current and future installments', () => {
    const result = prepareTelegramTransaction(expense({
      description: 'geladeira', amount_cents: 120_000, amount_kind: 'total', current: 3, total: 10,
      status: 'pending', card_name: 'nubank', due_date: '2026-12-10'
    }), [card], today, []);
    if (result.status !== 'ready') throw new Error(result.summary);
    expect(result.transactions.map(row => row.installment_current)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    expect(result.transactions[0]).toMatchObject({
      installment_total: 10, due_date: '2026-12-10', status: 'pending', card_id: card.id, amount: 120
    });
    expect(result.transactions[7]).toMatchObject({ due_date: '2027-07-10', status: 'pending' });
    expect(new Set(result.transactions.map(row => row.recurrence_group_id)).size).toBe(1);
  });

  it('marks only the current installment paid and computes the total from explicit remaining installments', () => {
    const result = prepareTelegramTransaction(expense({
      total: null, current: 4, remaining: 2, remaining_includes_current: false,
      amount_kind: 'per_installment', due_date: '2026-11-23', paid_date: today
    }), [], today, []);
    expect(result).toMatchObject({ status: 'ready', transactions: [
      { installment_current: 4, installment_total: 6, paid_at: today, status: 'paid' },
      { installment_current: 5, due_date: '2026-12-23', paid_at: null, status: 'pending' },
      { installment_current: 6, due_date: '2027-01-23', paid_at: null, status: 'pending' }
    ] });
  });

  it('calculates card dates from the purchase and retains month-end invoice dates after February', () => {
    const purchase = expense({ purchase_date: '2026-01-15', card_name: 'Nubank', status: 'pending',
      current: 2, total: 4, amount_kind: 'per_installment' });
    const cards = [{ ...card, closing_day: 22, due_day: 31 }];
    expect(prepareTelegramTransaction(purchase, cards, today, [])).toMatchObject({ status: 'ready', transactions: [
      { installment_current: 2, due_date: '2026-02-28' },
      { installment_current: 3, due_date: '2026-03-31' },
      { installment_current: 4, due_date: '2026-04-30' }
    ] });
    expect(prepareTelegramTransaction({ ...purchase, due_date: '2026-03-01' }, cards, today, []))
      .toMatchObject({ status: 'clarify', summary: expect.stringContaining('28/02/2026') });
  });

  it('asks about ambiguous cards, installment amounts and remaining counts', () => {
    expect(prepareTelegramTransaction(expense({ card_name: 'Nubank' }), [
      { ...card, name: 'Nubank Virtual' }, { ...card, name: 'Nubank Principal' }
    ], today, [])).toMatchObject({ status: 'clarify', summary: expect.stringContaining('Qual cartão') });
    expect(prepareTelegramTransaction(expense({ current: 3, total: 10 }), [], today, []))
      .toMatchObject({ status: 'clarify', summary: expect.stringContaining('total da compra') });
    expect(prepareTelegramTransaction(expense({ current: 3, remaining: 7 }), [], today, []))
      .toMatchObject({ status: 'clarify', summary: expect.stringContaining('inclui a parcela atual') });
  });

  it('rejects malformed structured responses and unsupported requests', () => {
    expect(() => readTelegramExtraction({ ...expense(), amount_cents: '2500' })).toThrow();
    expect(prepareTelegramTransaction(expense({ intent: 'unsupported' }), [], today, [])).toMatchObject({ status: 'invalid' });
  });

  it('uses only a matching category from the correct type and preserves other fields when replying', () => {
    const categories = [
      { id: 'food', name: 'Alimentação', type: 'expense' as const },
      { id: 'salary', name: 'Salário', type: 'income' as const }
    ];
    const unclear = expense({ category_kind: null, description: 'compra', amount_cents: 12345 });
    expect(prepareTelegramTransaction(unclear, [], today, categories)).toMatchObject({
      status: 'clarify', summary: 'Qual é a categoria? Opções: Alimentação. Você também pode responder “sem categoria”.'
    });
    expect(prepareTelegramTransaction({ ...unclear, category_kind: 'inferred', category_name: 'Salário' }, [], today, categories))
      .toMatchObject({ status: 'clarify' });
    expect(prepareTelegramTransaction({ ...unclear, category_kind: 'inferred', category_name: 'Alimentação' }, [], today, categories))
      .toMatchObject({ status: 'ready', summary: expect.stringContaining('Alimentação'), transactions: [{ category_id: 'food' }] });
    expect(resolveCategoryReply(unclear, 'alimentacao', categories)).toMatchObject({
      category_kind: 'explicit', category_name: 'Alimentação', amount_cents: 12345, description: 'compra'
    });
    expect(resolveCategoryReply(unclear, 'sem categoria', categories)).toMatchObject({ category_kind: 'none', category_name: null });
  });

  it('prepares received and expected income with its own category and dates', () => {
    const categories = [{ id: 'freela', name: 'Freelance', type: 'income' as const }];
    const income = expense({ intent: 'income', description: 'freela', category_name: 'Freelance', category_kind: 'explicit' });
    expect(prepareTelegramTransaction(income, [], today, categories)).toMatchObject({
      status: 'ready', summary: expect.stringContaining('Recebida em'), transactions: [
        { type: 'income', category_id: 'freela', paid_at: today }
      ]
    });
    expect(prepareTelegramTransaction({ ...income, status: 'pending' }, [], today, categories)).toMatchObject({ status: 'clarify' });
    expect(prepareTelegramTransaction({ ...income, status: 'pending', due_date: '2026-12-05' }, [], today, categories))
      .toMatchObject({ status: 'ready', transactions: [{ type: 'income', paid_at: null, due_date: '2026-12-05' }] });
  });

  it('prepares partial or full invoice payments and clarifies the month for multiple open balances', () => {
    const invoice = { card_id: card.id, competence_month: '2026-12', outstanding: 500 };
    const payment = expense({ intent: 'invoice_payment', card_name: 'Nubank', amount_cents: 20000, paid_date: '2026-11-02' });
    expect(prepareInvoicePayment(payment, [card], [invoice], today)).toMatchObject({
      status: 'ready', summary: expect.stringContaining('300,00'), invoicePayment: {
        card_id: card.id, competence_month: '2026-12', amount: 200, paid_at: '2026-11-02', settle_full: false
      }
    });
    const multiple = [{ ...invoice, competence_month: '2026-11' }, invoice];
    expect(prepareInvoicePayment(payment, [card], multiple, today)).toMatchObject({
      status: 'clarify', summary: expect.stringMatching(/Novembro[\s\S]*Dezembro/)
    });
    expect(prepareInvoicePayment({ ...payment, invoice_full: true, invoice_month: '2026-12', amount_cents: null }, [card], multiple, today))
      .toMatchObject({ status: 'ready', invoicePayment: { amount: 500, settle_full: true } });
    expect(prepareInvoicePayment({ ...payment, status: 'pending' }, [card], [invoice], today)).toMatchObject({ status: 'clarify' });
    expect(prepareInvoicePayment({ ...payment, amount_cents: 50100 }, [card], [invoice], today)).toMatchObject({ status: 'clarify' });
    expect(prepareInvoicePayment({ ...payment, paid_date: '2026-12-09' }, [card], [invoice], today)).toMatchObject({ status: 'clarify' });
  });
});

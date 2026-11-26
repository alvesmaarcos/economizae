import {
  buildSafeISODate,
  calculateCreditCardFirstDueDate,
  formatBRL,
  formatCompetenceMonthBR,
  formatDateBR,
  generateRecurringTransactions
} from '@/lib/finance-calculations';
import { PAYMENT_METHOD_LABELS, type Category, type PaymentCard, type PaymentMethod, type Transaction } from '@/types/finance';

const paymentMethods = Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[];
const fields = {
  intent: ['expense', 'income', 'invoice_payment', 'unsupported', null],
  description: 'string',
  amount_cents: 'integer',
  amount_kind: ['total', 'per_installment', null],
  status: ['paid', 'pending', null],
  method: [...paymentMethods, null],
  card_name: 'string',
  purchase_date: 'string',
  due_date: 'string',
  paid_date: 'string',
  current: 'integer',
  total: 'integer',
  remaining: 'integer',
  remaining_includes_current: 'boolean',
  question: 'string',
  category_name: 'string',
  category_kind: ['explicit', 'inferred', 'none', null],
  invoice_month: 'string',
  invoice_full: 'boolean'
} as const;

type FieldValue<T> = T extends readonly (infer Value)[] ? Value
  : T extends 'string' ? string | null
  : T extends 'integer' ? number | null
  : boolean | null;

export type TelegramExtraction = { [Key in keyof typeof fields]: FieldValue<(typeof fields)[Key]> };
export type TelegramCategory = Pick<Category, 'id' | 'name' | 'type'>;
type DraftTransaction = Omit<Transaction, 'id' | 'created_at' | 'user_id'>;

export const telegramExtractionSchema = {
  type: 'object',
  properties: Object.fromEntries(Object.entries(fields).map(([key, rule]) => [key,
    typeof rule === 'string' ? { type: [rule, 'null'] } : { type: ['string', 'null'], enum: rule }
  ])),
  required: Object.keys(fields),
  additionalProperties: false
};

export function readTelegramExtraction(value: unknown, legacyDraft = false): TelegramExtraction {
  if (!value || typeof value !== 'object') throw new Error('Invalid Gemini output');
  const input = { ...value } as Record<string, unknown>;
  if (legacyDraft) {
    for (const key of ['category_name', 'category_kind', 'invoice_month', 'invoice_full']) {
      if (!(key in input)) input[key] = null;
    }
  }
  for (const [key, rule] of Object.entries(fields)) {
    const field = input[key];
    if (field === null) continue;
    const valid = typeof rule !== 'string' ? (rule as readonly unknown[]).includes(field)
      : rule === 'integer' ? Number.isSafeInteger(field) : typeof field === rule;
    if (!valid) throw new Error('Invalid Gemini output field');
  }
  return input as TelegramExtraction;
}

export function saoPauloDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date);
  const get = (type: string) => parts.find(part => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function validDate(date: string): boolean {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date)) return false;
  const [year, month, day] = date.split('-').map(Number);
  return buildSafeISODate(year, month - 1, day) === date;
}

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function findCard(name: string | null, cards: PaymentCard[]): PaymentCard | undefined {
  const normalized = normalizeName(name ?? '');
  if (!normalized) return;
  const exact = cards.filter(card => normalizeName(card.name) === normalized);
  const matches = exact.length || normalized.length < 3
    ? exact : cards.filter(card => normalizeName(card.name).includes(normalized));
  if (matches.length === 1) return matches[0];
}

function categoryQuestion(categories: TelegramCategory[]): string {
  const names = categories.map(category => category.name.replace(/\s+/g, ' ').trim());
  const listed = names.join(', ');
  return `Qual é a categoria? ${names.length ? `Opções: ${listed.slice(0, 400)}. ` : ''}Você também pode responder “sem categoria”.`;
}

export function resolveCategoryReply(
  input: TelegramExtraction, text: string, categories: TelegramCategory[]
): TelegramExtraction | undefined {
  if (/^sem\s+categoria[.!]?$/i.test(text)) {
    return { ...input, category_kind: 'none', category_name: null, question: null };
  }
  const name = normalizeName(text);
  const matches = categories.filter(category => category.type === input.intent && normalizeName(category.name) === name);
  if (matches.length === 1) {
    return { ...input, category_kind: 'explicit', category_name: matches[0].name, question: null };
  }
}

function installments(input: TelegramExtraction): { current: number; total: number } | string {
  let { current, total } = input;
  const remaining = input.remaining;
  if (remaining !== null) {
    if (remaining < 0 || remaining > 60) return 'Quantas parcelas ainda faltam?';
    const includesCurrent = input.remaining_includes_current;
    if (current !== null && total !== null) {
      const afterCurrent = total - current;
      if ((includesCurrent === true && remaining !== afterCurrent + 1)
        || (includesCurrent === false && remaining !== afterCurrent)
        || (includesCurrent === null && remaining !== afterCurrent && remaining !== afterCurrent + 1)) {
        return 'A parcela atual e o total não batem com a quantidade que falta. Qual é a parcela atual e o total?';
      }
    } else {
      if (current === null && total === null) return 'Qual é a parcela atual e o total da compra?';
      if (includesCurrent === null) return 'A quantidade de parcelas que falta inclui a parcela atual?';
      const afterCurrent = remaining - (includesCurrent ? 1 : 0);
      if (afterCurrent < 0) return 'Quantas parcelas ficam depois da parcela atual?';
      if (current !== null) total = current + afterCurrent;
      else if (total !== null) current = total - afterCurrent;
    }
  }

  if (current !== null && total === null) return 'Qual é o total de parcelas da compra?';
  if (total === null) return { current: 1, total: 1 };
  current ??= 1;
  if (current < 1 || total < 1 || total > 60 || current > total) {
    return 'Informe a parcela atual e o total, entre 1 e 60. Exemplo: parcela 3 de 10.';
  }
  return { current, total };
}

export type TelegramTransactionDraft =
  | { status: 'clarify' | 'invalid'; summary: string }
  | { status: 'ready'; summary: string; transactions: DraftTransaction[] };

export function prepareTelegramTransaction(
  input: TelegramExtraction, cards: PaymentCard[], today: string, categories: TelegramCategory[],
  referenceDate = today
): TelegramTransactionDraft {
  const clarify = (summary: string): TelegramTransactionDraft => ({ status: 'clarify', summary });
  if (input.intent === 'unsupported') {
    return { status: 'invalid', summary: 'Envie uma despesa, receita ou pagamento de fatura por mensagem.' };
  }
  if (input.intent === null) return clarify('É uma despesa, uma receita ou um pagamento de fatura do cartão?');
  const type = input.intent === 'income' ? 'income' : 'expense';
  const label = type === 'income' ? 'receita' : 'despesa';
  if (input.question?.trim()) return clarify(input.question.trim().slice(0, 300));
  const description = input.description?.replace(/\s+/g, ' ').trim();
  if (!description || description.length > 160) return clarify(`Qual é a descrição da ${label}? Use até 160 caracteres.`);
  if (!input.amount_cents || input.amount_cents < 1 || input.amount_cents > 999_999_999_999) {
    return clarify(`Qual é o valor da ${label} em reais?`);
  }
  const schedule = type === 'expense' ? installments(input) : { current: 1, total: 1 };
  if (typeof schedule === 'string') return clarify(schedule);
  const { current, total } = schedule;
  const status = input.status;
  let amountCents = input.amount_cents;
  if (total > 1) {
    if (!input.amount_kind) return clarify('Esse valor é por parcela ou é o total da compra?');
    if (input.amount_kind === 'total') {
      if (amountCents % total !== 0) return clarify('O total não divide em parcelas iguais em centavos. Qual é o valor de cada parcela?');
      amountCents /= total;
    }
  }
  if (!status) return clarify(type === 'income' ? 'Você já recebeu essa receita ou ainda está a receber?'
    : total > 1 ? 'A parcela atual já foi paga ou está pendente?' : 'A despesa já foi paga ou é uma conta a pagar?');
  const { due_date: explicitDueDate, paid_date: paidDate } = input;
  const purchaseDate = type === 'expense' ? input.purchase_date : null;
  if ([purchaseDate, explicitDueDate, paidDate].some(date => date !== null && !validDate(date))) {
    return clarify('Informe a data completa no formato DD/MM/AAAA.');
  }
  if (paidDate && (paidDate > today || status !== 'paid')) {
    return clarify(type === 'income' ? 'A receita foi recebida? Se sim, informe a data do recebimento até hoje.'
      : 'O lançamento está pago? Se estiver, informe uma data de pagamento até hoje.');
  }

  const card = findCard(input.card_name, cards);
  if (input.card_name?.trim() && !card) {
    const names = cards.map(card => card.name.replace(/\s+/g, ' ').trim()).join(', ').slice(0, 400);
    const choices = names ? ` Cartões cadastrados: ${names}.` : ' Cadastre um cartão no Economizaê para usá-lo.';
    return clarify(`Qual cartão foi usado?${choices}`);
  }
  let method: PaymentMethod | null = input.method;
  if (card && !method) method = card.modality === 'debit' ? 'debit_card' : 'credit_card';
  if ((method === 'credit_card' || method === 'debit_card') && !card) return clarify('Qual cartão cadastrado foi usado?');
  if (card && (method === 'credit_card' ? card.modality === 'debit'
    : method === 'debit_card' ? card.modality === 'credit' : true)) {
    return clarify('Qual foi a forma de pagamento e, se foi no cartão, foi no crédito ou débito?');
  }
  if (total > 1 && method === 'debit_card') return clarify('Confirme se o parcelamento foi feito no crédito ou por outra forma de pagamento.');

  let calculatedDueDate = method === 'debit_card' ? purchaseDate : null;
  if (method === 'credit_card' && card?.closing_day && card.due_day && purchaseDate) {
    const firstDueDate = calculateCreditCardFirstDueDate(purchaseDate, card.closing_day, card.due_day);
    const [year, month] = firstDueDate.split('-').map(Number);
    calculatedDueDate = buildSafeISODate(year, month + current - 2, card.due_day);
  }
  if (explicitDueDate && calculatedDueDate && explicitDueDate !== calculatedDueDate) {
    return clarify(`Pelas datas da compra e do cartão, o vencimento seria ${formatDateBR(calculatedDueDate)}. Qual data precisa ser corrigida?`);
  }
  let dueDate = explicitDueDate ?? calculatedDueDate;
  if (!dueDate && status === 'paid' && total === 1 && (type === 'income' || method !== 'credit_card')) {
    dueDate = paidDate ?? purchaseDate ?? referenceDate;
  }
  if (!dueDate) return clarify(type === 'income' ? 'Em que data você espera receber a receita?'
    : total > 1 ? 'Qual é a data de vencimento da parcela atual?' : 'Qual é a data de vencimento da despesa?');
  if (purchaseDate && dueDate < purchaseDate) return clarify('O vencimento ficou antes da compra. Quais são as datas corretas?');
  const effectivePaidDate = status === 'paid' ? paidDate ?? (dueDate <= today ? dueDate : today) : null;
  if (purchaseDate && effectivePaidDate && effectivePaidDate < purchaseDate) {
    return clarify('O pagamento ficou antes da compra. Qual foi a data do pagamento?');
  }
  const available = categories.filter(category => category.type === type);
  const categoryName = normalizeName(input.category_name ?? '');
  const matches = available.filter(category => normalizeName(category.name) === categoryName);
  const category = matches.length === 1 ? matches[0] : undefined;
  if (input.category_kind !== 'none' && (!input.category_kind || !category)) {
    return clarify(categoryQuestion(available));
  }
  const selectedCategory = input.category_kind === 'none' ? undefined : category;

  const [year, month] = dueDate.split('-').map(Number);
  const cardDay = method === 'credit_card' && card?.due_day
    && buildSafeISODate(year, month - 1, card.due_day) === dueDate ? card.due_day : undefined;
  const generated = generateRecurringTransactions({
    description, amount: amountCents / 100, type, status,
    due_date: dueDate, paid_at: effectivePaidDate, category_id: selectedCategory?.id ?? null,
    payment_method: method, card_id: card?.id,
    recurrence_type: total > 1 ? 'installment' : 'single', installment_total: total, paid_installments: 0
  }, undefined, null, today, { start: current, currentDueDate: dueDate, dueDay: cardDay });
  const transactions: DraftTransaction[] = generated.map(({ id: _id, ...item }, index) => ({
    ...item,
    purchase_date: purchaseDate,
    status: index === 0 ? status : 'pending',
    paid_at: index === 0 ? effectivePaidDate : null
  }));

  const statusText = status === 'paid' ? `${type === 'income' ? 'Recebida' : 'Paga'} em ${formatDateBR(effectivePaidDate)}`
    : type === 'income' ? 'A receber' : 'Pendente';
  const amountText = formatBRL(amountCents / 100);
  const pending = transactions.length - (status === 'paid' ? 1 : 0);
  const summary = [
    `Confirme a ${label}: ${description}`,
    total > 1 ? `${amountText} por parcela · parcelas ${current} a ${total} de ${total}` : amountText,
    `Categoria: ${selectedCategory?.name ?? 'Sem categoria'}`,
    ...(method ? [`${type === 'income' ? 'Recebimento' : 'Pagamento'}: ${PAYMENT_METHOD_LABELS[method].label}${card ? ` · ${card.name}` : ''}`] : []),
    ...(purchaseDate ? [`Compra: ${formatDateBR(purchaseDate)}`] : []),
    `${type === 'income' ? 'Data prevista' : total > 1 ? 'Vencimento da parcela atual' : 'Vencimento da despesa'}: ${formatDateBR(dueDate)}`,
    statusText,
    ...(total > 1 ? [`Parcelas pendentes nesta série: ${pending}`] : [])
  ].join('\n');
  return { status: 'ready', summary, transactions };
}

export interface OpenTelegramInvoice {
  card_id: string;
  competence_month: string;
  outstanding: number;
}

interface TelegramInvoicePayment {
  card_id: string;
  competence_month: string;
  amount: number;
  paid_at: string;
  settle_full: boolean;
}

export function prepareInvoicePayment(
  input: TelegramExtraction, cards: PaymentCard[], invoices: OpenTelegramInvoice[], today: string, referenceDate = today
): { status: 'clarify' | 'invalid'; summary: string }
  | { status: 'ready'; summary: string; invoicePayment: TelegramInvoicePayment } {
  const clarify = (summary: string) => ({ status: 'clarify' as const, summary });
  if (input.question?.trim()) return clarify(input.question.trim().slice(0, 300));
  if (input.status !== 'paid') return clarify('Esse pagamento da fatura já foi feito? Informe o valor pago ou se quitou tudo.');
  const creditCards = cards.filter(card => card.modality !== 'debit');
  const card = findCard(input.card_name, creditCards);
  if (!card) {
    const names = creditCards.map(item => item.name).join(', ').slice(0, 400);
    return clarify(names ? `Qual é o cartão da fatura? Cartões cadastrados: ${names}.`
      : 'Qual é o cartão da fatura? Cadastre o cartão de crédito no Economizaê para registrar o pagamento.');
  }
  const open = invoices.filter(invoice => invoice.card_id === card.id);
  if (!open.length) return { status: 'invalid', summary: `O cartão ${card.name} está sem faturas em aberto no Economizaê.` };
  const invoice = input.invoice_month ? open.find(row => row.competence_month === input.invoice_month)
    : open.length === 1 ? open[0] : undefined;
  if (!invoice) {
    const choices = open.slice(0, 12).map(row =>
      `${formatCompetenceMonthBR(row.competence_month)} · ${formatBRL(row.outstanding)}`).join('\n');
    return clarify(`Qual é o mês de vencimento da fatura de ${card.name}?\n${choices}`);
  }
  const paidAt = input.paid_date ?? referenceDate;
  if (!validDate(paidAt) || paidAt > today) return clarify('Qual foi a data do pagamento? Informe uma data até hoje no formato DD/MM/AAAA.');
  const balance = Math.round(invoice.outstanding * 100);
  const full = input.invoice_full === true;
  const amount = input.amount_cents ?? (full ? balance : 0);
  if (amount < 1 || amount >= 100_000_000_000_000 || amount > balance || (full && amount !== balance)) {
    return clarify(`O saldo da fatura é ${formatBRL(invoice.outstanding)}. Qual valor você pagou? Informe se foi o saldo inteiro.`);
  }
  return {
    status: 'ready',
    summary: [
      `Confirme o pagamento da fatura de ${card.name}`,
      `Fatura de ${formatCompetenceMonthBR(invoice.competence_month)}`,
      `Valor: ${formatBRL(amount / 100)}`,
      `Pagamento em ${formatDateBR(paidAt)}`,
      `Saldo após o pagamento: ${formatBRL((balance - amount) / 100)}`
    ].join('\n'),
    invoicePayment: { card_id: card.id, competence_month: invoice.competence_month, amount: amount / 100, paid_at: paidAt, settle_full: full }
  };
}

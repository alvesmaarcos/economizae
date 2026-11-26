'use client';

import React from 'react';
import { Button } from 'primereact/button';
import { Calendar } from 'primereact/calendar';
import { Dialog } from 'primereact/dialog';
import { InputNumber } from 'primereact/inputnumber';
import { Message } from 'primereact/message';
import {
  formatBRL,
  formatCompetenceMonthBR,
  formatDateBR,
  getBalanceToday,
  parseISODateLocal,
  toISODateString
} from '@/lib/finance-calculations';
import { CardInvoiceSummary, InvoicePaymentInput } from '@/types/finance';

interface InvoicePaymentDialogProps {
  invoice: CardInvoiceSummary;
  settleFull: boolean;
  onSave: (payment: InvoicePaymentInput) => Promise<void>;
  onHide: () => void;
}

export default function InvoicePaymentDialog({
  invoice,
  settleFull,
  onSave,
  onHide
}: InvoicePaymentDialogProps) {
  const today = getBalanceToday();
  const [date, setDate] = React.useState(() => parseISODateLocal(today));
  const [amount, setAmount] = React.useState<number | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const request = React.useRef<InvoicePaymentInput | null>(null);
  const inFlight = React.useRef(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const paidAt = toISODateString(date);
    const value = settleFull ? invoice.pendingAmount : amount;
    if (value === null || !Number.isFinite(value) || value <= 0 || value > invoice.pendingAmount || paidAt > today) {
      setError('Informe um valor até o saldo da fatura e uma data até hoje.');
      return;
    }

    if (!request.current || request.current.amount !== value || request.current.paid_at !== paidAt) {
      request.current = {
        id: crypto.randomUUID(),
        card_id: invoice.card.id,
        competence_month: invoice.competenceMonth,
        amount: value,
        paid_at: paidAt,
        settleFull
      };
    }

    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      await onSave(request.current);
      onHide();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível registrar o pagamento.');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog
      header={settleFull ? 'Pagar fatura inteira' : 'Adiantar pagamento'}
      visible
      modal
      draggable={false}
      closable={!saving}
      closeOnEscape={!saving}
      onHide={onHide}
      style={{ width: 'min(92vw, 27rem)' }}
    >
      <form onSubmit={handleSubmit} className="flex flex-column gap-3">
        <div>
          <div className="font-semibold">{invoice.card.name} · {formatCompetenceMonthBR(invoice.competenceMonth)}</div>
          <div className="text-sm">Em aberto <strong>{formatBRL(invoice.pendingAmount)}</strong></div>
        </div>
        {settleFull ? (
          <p className="m-0 text-sm">Registrar o pagamento integral em {formatDateBR(toISODateString(date))}.</p>
        ) : (
          <>
            <div>
              <label htmlFor="invoice-payment-amount" className="block mb-1">Valor do pagamento</label>
              <InputNumber
                inputId="invoice-payment-amount"
                value={amount}
                onValueChange={(event) => setAmount(event.value ?? null)}
                mode="currency"
                currency="BRL"
                locale="pt-BR"
                required
                disabled={saving}
                className="w-full"
                inputClassName="w-full"
              />
            </div>
            <div>
              <label htmlFor="invoice-payment-date" className="block mb-1">Data do pagamento</label>
              <Calendar
                inputId="invoice-payment-date"
                value={date}
                onChange={(event) => {
                  if (event.value instanceof Date) setDate(event.value);
                }}
                maxDate={parseISODateLocal(today)}
                dateFormat="dd/mm/yy"
                locale="pt-BR"
                showIcon
                readOnlyInput
                disabled={saving}
                className="w-full"
              />
            </div>
          </>
        )}
        {error && <Message severity="error" text={error} />}
        <div className="flex justify-content-end gap-2">
          <Button type="button" label="Cancelar" text disabled={saving} onClick={onHide} />
          <Button type="submit" label="Registrar pagamento" loading={saving} />
        </div>
      </form>
    </Dialog>
  );
}

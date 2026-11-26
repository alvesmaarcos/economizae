-- Apply after card-invoice-payments.sql and telegram.sql.
begin;

alter table public.telegram_drafts add column if not exists entry_kind text not null default 'expense'
  check (entry_kind in ('expense', 'income', 'invoice_payment'));
alter table public.telegram_drafts add column if not exists invoice_payment jsonb;

grant select (id, user_id, name, typde) on public.categories to service_role;

create or replace function public.apply_card_invoice_payment(
  owner_id uuid, payment_id uuid, target_card uuid, target_month text, payment_amount numeric,
  payment_date date, settle_full boolean
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  existing public.card_invoice_payments%rowtype;
  outstanding numeric;
begin
  if owner_id is null then
    raise exception 'Entre na sua conta para registrar pagamentos.';
  end if;

  -- Lock the card before the account to match the order used by card deletion.
  perform 1 from public.cards
    where id = target_card and user_id = owner_id
    for key share;
  if not found then
    raise exception 'Cartão não encontrado.' using errcode = 'P1001';
  end if;
  perform public.lock_invoice_account(owner_id);

  select * into existing from public.card_invoice_payments
    where user_id = owner_id and id = payment_id;
  if found then
    if existing.card_id = target_card and existing.competence_month = target_month
      and existing.amount = payment_amount and existing.paid_at = payment_date then
      if existing.voided_at is not null then
        raise exception 'Este pagamento já foi desfeito.';
      end if;
      return;
    end if;
    raise exception 'O identificador já pertence a outro pagamento.';
  end if;

  if payment_id is null or settle_full is null
    or target_month is null or target_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    or payment_amount is null or payment_amount <= 0 or payment_amount >= 1000000000000
    or payment_amount <> round(payment_amount, 2) then
    raise exception 'Informe um valor positivo com até duas casas decimais e uma fatura válida.';
  end if;
  if payment_date is null or not isfinite(payment_date)
    or payment_date > (now() at time zone 'America/Sao_Paulo')::date then
    raise exception 'Informe uma data de pagamento até hoje.';
  end if;

  select coalesce(sum(amount), 0) into outstanding
    from public.transactions
    where user_id = owner_id and card_id = target_card and competence_month = target_month
      and type = 'expense' and payment_method = 'credit_card' and status = 'pending';
  outstanding := outstanding - public.invoice_payments_total(owner_id, target_card, target_month);
  if payment_amount > outstanding or (settle_full and payment_amount <> outstanding) then
    raise exception 'O saldo da fatura mudou. Confira o valor em aberto e tente novamente.' using errcode = 'P1001';
  end if;

  insert into public.card_invoice_payments (user_id, id, card_id, competence_month, amount, paid_at)
    values (owner_id, payment_id, target_card, target_month, payment_amount, payment_date);
end;
$$;

-- The browser still derives the owner from its authenticated session.
create or replace function public.record_card_invoice_payment(
  payment_id uuid, target_card uuid, target_month text, payment_amount numeric,
  payment_date date, settle_full boolean
)
returns void
language sql
security definer
set search_path = ''
as $$
  select public.apply_card_invoice_payment(auth.uid(), payment_id, target_card, target_month,
    payment_amount, payment_date, settle_full);
$$;

create or replace function public.list_telegram_open_invoices(link_id uuid, sender bigint)
returns table (card_id uuid, competence_month text, outstanding numeric)
language sql
stable
security definer
set search_path = ''
as $$
  select invoice.card_id, invoice.competence_month, invoice.outstanding
  from (
    select t.card_id, t.competence_month,
      sum(t.amount) - public.invoice_payments_total(l.user_id, t.card_id, t.competence_month) as outstanding
    from public.telegram_links l
    join public.transactions t on t.user_id = l.user_id
    join public.cards c on c.id = t.card_id and c.user_id = l.user_id and c.modality <> 'debit'
    where l.id = link_id and l.chat_id = sender
      and t.type = 'expense' and t.status = 'pending' and t.payment_method = 'credit_card'
    group by l.user_id, t.card_id, t.competence_month
  ) invoice
  where invoice.outstanding > 0
  order by invoice.competence_month, invoice.card_id;
$$;

create or replace function public.resolve_telegram_draft(draft uuid, sender bigint, should_confirm boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  link public.telegram_links%rowtype;
  pending public.telegram_drafts%rowtype;
  draft_card uuid;
  draft_category uuid;
  inserted_count integer;
  invalid_reason text;
begin
  -- Serialize confirmation with revocation, then lock the draft for repeat callbacks.
  select * into link from public.telegram_links where chat_id = sender for update;
  if not found then return jsonb_build_object('status', 'unavailable'); end if;

  select * into pending from public.telegram_drafts where id = draft and link_id = link.id for update;
  if not found then return jsonb_build_object('status', 'unavailable'); end if;
  if pending.status in ('confirmed', 'cancelled', 'invalid') then
    return jsonb_build_object('status', pending.status, 'kind', pending.entry_kind, 'count', pending.count,
      'reason', case when pending.status = 'invalid' and pending.entry_kind = 'invoice_payment' then 'invoice_changed' end);
  end if;
  if pending.expires_at <= now() or pending.status <> 'ready' then
    return jsonb_build_object('status', 'unavailable');
  end if;

  if not should_confirm then
    update public.telegram_drafts
      set status = 'cancelled', transactions = null, invoice_payment = null, summary = null where id = draft;
    return jsonb_build_object('status', 'cancelled');
  end if;

  if pending.entry_kind = 'invoice_payment' then
    begin
      perform 1 from public.cards
        where id = (pending.invoice_payment ->> 'card_id')::uuid and user_id = link.user_id
          and modality <> 'debit' for share;
      if not found then raise exception 'Cartão indisponível.' using errcode = 'P1001'; end if;
      perform public.apply_card_invoice_payment(link.user_id, pending.id,
        (pending.invoice_payment ->> 'card_id')::uuid, pending.invoice_payment ->> 'competence_month',
        (pending.invoice_payment ->> 'amount')::numeric, (pending.invoice_payment ->> 'paid_at')::date,
        (pending.invoice_payment ->> 'settle_full')::boolean);
      inserted_count := 1;
    exception when sqlstate 'P1001' then
      invalid_reason := 'invoice_changed';
    end;
  else
    draft_card := (pending.transactions -> 0 ->> 'card_id')::uuid;
    draft_category := (pending.transactions -> 0 ->> 'category_id')::uuid;
    if draft_card is not null then
      perform 1 from public.cards where id = draft_card and user_id = link.user_id for key share;
      if not found then invalid_reason := 'card_changed'; end if;
    end if;
    if draft_category is not null and invalid_reason is null then
      perform 1 from public.categories
        where id = draft_category and user_id = link.user_id and type = pending.entry_kind for share;
      if not found then invalid_reason := 'category_changed'; end if;
    end if;

    if invalid_reason is null then
      insert into public.transactions (
        user_id, description, amount, type, status, purchase_date, due_date, paid_at,
        competence_month, category_id, payment_method, card_id, recurrence_type,
        recurrence_group_id, installment_current, installment_total, notes
      )
      select link.user_id, item.description, item.amount, pending.entry_kind, item.status,
        item.purchase_date, item.due_date, item.paid_at, item.competence_month, draft_category,
        item.payment_method, draft_card, item.recurrence_type, item.recurrence_group_id,
        item.installment_current, item.installment_total, null
      from jsonb_populate_recordset(null::public.transactions, pending.transactions) as item;
      get diagnostics inserted_count = row_count;
      if inserted_count = 0 then raise exception 'Empty Telegram draft'; end if;
    end if;
  end if;

  update public.telegram_drafts
    set status = case when invalid_reason is null then 'confirmed' else 'invalid' end,
        count = inserted_count, transactions = null, invoice_payment = null, summary = null
    where id = draft;
  return jsonb_build_object('status', case when invalid_reason is null then 'confirmed' else 'invalid' end,
    'kind', pending.entry_kind, 'count', inserted_count, 'reason', invalid_reason);
end;
$$;

revoke all on function public.apply_card_invoice_payment(uuid, uuid, uuid, text, numeric, date, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.record_card_invoice_payment(uuid, uuid, text, numeric, date, boolean)
  from public, anon, service_role;
grant execute on function public.record_card_invoice_payment(uuid, uuid, text, numeric, date, boolean)
  to authenticated;
revoke all on function public.list_telegram_open_invoices(uuid, bigint),
  public.resolve_telegram_draft(uuid, bigint, boolean) from public, anon, authenticated;
grant execute on function public.list_telegram_open_invoices(uuid, bigint),
  public.resolve_telegram_draft(uuid, bigint, boolean) to service_role;

commit;

-- Execute após balance-adjustments.sql em um banco existente.
begin;

create table if not exists public.card_invoice_payments (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  card_id uuid not null references public.cards(id) on delete cascade,
  competence_month text not null check (competence_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  amount numeric(14, 2) not null check (amount > 0),
  paid_at date not null,
  voided_at timestamptz,
  primary key (user_id, id)
);

alter table public.card_invoice_payments enable row level security;
drop policy if exists read_own_invoice_payments on public.card_invoice_payments;
create policy read_own_invoice_payments on public.card_invoice_payments
  for select to authenticated using (user_id = (select auth.uid()) and voided_at is null);

revoke all on table public.card_invoice_payments from public, anon, authenticated;
grant select on table public.card_invoice_payments to authenticated;

create index if not exists idx_invoice_payments_month
  on public.card_invoice_payments (user_id, competence_month, card_id) where voided_at is null;
create index if not exists idx_invoice_payments_cash_date
  on public.card_invoice_payments (user_id, paid_at) where voided_at is null;
create index if not exists idx_invoice_payments_card
  on public.card_invoice_payments (card_id);
create index if not exists idx_transactions_open_credit
  on public.transactions (user_id, card_id, competence_month)
  where status = 'pending' and payment_method = 'credit_card' and type = 'expense'
    and card_id is not null;

create or replace function public.lock_invoice_account(owner_id uuid)
returns void
language sql
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('economizae:invoice:' || owner_id::text, 0));
$$;

create or replace function public.invoice_payments_total(
  owner_id uuid, target_card uuid, target_month text
)
returns numeric
language sql
set search_path = ''
as $$
  select coalesce(sum(amount), 0)
  from public.card_invoice_payments
  where user_id = owner_id and card_id = target_card and competence_month = target_month
    and voided_at is null;
$$;

create or replace function public.record_card_invoice_payment(
  payment_id uuid, target_card uuid, target_month text, payment_amount numeric,
  payment_date date, settle_full boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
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
    raise exception 'Cartão não encontrado.';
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
    raise exception 'O saldo da fatura mudou. Confira o valor em aberto e tente novamente.';
  end if;

  insert into public.card_invoice_payments (user_id, id, card_id, competence_month, amount, paid_at)
    values (owner_id, payment_id, target_card, target_month, payment_amount, payment_date);
end;
$$;

create or replace function public.undo_card_invoice_payment(payment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
begin
  if owner_id is null then
    raise exception 'Entre na sua conta para desfazer pagamentos.';
  end if;
  perform public.lock_invoice_account(owner_id);
  update public.card_invoice_payments set voided_at = now()
    where user_id = owner_id and id = payment_id and voided_at is null;
end;
$$;

create or replace function public.protect_invoice_purchase()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  was_open boolean := false;
  is_open boolean := false;
  paid numeric;
  remaining numeric;
begin
  if tg_op <> 'INSERT' then
    was_open := old.status = 'pending' and old.type = 'expense'
      and old.payment_method is not distinct from 'credit_card' and old.card_id is not null;
  end if;
  if tg_op <> 'DELETE' then
    is_open := new.status = 'pending' and new.type = 'expense'
      and new.payment_method is not distinct from 'credit_card' and new.card_id is not null;
  end if;
  if not (was_open or is_open) then
    return null;
  end if;
  if tg_op = 'UPDATE' and was_open and is_open
    and (old.card_id, old.competence_month, old.amount) = (new.card_id, new.competence_month, new.amount) then
    return null;
  end if;

  if was_open then
    -- Account deletion also removes both purchases and payment records.
    if not exists (select 1 from auth.users where id = old.user_id) then
      return null;
    end if;
    perform public.lock_invoice_account(old.user_id);
    paid := public.invoice_payments_total(old.user_id, old.card_id, old.competence_month);
    if paid > 0 then
      if tg_op = 'UPDATE' and new.status = 'paid' then
        raise exception 'Registre o pagamento pelo painel da fatura.';
      end if;
      select coalesce(sum(amount), 0) into remaining
        from public.transactions
        where user_id = old.user_id and card_id = old.card_id
          and competence_month = old.competence_month
          and type = 'expense' and payment_method = 'credit_card' and status = 'pending';
      if remaining < paid then
        raise exception 'Desfaça o pagamento pelo painel da fatura antes de reduzir o saldo das compras.';
      end if;
    end if;
  else
    perform public.lock_invoice_account(new.user_id);
  end if;
  return null;
end;
$$;

drop trigger if exists protect_invoice_purchase on public.transactions;
create trigger protect_invoice_purchase
  after insert or update or delete on public.transactions
  for each row execute function public.protect_invoice_purchase();

create or replace function public.protect_invoice_card()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from auth.users where id = old.user_id) then
    perform public.lock_invoice_account(old.user_id);
    if exists (
      select 1 from public.card_invoice_payments
      where user_id = old.user_id and card_id = old.id and voided_at is null
    ) then
      raise exception 'Desfaça os pagamentos das faturas antes de excluir este cartão.';
    end if;
  end if;
  return old;
end;
$$;

drop trigger if exists protect_invoice_card on public.cards;
create trigger protect_invoice_card before delete on public.cards
  for each row execute function public.protect_invoice_card();

create or replace function public.get_card_credit_usage()
returns table (card_id uuid, committed_amount numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  with open_purchases as (
    select t.card_id, t.competence_month, sum(t.amount) as amount
    from public.transactions t
    where t.user_id = (select auth.uid()) and t.status = 'pending' and t.type = 'expense'
      and t.payment_method = 'credit_card' and t.card_id is not null
      and coalesce(t.purchase_date, case when t.recurrence_type = 'fixed' then t.due_date end, '-infinity'::date)
          <= (now() at time zone 'America/Sao_Paulo')::date
    group by t.card_id, t.competence_month
  ), payments as (
    select p.card_id, p.competence_month, sum(p.amount) as amount
    from public.card_invoice_payments p
    where p.user_id = (select auth.uid()) and p.voided_at is null
    group by p.card_id, p.competence_month
  )
  select o.card_id, sum(greatest(o.amount - coalesce(p.amount, 0), 0))
    from open_purchases o left join payments p using (card_id, competence_month)
    group by o.card_id;
$$;

create or replace function public.get_real_balance(as_of_date date)
returns numeric
language sql
stable
security invoker
set search_path = ''
as $$
  with latest_adjustment as (
    select balance_date, amount
      from public.balance_adjustments
     where user_id = (select auth.uid()) and balance_date <= as_of_date
     order by balance_date desc
     limit 1
  ), cash_movements as (
    select coalesce(paid_at, due_date) as effective_date,
           case when type = 'income' then amount else -amount end as amount
      from public.transactions
     where user_id = (select auth.uid()) and status = 'paid'
    union all
    select paid_at, -amount
      from public.card_invoice_payments
     where user_id = (select auth.uid()) and voided_at is null
  )
  select coalesce((select amount from latest_adjustment), 0) + coalesce(sum(amount), 0)
    from cash_movements
   where effective_date <= as_of_date
     and effective_date > coalesce((select balance_date from latest_adjustment), '-infinity'::date);
$$;

revoke all on function public.lock_invoice_account(uuid),
  public.invoice_payments_total(uuid, uuid, text), public.protect_invoice_purchase(),
  public.protect_invoice_card() from public, anon, authenticated;
revoke all on function public.record_card_invoice_payment(uuid, uuid, text, numeric, date, boolean),
  public.undo_card_invoice_payment(uuid), public.get_card_credit_usage(), public.get_real_balance(date)
  from public, anon;
grant execute on function public.record_card_invoice_payment(uuid, uuid, text, numeric, date, boolean),
  public.undo_card_invoice_payment(uuid), public.get_card_credit_usage(), public.get_real_balance(date)
  to authenticated;

commit;

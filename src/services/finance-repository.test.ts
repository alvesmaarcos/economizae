import { createClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { createFinanceRepository } from '@/services/finance-repository';

function mockClient(fetch: typeof globalThis.fetch) {
  return createClient('https://economizae.test', 'public-test-key', {
    accessToken: async () => 'test-session-token',
    global: { fetch }
  });
}

describe('financeRepository', () => {
  it('scopes requests to the account that opened the dashboard', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json([])
    );
    const client = mockClient(fetch);
    const firstAccount = createFinanceRepository(client, 'first-account');
    const secondAccount = createFinanceRepository(client, 'second-account');

    await firstAccount.listTransactionsByMonth('2026-11');
    await secondAccount.listTransactionsByMonth('2026-11');
    await firstAccount.listInvoicePayments('2026-11');

    const filters = fetch.mock.calls.map(([url]) => new URL(String(url)).searchParams);
    expect(filters.map((filter) => filter.get('user_id'))).toEqual([
      'eq.first-account',
      'eq.second-account',
      'eq.first-account'
    ]);
    expect(filters[2].get('competence_month')).toBe('eq.2026-11');
  });

  it('sends an idempotency key and delegates invoice payment to the authenticated RPC', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 204 }));
    const repository = createFinanceRepository(mockClient(fetch), 'first-account');
    await repository.recordInvoicePayment({
      id: 'payment-id',
      card_id: 'card-id',
      competence_month: '2026-11',
      amount: 200,
      paid_at: '2026-10-30',
      settleFull: false
    });
    const [url, request] = fetch.mock.calls[0];
    expect(new URL(String(url)).pathname).toBe('/rest/v1/rpc/record_card_invoice_payment');
    expect(JSON.parse(String(request?.body))).toEqual({
      payment_id: 'payment-id', target_card: 'card-id', target_month: '2026-11',
      payment_amount: 200, payment_date: '2026-10-30', settle_full: false
    });
  });

  it('reports cloud errors without returning local data or trying to reseed', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ message: 'Permission denied' }, { status: 403 })
    );
    const repository = createFinanceRepository(mockClient(fetch), 'account');

    await expect(repository.listCategories()).rejects.toThrow('Permission denied');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

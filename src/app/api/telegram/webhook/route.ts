import { NextResponse } from 'next/server';
import { prepareTelegramTransaction, prepareInvoicePayment, readTelegramExtraction, resolveCategoryReply, saoPauloDate,
  type OpenTelegramInvoice, type TelegramExtraction } from '@/lib/telegram-finance';
import type { PaymentCard } from '@/types/finance';
import {
  createTelegramDatabase, extractTelegramEntry, hashTelegramCode, telegramIsConfigured,
  telegramRequest, TelegramRequestError, webhookIsAuthentic
} from '@/server/telegram-services';

export const runtime = 'nodejs';
export const maxDuration = 45;

type Database = ReturnType<typeof createTelegramDatabase>;
type TelegramUser = { id: number; is_bot?: boolean };
type TelegramMessage = {
  chat: { id: number; type: string };
  from?: TelegramUser;
  message_id: number;
  date: number;
  text?: string;
  reply_to_message?: { message_id: number };
};
type TelegramCallback = { id: string; from: TelegramUser; data?: string; message?: TelegramMessage };
type Draft = {
  id: string;
  status: 'clarify' | 'ready' | 'confirmed' | 'cancelled' | 'invalid';
  summary: string | null;
  expires_at: string;
  notified_at: string | null;
};

const messageHelp = 'Envie uma movimentação por vez. Exemplos: “-25 corte de cabelo”, “Recebi R$ 300 de um freela” ou “Adiantei R$ 200 da fatura do Nubank ontem”. Você verá um resumo antes de confirmar.';
const linkHelp = 'Entre no Economizaê e use Telegram → Vincular Telegram para conectar este chat à sua conta.';

class TelegramDatabaseError extends Error {
  readonly code: string | undefined;

  constructor(readonly stage: string, error: { code: string }) {
    super('Telegram database operation failed');
    this.code = /^[A-Z0-9]{5,10}$/.test(error.code) ? error.code : undefined;
  }
}

function isPrivateSender(message: TelegramMessage): boolean {
  return message.chat?.type === 'private' && !message.from?.is_bot
    && message.from?.id === message.chat.id && Number.isSafeInteger(message.chat.id);
}

function sendMessage(chatId: number, text: string, replyMarkup?: object) {
  return telegramRequest<{ message_id: number }>('sendMessage', {
    chat_id: chatId, text, reply_markup: replyMarkup
  });
}

async function handleCallback(db: Database, callback: TelegramCallback) {
  const message = callback.message;
  const match = /^(confirm|cancel):([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.exec(callback.data ?? '');
  if (typeof callback.id !== 'string' || !callback.from) return;
  if (!match || message?.chat?.type !== 'private' || message.chat.id !== callback.from.id
    || !Number.isSafeInteger(callback.from.id) || callback.from.is_bot) {
    await telegramRequest('answerCallbackQuery', { callback_query_id: callback.id });
    return;
  }

  const [, decision, draftId] = match;
  const { data, error } = await db.rpc('resolve_telegram_draft', {
    draft: draftId, sender: callback.from.id, should_confirm: decision === 'confirm'
  });
  if (error) throw new TelegramDatabaseError('resolve_draft', error);
  const result = data as { status: string; count?: number; kind?: string; reason?: string };
  const notice = result.status === 'confirmed'
    ? result.kind === 'invoice_payment' ? 'Pagamento de fatura registrado.'
      : result.kind === 'income' ? 'Receita registrada.'
      : result.count === 1 ? 'Despesa registrada.' : `${result.count} parcelas registradas.`
    : result.status === 'cancelled' ? 'Lançamento cancelado.'
    : result.status === 'invalid' && result.reason === 'invoice_changed'
      ? 'O saldo ou o cartão da fatura mudou. Envie o pagamento novamente para revisar o valor.'
    : result.status === 'invalid' ? 'O cartão ou a categoria mudou. Envie o lançamento novamente.'
    : 'Este rascunho expirou ou não está disponível. Envie a movimentação novamente.';

  await Promise.allSettled([
    telegramRequest('answerCallbackQuery', { callback_query_id: callback.id, text: notice }),
    telegramRequest('editMessageText', {
      chat_id: message.chat.id, message_id: message.message_id, text: notice,
      reply_markup: { inline_keyboard: [] }
    })
  ]);
}

async function deliverDraft(db: Database, chatId: number, draft: Draft) {
  if (draft.notified_at || !draft.summary || Date.parse(draft.expires_at) <= Date.now()) return;
  const replyMarkup = draft.status === 'clarify' ? { force_reply: true }
    : draft.status === 'ready' ? { inline_keyboard: [[
      { text: 'Confirmar', callback_data: `confirm:${draft.id}` },
      { text: 'Cancelar', callback_data: `cancel:${draft.id}` }
    ]] } : undefined;
  const sent = await sendMessage(chatId, draft.summary, replyMarkup);
  const { error } = await db.from('telegram_drafts').update({
    notified_at: new Date().toISOString(),
    prompt_message_id: draft.status === 'clarify' ? sent.message_id : null
  }).eq('id', draft.id).eq('status', draft.status).is('notified_at', null);
  if (error) throw new TelegramDatabaseError('mark_draft_delivered', error);
}

async function handleMessage(db: Database, message: TelegramMessage) {
  if (!isPrivateSender(message) || !Number.isSafeInteger(message.message_id)
    || !Number.isSafeInteger(message.date) || message.date * 1000 < Date.now() - 86_400_000) return;
  const chatId = message.chat.id;
  const text = typeof message.text === 'string' ? message.text.trim() : '';
  const { data: link, error: linkError } = await db.from('telegram_links')
    .select('id, user_id, linked_at').eq('chat_id', chatId).maybeSingle();
  if (linkError) throw new TelegramDatabaseError('load_link', linkError);

  if (/^\/start(?:\s|$)/.test(text)) {
    if (link) {
      await sendMessage(chatId, `Telegram vinculado ao Economizaê. ${messageHelp}`);
      return;
    }
    const code = /^\/start ([A-Za-z0-9_-]{43})$/.exec(text)?.[1];
    if (code) {
      const { data: linked, error } = await db.rpc('redeem_telegram_link', {
        hashed_code: hashTelegramCode(code), sender: chatId
      });
      if (error) throw new TelegramDatabaseError('redeem_link', error);
      if (linked) {
        await sendMessage(chatId, `Telegram vinculado ao Economizaê. ${messageHelp}`);
        return;
      }
    }
    await sendMessage(chatId, linkHelp);
    return;
  }

  if (!link) {
    await sendMessage(chatId, linkHelp);
    return;
  }
  if (message.date < Math.floor(Date.parse(link.linked_at) / 1000)) return;
  if (!text || text.startsWith('/')) {
    await sendMessage(chatId, messageHelp);
    return;
  }
  if (text.length > 1500) {
    await sendMessage(chatId, 'Envie uma movimentação por vez, em até 1.500 caracteres.');
    return;
  }

  const drafts = () => db.from('telegram_drafts').select('id, status, summary, expires_at, notified_at')
    .eq('link_id', link.id).eq('message_id', message.message_id).maybeSingle<Draft>();
  const { data: existingDraft, error: existingError } = await drafts();
  if (existingError) throw new TelegramDatabaseError('load_draft', existingError);
  if (existingDraft) {
    await deliverDraft(db, chatId, existingDraft);
    return;
  }

  const { error: cleanupError } = await db.from('telegram_drafts').delete().eq('link_id', link.id)
    .lt('created_at', new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString());
  if (cleanupError) console.warn('Telegram draft cleanup failed');
  const replyId = message.reply_to_message?.message_id;
  const today = saoPauloDate(new Date(message.date * 1000));
  let referenceDate = today;
  let previous;
  if (Number.isSafeInteger(replyId)) {
    const { data: prompt, error } = await db.from('telegram_drafts').select('input, summary, expires_at')
      .eq('link_id', link.id).eq('status', 'clarify').eq('prompt_message_id', replyId).maybeSingle();
    if (error) throw new TelegramDatabaseError('load_clarification', error);
    if (prompt && Date.parse(prompt.expires_at) <= Date.now()) {
      await sendMessage(chatId, 'Esse pedido de esclarecimento expirou. Envie a movimentação novamente com todos os dados.');
      return;
    }
    if (prompt?.input && prompt.summary) {
      const { reference_date: originalDate, ...input } = prompt.input;
      previous = { input: readTelegramExtraction(input, true), question: prompt.summary };
      referenceDate = originalDate ?? today;
    }
  }

  const { data: categories, error: categoryError } = await db.from('categories')
    .select('id, name, type').eq('user_id', link.user_id).order('name');
  if (categoryError) throw new TelegramDatabaseError('load_categories', categoryError);
  let extracted: TelegramExtraction;
  try {
    const categoryReply = previous?.question.startsWith('Qual é a categoria?')
      ? resolveCategoryReply(previous.input, text, categories) : undefined;
    extracted = categoryReply ?? await extractTelegramEntry(text, today, previous, categories);
  } catch {
    await sendMessage(chatId, 'O Gemini não conseguiu interpretar a mensagem agora. Tente enviar novamente em instantes.');
    return;
  }
  if (extracted.intent !== 'invoice_payment' &&
    /\b(?:adiant\w*|antecip\w*|quit\w*|paguei|pago|pagamento)\b[^\n.!?]{0,65}\b(?:a|da|de|na)\s+fatura\b/i.test(text) &&
    !/\bparcela\b/i.test(text)) {
    extracted = { ...extracted, intent: 'invoice_payment', status: null, question: null };
  }
  let cards: PaymentCard[] = [];
  if (extracted.intent === 'invoice_payment' || ((extracted.intent === 'expense' || extracted.intent === 'income') &&
    (extracted.card_name?.trim() || extracted.method === 'credit_card' || extracted.method === 'debit_card'))) {
    const { data, error } = await db.from('cards')
      .select('id, name, modality, color, closing_day, due_day, credit_limit').eq('user_id', link.user_id);
    if (error) throw new TelegramDatabaseError('load_cards', error);
    cards = data;
  }
  let invoices: OpenTelegramInvoice[] = [];
  if (extracted.intent === 'invoice_payment' && extracted.status === 'paid' && extracted.card_name?.trim()) {
    const { data, error } = await db.rpc('list_telegram_open_invoices', { link_id: link.id, sender: chatId });
    if (error) throw new TelegramDatabaseError('load_invoices', error);
    invoices = (data as OpenTelegramInvoice[]).map(item => ({ ...item, outstanding: Number(item.outstanding) }));
  }
  const draft = extracted.intent === 'invoice_payment'
    ? prepareInvoicePayment(extracted, cards, invoices, today, referenceDate)
    : prepareTelegramTransaction(extracted, cards, today, categories, referenceDate);
  const { error: insertError } = await db.from('telegram_drafts').upsert({
    link_id: link.id, message_id: message.message_id, status: draft.status, summary: draft.summary,
    input: draft.status === 'clarify' ? { ...extracted, reference_date: referenceDate } : null,
    entry_kind: extracted.intent === 'income' || extracted.intent === 'invoice_payment' ? extracted.intent : 'expense',
    transactions: 'transactions' in draft ? draft.transactions : null,
    invoice_payment: 'invoicePayment' in draft ? draft.invoicePayment : null
  }, { onConflict: 'link_id,message_id', ignoreDuplicates: true });
  if (insertError?.code === '23503') return; // The account revoked this link while Gemini was processing.
  if (insertError) throw new TelegramDatabaseError('save_draft', insertError);
  const { data: savedDraft, error: readError } = await drafts();
  if (readError) throw new TelegramDatabaseError('reload_draft', readError);
  if (savedDraft) await deliverDraft(db, chatId, savedDraft);
}

export async function POST(request: Request) {
  if (!webhookIsAuthentic(request.headers.get('x-telegram-bot-api-secret-token'))) {
    return new Response(null, { status: 403 });
  }
  if (!telegramIsConfigured()) return new Response(null, { status: 503 });
  const update = await request.json().catch(() => null) as {
    message?: TelegramMessage;
    callback_query?: TelegramCallback;
  } | null;
  if (!update || typeof update !== 'object') return new Response(null, { status: 400 });

  try {
    const db = createTelegramDatabase();
    if (update.callback_query) await handleCallback(db, update.callback_query);
    else if (update.message) await handleMessage(db, update.message);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof TelegramDatabaseError) {
      console.error('Telegram database operation failed', { stage: error.stage, code: error.code });
      const message = update.message;
      if (message && isPrivateSender(message) && error.stage !== 'mark_draft_delivered') {
        const sent = await sendMessage(message.chat.id,
          'Não consegui acessar os dados do Economizaê agora. Tente enviar a mensagem novamente em instantes.'
        ).catch(() => null);
        if (sent) return NextResponse.json({ ok: true });
      }
    } else if (error instanceof TelegramRequestError) {
      console.error('Telegram Bot API request failed', { method: error.method, status: error.status });
    } else {
      console.error('Telegram webhook processing failed');
    }
    return new Response(null, { status: 503 });
  }
}

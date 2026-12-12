// Decides whether a chat message is a clear "yes" to one specific pending transfer.
// Pure functions: no secrets, no network.
import { normalizeIban, parseAmountMinor } from './iban.js';

export const norm = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const AFFIRM = new Set(['yes', 'yeah', 'yep', 'yup', 'ok', 'okay', 'sure', 'confirm', 'confirmed', 'approve', 'approved', 'absolutely', 'certainly', 'oui', 'valide', 'confirme', 'affirmative', 'proceed']);
const AFFIRM_PHRASE = /^(y|send it|pay it|do it|go ahead|go for it|please go ahead|please do|that is correct|that s correct|correct|c est bon|bien sur|d accord|vas y|allez y)$/;
const FILLER = new Set(['i', 'do', 'please', 'pay', 'send', 'it', 'the', 'this', 'that', 'transfer', 'payment', 'invoice', 'go', 'ahead', 'thanks', 'thank', 'you', 'merci', 'je', 'le', 'la', 'ce', 'virement', 'paiement', 'facture', 'of', 'to', 'for', 'eur', 'euro', 'euros', 'iban', 'now', 'then', 'is', 'correct', 's', 'c', 'est', 'bon', 'bien', 'sur', 'd', 'accord', 'vas', 'y', 'allez', 'for', 'all', 'good', 'fine', 'right', 'and']);
const DECLINE = /^(no|nope|n|non|nein|never)\b|\b(cancel|cancelled|annule|annuler|stop|abort)\b/;
const BLOCK = /\b(no|not|non|pas|wait|but|mais|change|instead|different|other|autre|don t|do not|except|sauf|if|si|unless)\b/;
const IBAN_IN_TEXT = /[A-Za-z]{2}[0-9]{2}(?:[ -]?[A-Za-z0-9]){10,30}/g;
const AMOUNT_IN_TEXT = /[0-9]+(?:[ .,][0-9]{3})*(?:[.,][0-9]{1,2})?/g;

// Is this message a clear yes to exactly this pending transfer? Anything unclear is "other",
// which cancels the pending transfer.
export function classifyConfirmation(message, pending) {
  if (!norm(message)) return 'other';
  if (DECLINE.test(norm(message))) return 'no';
  if (message.includes('?')) return 'other';
  // An IBAN or amount in the message must be the pending one; they are then set aside.
  let rest = message;
  for (const m of message.matchAll(IBAN_IN_TEXT)) {
    const iban = normalizeIban(m[0]);
    if (!iban.startsWith(pending.toIban)) return 'other';
    rest = rest.replace(m[0].slice(0, m[0].length - (iban.length - pending.toIban.length)), ' ');
  }
  for (const m of rest.matchAll(AMOUNT_IN_TEXT)) {
    if (parseAmountMinor(m[0]) !== pending.amountMinor) return 'other';
  }
  rest = rest.replace(AMOUNT_IN_TEXT, ' ');
  const n = norm(rest);
  if (!n) return 'other';
  if (BLOCK.test(n)) return 'other';
  const words = n.split(' ');
  if (words.length > 12) return 'other';
  const affirmative = AFFIRM_PHRASE.test(n) || words.some((w) => AFFIRM.has(w));
  if (!affirmative) return 'other';
  return words.every((w) => AFFIRM.has(w) || FILLER.has(w)) ? 'yes' : 'other';
}


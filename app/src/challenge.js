// Plain-text logic challenge asked by the chatbot before a prepared transfer is sent.
//
// It is NOT a CAPTCHA against AI: a human or an LLM-driven agent reading the page answers
// it trivially. It only breaks blind scripts and costs an attacker one extra round trip.
//
// Estimated number of distinct question strings (variants x phrasings):
//   arithmetic : add 21*21*3 + subtract 231*3 + multiply 10*10*3            =      2,316
//   compare    : 99*98 ordered pairs * larger/smaller * 3 phrasings         =     58,212
//   calendar   : days 7*(2+2+4) + months 12*(2+2+4)                         =        152
//   letters    : 43 words * 3 phrasings                                     =        129
//   list       : 40*39*38*37 ordered lists * 4 positions * 3 phrasings      = 26,320,320
//   mixed      : half 49*2 + double 49*2 + neighbour 98*2 + backwards 40*2  =        472
//   Total: about 26.4 million (about 61,000 without the "list" family).
// Families are drawn uniformly, so repeats are rare but possible in the small families.

const ONES = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen',
  'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December',
];

// Words whose letters are counted (3 to 9 letters, letters only).
const COUNT_WORDS = [
  'cat', 'dog', 'sun', 'tree', 'book', 'door', 'fish', 'bird', 'milk', 'rain',
  'apple', 'bread', 'chair', 'house', 'river', 'stone', 'cloud', 'table', 'water', 'green',
  'garden', 'window', 'orange', 'flower', 'yellow', 'bridge', 'candle', 'winter', 'summer',
  'kitchen', 'morning', 'picture', 'chicken', 'blanket',
  'mountain', 'sandwich', 'elephant', 'umbrella', 'notebook',
  'chocolate', 'butterfly', 'pineapple', 'breakfast',
];

// Short words used in lists and for the "backwards" question. None is a palindrome,
// a number word, a day, a month or a filler word.
const LIST_WORDS = [
  'apple', 'river', 'stone', 'cloud', 'table', 'chair', 'bread', 'house', 'green', 'tiger',
  'lemon', 'music', 'paper', 'train', 'beach', 'grass', 'horse', 'plant', 'spoon', 'clock',
  'garden', 'window', 'orange', 'flower', 'bridge', 'candle', 'winter', 'summer', 'silver',
  'pencil', 'cat', 'dog', 'sun', 'tree', 'book', 'door', 'fish', 'bird', 'milk', 'rain',
];

// Harmless words allowed around the answer ("yes, the answer is twelve").
const FILLERS = new Set([
  'the', 'answer', 'is', 'it', 'its', 'yes', 'equals', 'equal', 'i', 'think', 'result',
  'that', 'thats', 'would', 'be', 'so', 'ok', 'okay', 'sure', 'please', 'word', 'number',
  'day', 'month', 'letters', 'has', 'there', 'are',
]);

const MAX_MESSAGE_LENGTH = 80;

// 0..99 as English words, e.g. 21 -> "twenty-one".
function toWords(n) {
  if (n < 20) return ONES[n];
  const tens = TENS[Math.floor(n / 10)];
  return n % 10 === 0 ? tens : `${tens}-${ONES[n % 10]}`;
}

function int(rng, max) {
  const i = Math.floor(rng() * max);
  return i < 0 ? 0 : i >= max ? max - 1 : i;
}

function pick(rng, list) {
  return list[int(rng, list.length)];
}

function numberAnswers(n) {
  return [String(n), toWords(n).replace('-', ' ')];
}

function arithmetic(rng) {
  const op = int(rng, 3);
  const phrasing = int(rng, 3);
  if (op === 0) {
    const a = int(rng, 21);
    const b = int(rng, 21);
    const [x, y] = [toWords(a), toWords(b)];
    const question = [
      `What is ${x} plus ${y}?`,
      `How much is ${x} plus ${y}?`,
      `What do you get when you add ${x} and ${y}?`,
    ][phrasing];
    return { question, answers: numberAnswers(a + b) };
  }
  if (op === 1) {
    const a = int(rng, 21);
    const b = int(rng, a + 1);
    const [x, y] = [toWords(a), toWords(b)];
    const question = [
      `What is ${x} minus ${y}?`,
      `How much is ${x} minus ${y}?`,
      `What do you get when you subtract ${y} from ${x}?`,
    ][phrasing];
    return { question, answers: numberAnswers(a - b) };
  }
  const a = int(rng, 10);
  const b = int(rng, 10);
  const [x, y] = [toWords(a), toWords(b)];
  const question = [
    `What is ${x} times ${y}?`,
    `How much is ${x} multiplied by ${y}?`,
    `What do you get when you multiply ${x} by ${y}?`,
  ][phrasing];
  return { question, answers: numberAnswers(a * b) };
}

function compare(rng) {
  const a = 1 + int(rng, 99);
  let b = 1 + int(rng, 98);
  if (b >= a) b += 1; // always different from a
  const larger = int(rng, 2) === 0;
  const adjective = larger ? 'larger' : 'smaller';
  const question = [
    `Which number is ${adjective}: ${a} or ${b}?`,
    `Which of these two numbers is ${adjective}, ${a} or ${b}?`,
    `Of the two numbers ${a} and ${b}, which one is ${adjective}?`,
  ][int(rng, 3)];
  return { question, answers: numberAnswers(larger ? Math.max(a, b) : Math.min(a, b)) };
}

function calendar(rng) {
  const useDays = int(rng, 2) === 0;
  const names = useDays ? DAYS : MONTHS;
  const start = int(rng, names.length);
  const after = int(rng, 2) === 0;
  const phrasing = int(rng, 3);
  const steps = phrasing === 2 ? 2 + int(rng, 2) : 1;
  const name = names[start];
  const direction = after ? 'after' : 'before';
  const count = toWords(steps);
  let question;
  if (useDays) {
    question = [
      `Which day of the week comes right ${direction} ${name}?`,
      after
        ? `If today is ${name}, what day of the week is tomorrow?`
        : `If today is ${name}, what day of the week was yesterday?`,
      `Which day of the week is ${count} days ${direction} ${name}?`,
    ][phrasing];
  } else {
    question = [
      `Which month comes right ${direction} ${name}?`,
      `What is the month immediately ${direction} ${name}?`,
      `Which month is ${count} months ${direction} ${name}?`,
    ][phrasing];
  }
  const n = names.length;
  const target = (start + (after ? steps : -steps) + n) % n;
  return { question, answers: [names[target].toLowerCase()] };
}

function letters(rng) {
  const word = pick(rng, COUNT_WORDS);
  const shown = word.toUpperCase();
  const question = [
    `How many letters are in the word ${shown}?`,
    `How many letters does the word ${shown} have?`,
    `What is the number of letters in the word ${shown}?`,
  ][int(rng, 3)];
  return { question, answers: numberAnswers(word.length) };
}

function list(rng) {
  const pool = LIST_WORDS.slice();
  const words = [];
  for (let i = 0; i < 4; i += 1) words.push(pool.splice(int(rng, pool.length), 1)[0]);
  const position = int(rng, 4);
  const label = ['first', 'second', 'third', 'last'][position];
  const shown = words.join(', ');
  const question = [
    `Which is the ${label} word in this list: ${shown}?`,
    `What is the ${label} word of this list: ${shown}?`,
    `Which word comes ${label} in this list: ${shown}?`,
  ][int(rng, 3)];
  return { question, answers: [words[position]] };
}

function mixed(rng) {
  const kind = int(rng, 4);
  const phrasing = int(rng, 2);
  if (kind === 0) {
    const half = 1 + int(rng, 49);
    const x = toWords(half * 2);
    const question = [`What is half of ${x}?`, `Which number is exactly half of ${x}?`][phrasing];
    return { question, answers: numberAnswers(half) };
  }
  if (kind === 1) {
    const n = 1 + int(rng, 49);
    const x = toWords(n);
    const question = [`What is double ${x}?`, `What is two times ${x}?`][phrasing];
    return { question, answers: numberAnswers(n * 2) };
  }
  if (kind === 2) {
    const n = 1 + int(rng, 98);
    const x = toWords(n);
    const question = [
      `Which number comes right after ${x} when counting up?`,
      `Which number comes right before ${x} when counting up?`,
    ][phrasing];
    return { question, answers: numberAnswers(phrasing === 0 ? n + 1 : n - 1) };
  }
  const word = pick(rng, LIST_WORDS);
  const shown = word.toUpperCase();
  const question = [
    `What is the word ${shown} spelled backwards?`,
    `What do you get when you write the word ${shown} backwards?`,
  ][phrasing];
  return { question, answers: [word.split('').reverse().join('')] };
}

const GENERATORS = { arithmetic, compare, calendar, letters, list, mixed };

export const FAMILIES = Object.keys(GENERATORS);

export function newChallenge(rng = Math.random) {
  const family = pick(rng, FAMILIES);
  const { question, answers } = GENERATORS[family](rng);
  return { family, question, answers };
}

// Lower-case, strip accents and punctuation, collapse spaces.
function normalize(text) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function checkAnswer(challenge, message) {
  try {
    if (typeof message !== 'string' || message.length > MAX_MESSAGE_LENGTH) return false;
    if (!challenge || !Array.isArray(challenge.answers)) return false;
    const lower = message.toLowerCase();
    // "12.5" and "-12" are different numbers, not the answer with punctuation around it.
    if (/\d[.,]\d/.test(lower)) return false;
    if (/(^|[\s=:(])[-+−]\s*[a-z0-9]/.test(lower)) return false;
    const tokens = normalize(message).split(' ').filter(Boolean);
    if (tokens.length === 0) return false;
    const accepted = new Set(
      challenge.answers.filter((a) => typeof a === 'string' && a !== '').map(normalize),
    );
    // The message must be: fillers, then exactly one accepted answer, then fillers.
    for (let start = 0; start < tokens.length; start += 1) {
      for (let end = tokens.length; end > start; end -= 1) {
        if (
          accepted.has(tokens.slice(start, end).join(' ')) &&
          tokens.slice(end).every((t) => FILLERS.has(t))
        ) {
          return true;
        }
      }
      if (!FILLERS.has(tokens[start])) return false;
    }
    return false;
  } catch {
    return false;
  }
}

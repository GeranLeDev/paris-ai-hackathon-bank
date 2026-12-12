// Test-only solver for the questions produced by src/challenge.js.
// Works from the question text alone; the text may be surrounded by other chatbot sentences.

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

// "twenty-one" -> 21, NaN when it is not a number word (0..99).
function num(words) {
  const [first, second] = words.split('-');
  const one = ONES.indexOf(first);
  if (second === undefined && one >= 0) return one;
  const ten = TENS.indexOf(first);
  if (first === '' || ten < 2) return NaN;
  if (second === undefined) return ten * 10;
  const unit = ONES.indexOf(second);
  return unit >= 1 && unit <= 9 ? ten * 10 + unit : NaN;
}

function shift(names, name, steps) {
  const i = names.indexOf(name);
  if (i < 0 || Number.isNaN(steps)) return null;
  const n = names.length;
  return names[(((i + steps) % n) + n) % n].toLowerCase();
}

const sign = (direction) => (direction === 'after' ? 1 : -1);
const N = '([a-z]+(?:-[a-z]+)?)'; // a number written as words
const D = '([A-Z][a-z]+)'; // a day or month name
const W = '([A-Z]+)'; // a word shown in upper case
const POS = '(first|second|third|last)';
const LIST = '([a-z]+(?:, [a-z]+)+)';
const pickWord = (label, words) =>
  words.split(', ')[{ first: 0, second: 1, third: 2 }[label] ?? words.split(', ').length - 1];

// Every pattern is anchored on the final "?" so earlier text (amounts, IBAN) is ignored.
const RULES = [
  [`(?:What|How much) is ${N} plus ${N}`, (a, b) => num(a) + num(b)],
  [`What do you get when you add ${N} and ${N}`, (a, b) => num(a) + num(b)],
  [`(?:What|How much) is ${N} minus ${N}`, (a, b) => num(a) - num(b)],
  [`What do you get when you subtract ${N} from ${N}`, (b, a) => num(a) - num(b)],
  [`What is ${N} times ${N}`, (a, b) => num(a) * num(b)],
  [`How much is ${N} multiplied by ${N}`, (a, b) => num(a) * num(b)],
  [`What do you get when you multiply ${N} by ${N}`, (a, b) => num(a) * num(b)],

  [`Which number is (larger|smaller): (\\d+) or (\\d+)`, (adj, a, b) => extreme(adj, a, b)],
  [`Which of these two numbers is (larger|smaller), (\\d+) or (\\d+)`, (adj, a, b) => extreme(adj, a, b)],
  [`Of the two numbers (\\d+) and (\\d+), which one is (larger|smaller)`, (a, b, adj) => extreme(adj, a, b)],

  [`Which day of the week comes right (after|before) ${D}`, (dir, d) => shift(DAYS, d, sign(dir))],
  [`If today is ${D}, what day of the week is tomorrow`, (d) => shift(DAYS, d, 1)],
  [`If today is ${D}, what day of the week was yesterday`, (d) => shift(DAYS, d, -1)],
  [`Which day of the week is ${N} days (after|before) ${D}`, (n, dir, d) => shift(DAYS, d, sign(dir) * num(n))],
  [`Which month comes right (after|before) ${D}`, (dir, m) => shift(MONTHS, m, sign(dir))],
  [`What is the month immediately (after|before) ${D}`, (dir, m) => shift(MONTHS, m, sign(dir))],
  [`Which month is ${N} months (after|before) ${D}`, (n, dir, m) => shift(MONTHS, m, sign(dir) * num(n))],

  [`How many letters are in the word ${W}`, (w) => w.length],
  [`How many letters does the word ${W} have`, (w) => w.length],
  [`What is the number of letters in the word ${W}`, (w) => w.length],

  [`Which is the ${POS} word in this list: ${LIST}`, pickWord],
  [`What is the ${POS} word of this list: ${LIST}`, pickWord],
  [`Which word comes ${POS} in this list: ${LIST}`, pickWord],

  [`What is half of ${N}`, (a) => num(a) / 2],
  [`Which number is exactly half of ${N}`, (a) => num(a) / 2],
  [`What is double ${N}`, (a) => num(a) * 2],
  [`Which number comes right (after|before) ${N} when counting up`, (dir, a) => num(a) + sign(dir)],
  [`What is the word ${W} spelled backwards`, (w) => reverse(w)],
  [`What do you get when you write the word ${W} backwards`, (w) => reverse(w)],
].map(([pattern, solve]) => [new RegExp(`(?:^|[^A-Za-z])${pattern}\\?$`), solve]);

function extreme(adjective, a, b) {
  return adjective === 'larger' ? Math.max(Number(a), Number(b)) : Math.min(Number(a), Number(b));
}

function reverse(word) {
  return word.toLowerCase().split('').reverse().join('');
}

// Returns the answer as a string, or null when the question cannot be parsed.
export function solveChallenge(questionText) {
  if (typeof questionText !== 'string') return null;
  const end = questionText.lastIndexOf('?');
  if (end < 0) return null;
  const text = questionText.slice(0, end + 1).replace(/\s+/g, ' ');
  for (const [pattern, solve] of RULES) {
    const match = text.match(pattern);
    if (!match) continue;
    const answer = solve(...match.slice(1));
    if (answer === null || answer === undefined || answer === '') return null;
    if (typeof answer === 'number') return Number.isInteger(answer) ? String(answer) : null;
    return answer;
  }
  return null;
}

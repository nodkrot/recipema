// Fields searched, highest score first: the title, then the description, then everything else.
const FIELDS = [
  [8, (recipe) => [recipe.name]],
  [4, (recipe) => [recipe.description]],
  [2, (recipe) => recipe.tags],
  [2, (recipe) => (recipe.ingredients || []).map((ingredient) => ingredient?.name)],
  [1, (recipe) => (recipe.directions || []).map((direction) => direction?.text)]
];

// A misspelled match counts for less than the same match spelled right.
const TYPO_FACTOR = 0.4;
// Shorter stems are too often one letter away from another word (торт/тертый, курица/корица).
const MIN_LENGTH_EXTRA_LETTER = 5;
const MIN_LENGTH_WRONG_LETTER = 6;

const STOP_WORDS = new Set(["и", "с", "со", "в", "во", "на", "из", "для", "по", "к", "от"]);

const ENDINGS =
  /(?:ами|ями|ого|его|ому|ему|ыми|ими|ов|ев|ой|ей|ам|ям|ах|ях|ом|ем|ый|ий|ая|яя|ое|ее|ые|ие|ую|юю|ых|их|ым|им|[аоеыиуюяйь])$/;

// Latin letters that look Cyrillic: some saved recipes have "Aвокадо" with a Latin "A".
const LOOKALIKES = { a: "а", c: "с", e: "е", k: "к", m: "м", o: "о", p: "р", t: "т", x: "х" };

// Unrelated words that start alike get a "_" so one doesn't find the other: слива/сливочный,
// печень/печенье, мед/медленно.
function separate(word) {
  return word
    .replace(/^слив(?=к|ок|оч)/, "сл_в")
    .replace(/^печень(?=[ея])/, "печ_нь")
    .replace(/^мед(?=л)/, "м_д");
}

function splitWords(text) {
  const words =
    (text || "")
      .toLowerCase()
      .replace(/ё/g, "е")
      .match(/[\p{L}\p{N}]+/gu) || [];
  return words.map((word) =>
    /[а-я]/.test(word)
      ? separate(word.replace(/[acekmoptx]/g, (letter) => LOOKALIKES[letter]))
      : word
  );
}

/**
 * Evens out sounds that change between word forms (огурец/огурцы, яйцо/яиц, курица/куриный), and
 * "картошка", which recipes call "картофель". "Авакадо" is a common misspelling.
 */
function fold(word) {
  return word
    .replace(/ец$/, "ц")
    .replace(/^яиц/, "яйц")
    .replace(/иц/, "ин")
    .replace(/^картошк/, "картоф")
    .replace(/^авак/, "авок");
}

/** Drops a Russian ending, keeping at least three letters. */
function stem(word) {
  const folded = fold(word);
  // The second try is for short words that only look like they have a long ending ("плов").
  const candidates = [folded.replace(ENDINGS, ""), folded.replace(/[аоеыиуюяйь]$/, "")];
  return candidates.find((candidate) => candidate.length >= 3) || folded;
}

/** Whether `longer` is `shorter` with one letter added, not at either end. */
function hasExtraLetter(longer, shorter) {
  if (longer.length !== shorter.length + 1 || longer.at(-1) !== shorter.at(-1)) return false;
  let i = 0;
  while (i < shorter.length && longer[i] === shorter[i]) i++;
  return i > 0 && longer.slice(i + 1) === shorter.slice(i);
}

/** Whether two stems differ by one wrong letter or two swapped ones, not at either end. */
function hasWrongLetter(a, b) {
  if (a.length !== b.length || a[0] !== b[0] || a.at(-1) !== b.at(-1)) return false;
  const wrong = [...a].flatMap((letter, i) => (letter === b[i] ? [] : [i]));
  const [i, j] = wrong;
  return (
    wrong.length === 1 || (wrong.length === 2 && j === i + 1 && a[i] === b[j] && a[j] === b[i])
  );
}

/** Prepares recipes for searchRecipes, so typing doesn't split every text again. */
export function indexRecipes(recipes) {
  return recipes.map((recipe) => ({
    recipe,
    fields: FIELDS.map(([weight, getTexts]) => {
      const words = new Set((getTexts(recipe) || []).flatMap(splitWords));
      return {
        weight,
        words: Array.from(words, (word) => ({ word, folded: fold(word), root: stem(word) }))
      };
    })
  }));
}

/** The weight of the best field with a matching word, for each recipe (0 when there is none). */
function scoreWord(index, matches) {
  return index.map(({ fields }) => fields.find(({ words }) => words.some(matches))?.weight || 0);
}

/**
 * Best matches first; every word of the query must appear somewhere in the recipe, in any form
 * ("мука яйца" finds "Муки" and "Яйцо"). Equal matches keep the order of the index.
 */
export function searchRecipes(index, query) {
  const allWords = splitWords(query);
  const contentWords = allWords.filter((word) => !STOP_WORDS.has(word));
  const queryWords = contentWords.length ? contentWords : allWords;
  if (!queryWords.length) return [];

  const wordScores = queryWords.map((queryWord) => {
    const root = stem(queryWord);
    // The word as typed is matched too, for one that is still being typed ("огуре").
    const scores = scoreWord(
      index,
      ({ word, folded }) => word.startsWith(queryWord) || folded.startsWith(root)
    );

    // Typos count between whole stems and never in the last letter: цветная isn't "цвета". A wrong
    // letter is only considered when nothing matches as typed, since корочка isn't "комочка".
    const found = scores.some(Boolean);
    const typoScores = scoreWord(
      index,
      (word) =>
        (root.length >= MIN_LENGTH_EXTRA_LETTER &&
          (hasExtraLetter(word.root, root) || hasExtraLetter(root, word.root))) ||
        (!found && root.length >= MIN_LENGTH_WRONG_LETTER && hasWrongLetter(word.root, root))
    );
    return scores.map((score, i) => Math.max(score, typoScores[i] * TYPO_FACTOR));
  });

  return index
    .map(({ recipe }, i) => {
      const scores = wordScores.map((word) => word[i]);
      return { recipe, score: scores.every(Boolean) ? scores.reduce((a, b) => a + b) : 0 };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ recipe }) => recipe);
}

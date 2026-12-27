// Fields searched, most telling first: a hit in the name outranks one in the steps.
const FIELDS = [
  [8, (recipe) => [recipe.name]],
  [4, (recipe) => recipe.tags],
  [2, (recipe) => (recipe.ingredients || []).map((ingredient) => ingredient?.name)],
  [
    1,
    (recipe) => [
      recipe.description,
      ...(recipe.directions || []).map((direction) => direction?.text)
    ]
  ]
];

// A misspelled match counts for less than the same match spelled right.
const TYPO_FACTOR = 0.4;

const STOP_WORDS = new Set(["и", "с", "со", "в", "во", "на", "из", "для", "по", "к", "от"]);

const ENDINGS =
  /(?:ами|ями|ого|его|ому|ему|ыми|ими|ов|ев|ой|ей|ам|ям|ах|ях|ом|ем|ый|ий|ая|яя|ое|ее|ые|ие|ую|юю|ых|их|ым|им|[аоеыиуюяйь])$/;

// Latin letters that look Cyrillic: some saved recipes have "Aвокадо" with a Latin "A".
const LOOKALIKES = { a: "а", c: "с", e: "е", k: "к", m: "м", o: "о", p: "р", t: "т", x: "х" };

function splitWords(text) {
  const words =
    (text || "")
      .toLowerCase()
      .replace(/ё/g, "е")
      .match(/[\p{L}\p{N}]+/gu) || [];
  return words.map((word) =>
    /[а-я]/.test(word) ? word.replace(/[acekmoptx]/g, (letter) => LOOKALIKES[letter]) : word
  );
}

/**
 * Evens out sounds that change between word forms (огурец/огурцы, яйцо/яиц, курица/куриный), and
 * "картошка", which recipes call "картофель".
 */
function fold(word) {
  return word
    .replace(/ец$/, "ц")
    .replace(/^яиц/, "яйц")
    .replace(/иц/, "ин")
    .replace(/^картошк/, "картоф");
}

/** Drops a Russian ending, keeping at least three letters. */
function stem(word) {
  const folded = fold(word);
  // The second try is for short words that only look like they have a long ending ("плов").
  const candidates = [folded.replace(ENDINGS, ""), folded.replace(/[аоеыиуюяйь]$/, "")];
  return candidates.find((candidate) => candidate.length >= 3) || folded;
}

/** Whether `word` starts with `prefix`, give or take one wrong, missing, extra or swapped letter. */
function startsWithTypo(word, prefix) {
  let i = 0;
  while (i < prefix.length && word[i] === prefix[i]) i++;
  // Typos in the first letter are rare, and allowing them matches unrelated words.
  if (i === 0) return false;
  const rest = prefix.slice(i + 1);
  return (
    word.startsWith(rest, i + 1) ||
    word.startsWith(rest, i) ||
    word.startsWith(prefix.slice(i), i + 1) ||
    (word[i] === prefix[i + 1] &&
      word[i + 1] === prefix[i] &&
      word.startsWith(prefix.slice(i + 2), i + 2))
  );
}

/** Prepares recipes for searchRecipes, so typing doesn't split every text again. */
export function indexRecipes(recipes) {
  return recipes.map((recipe) => ({
    recipe,
    fields: FIELDS.map(([weight, getTexts]) => {
      const words = new Set((getTexts(recipe) || []).flatMap(splitWords));
      return { weight, words: Array.from(words, (word) => ({ word, folded: fold(word) })) };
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

    // One letter off is often another word when the word is short (курица/корица), so short words
    // are only treated as misspelled when nothing matches them as typed.
    const minLength = scores.some(Boolean) ? 6 : 4;
    if (root.length < minLength) return scores;
    const typoScores = scoreWord(index, ({ folded }) => startsWithTypo(folded, root));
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

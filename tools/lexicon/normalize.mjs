/*
 * Match keys for the lexicon. Deliberately mirrors the game's leniency — case,
 * accents, punctuation, a leading article, "&"/"and", plural/singular, two words
 * written as one, St/Saint — so a shard key and a typed answer meet at the same
 * string. Kept dependency-free so the builder and the browser agree.
 */
export function normalizeKey(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/&/g, " and ")
    .replace(/['’]s\b/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const ARTICLES = ["the ", "a ", "an "];

function singularForms(word) {
  const out = new Set();
  if (word.endsWith("ies") && word.length > 4) out.add(`${word.slice(0, -3)}y`);
  if (word.endsWith("es") && word.length > 4) out.add(word.slice(0, -2));
  if (word.endsWith("s") && word.length > 3 && !word.endsWith("ss")) out.add(word.slice(0, -1));
  return out;
}

function pluralForms(word) {
  const out = new Set();
  if (/(s|x|z|ch|sh)$/.test(word)) out.add(`${word}es`);
  else if (/[^aeiou]y$/.test(word)) out.add(`${word.slice(0, -1)}ies`);
  else out.add(`${word}s`);
  return out;
}

/* All keys an item answers to. The first entry is always the canonical key. */
export function keysFor(label) {
  const base = normalizeKey(label);
  if (!base) return [];
  const out = new Set([base]);
  let stripped = base;
  for (const article of ARTICLES) {
    if (stripped.startsWith(article) && stripped.length > article.length + 1) {
      stripped = stripped.slice(article.length);
      out.add(stripped);
    }
  }
  for (const form of [...out]) {
    for (const variant of singularForms(form)) out.add(variant);
    if (!form.endsWith("s")) for (const variant of pluralForms(form)) out.add(variant);
    if (form.includes(" ")) {
      const joined = form.replace(/ /g, "");
      if (joined.length >= 6) out.add(joined);
    }
    const expanded = form.replace(/^st /, "saint ").replace(/^ste /, "sainte ").replace(/^mt /, "mount ");
    if (expanded !== form) out.add(expanded);
    const contracted = form.replace(/^saint /, "st ").replace(/^mount /, "mt ");
    if (contracted !== form) out.add(contracted);
  }
  return [...out].filter((key) => key.length >= 2 && key.length <= 48);
}

/* Keys a typed answer may be looked up under (canonical first). */
export function lookupKeys(input) {
  return keysFor(input);
}

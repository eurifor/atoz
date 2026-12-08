/*
 * EVIDENCE: an interface, and the honest stub behind it.
 *
 * A judge's opinion is not evidence. The acceptance rule wants a lookup that
 * says "this term really does belong to this category" from a source that is not
 * a model. This module is that seam:
 *
 *   { found, source, detail }   found=true means a source vouched for the term.
 *
 * The datasets on this machine cannot answer that question cheaply right now.
 * `out/wikidata/wikidata.sqlite` holds 16 GB of `wd_label(qid, label)` with an
 * index on the qid only, so looking a term up by label would scan the table; the
 * lexicon shards under `out/lexicon/<version>/` are assignment builds, not a
 * published lookup, and reading them here would silently duplicate the release
 * format. So the default source is the stub: it never claims evidence.
 *
 * A real source is one function. Register it and the verifier starts recording
 * what it found in every proposal's provenance. `createJsonEvidence()` exists so
 * a hand-curated or exported index can be dropped in without touching the
 * verifier: it reads `{ "<term>": ["<category>", ...] }` from JSON, and reports
 * "no evidence" (not an error) when the file is absent.
 */
import { readFileSync } from "node:fs";
import { resolvePath } from "./util.mjs";

/** The stub: no source, no claim. */
export const noEvidence = {
  name: "stub",
  describe: () => "stub: no local evidence source (Wikidata has no label index; lexicon shards are build output)",
  lookup: async () => ({ found: false, source: "none", detail: "no evidence source configured" })
};

/**
 * A tiny JSON index: { "cobblestone": ["rocks", "construction"] }. Absent file =
 * no evidence, never a crash: a missing dataset must not stop a review run.
 */
export function createJsonEvidence(path) {
  const full = resolvePath(path);
  let index = null;
  let loadError = null;
  const load = () => {
    if (index || loadError) return;
    try {
      index = JSON.parse(readFileSync(full, "utf8"));
    } catch (err) {
      index = {};
      loadError = err.code === "ENOENT" ? "file not found" : err.message;
    }
  };
  return {
    name: `json:${path}`,
    describe: () => (loadError ? `json(${path}): ${loadError}` : `json(${path})`),
    lookup: async ({ category, term }) => {
      load();
      if (loadError) return { found: false, source: "none", detail: loadError };
      const categories = index[String(term || "").toLowerCase()];
      if (!Array.isArray(categories) || !categories.length) {
        return { found: false, source: "none", detail: "term not in index" };
      }
      const hit = category ? categories.includes(category) : true;
      return {
        found: hit,
        source: `json:${path}`,
        detail: hit ? `listed under ${category}` : `listed under ${categories.join(", ")}, not ${category}`
      };
    }
  };
}

/**
 * Compose sources in order; the first that finds evidence wins, so a cheap local
 * index can sit in front of an expensive remote lookup later.
 */
export function createEvidence(sources = [noEvidence]) {
  const list = sources.length ? sources : [noEvidence];
  return {
    describe: () => list.map((source) => source.describe()).join(" · "),
    async lookup(query) {
      for (const source of list) {
        const result = await source.lookup(query);
        if (result && result.found) return { ...result, checked: list.length };
      }
      return { found: false, source: "none", detail: "no source had this term", checked: list.length };
    }
  };
}

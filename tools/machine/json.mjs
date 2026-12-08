/*
 * Defensive JSON: models are asked for strict JSON, but the endpoint never has
 * to support JSON mode. We slice a fenced block or the outermost object out of
 * prose, parse it, and then validate against a schema from config/schema.json.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "./util.mjs";

let schemas = null;
export function loadSchemas() {
  if (!schemas) schemas = JSON.parse(readFileSync(resolve(ROOT, "config/schema.json"), "utf8"));
  return schemas;
}

/** Try the whole string, then a fenced block, then the outermost { } or [ ]. */
export function extractJson(text) {
  if (typeof text !== "string") return { ok: false, error: "empty response" };
  const source = text.trim();
  if (!source) return { ok: false, error: "empty response" };
  const candidates = [];
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push({ text: fenced[1].trim(), mode: "fenced" });
  candidates.push({ text: source, mode: "strict" });
  const first = source.search(/[{[]/);
  if (first >= 0) {
    const open = source[first];
    const close = open === "{" ? "}" : "]";
    const last = source.lastIndexOf(close);
    if (last > first) candidates.push({ text: source.slice(first, last + 1), mode: "sliced" });
  }
  for (const candidate of candidates) {
    try {
      return { ok: true, data: JSON.parse(candidate.text), mode: candidate.mode };
    } catch {
      /* try the next shape */
    }
  }
  return { ok: false, error: "not JSON" };
}

const typeOf = (value) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

const matchesType = (value, type) => {
  if (type === "integer") return Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "object") return typeOf(value) === "object" && typeOf(value) !== "array";
  if (type === "array") return Array.isArray(value);
  return typeOf(value) === type;
};

/**
 * A deliberately small JSON Schema subset: type, enum, required, properties,
 * patternProperties, additionalProperties, items, min/max Items, min/maxLength,
 * min/maximum, min/maxProperties. That is everything the machine's prompts ask
 * for, and no dependency is needed to check it.
 */
export function validateValue(value, schema, path = "$") {
  const errors = [];
  if (!schema || typeof schema !== "object") return errors;
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => matchesType(value, type))) {
      errors.push(`${path}: expected ${types.join("|")}, got ${typeOf(value)}`);
      return errors;
    }
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: expected one of ${schema.enum.join(", ")}`);
  }
  if (typeof value === "string") {
    if (schema.minLength != null && value.length < schema.minLength) errors.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength != null && value.length > schema.maxLength) errors.push(`${path}: longer than ${schema.maxLength}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: does not match ${schema.pattern}`);
  }
  if (typeof value === "number") {
    if (schema.minimum != null && value < schema.minimum) errors.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum != null && value > schema.maximum) errors.push(`${path}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) errors.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems != null && value.length > schema.maxItems) errors.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((item, index) => errors.push(...validateValue(item, schema.items, `${path}[${index}]`)));
  }
  if (typeOf(value) === "object") {
    const keys = Object.keys(value);
    if (schema.minProperties != null && keys.length < schema.minProperties) errors.push(`${path}: fewer than ${schema.minProperties} keys`);
    if (schema.maxProperties != null && keys.length > schema.maxProperties) errors.push(`${path}: more than ${schema.maxProperties} keys`);
    for (const key of schema.required || []) {
      if (!(key in value)) errors.push(`${path}.${key}: required`);
    }
    const patterns = Object.entries(schema.patternProperties || {});
    for (const key of keys) {
      const exact = schema.properties?.[key];
      if (exact) {
        errors.push(...validateValue(value[key], exact, `${path}.${key}`));
        continue;
      }
      const patterned = patterns.find(([pattern]) => new RegExp(pattern).test(key));
      if (patterned) {
        errors.push(...validateValue(value[key], patterned[1], `${path}.${key}`));
        continue;
      }
      if (schema.additionalProperties === false) errors.push(`${path}.${key}: not allowed`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        errors.push(...validateValue(value[key], schema.additionalProperties, `${path}.${key}`));
      }
    }
  }
  return errors;
}

/** Parse then validate. `ok` is true only when both succeed. */
export function parseAndValidate(text, schemaName) {
  const schema = loadSchemas()[schemaName];
  if (!schema) throw new Error(`unknown schema: ${schemaName}`);
  const parsed = extractJson(text);
  if (!parsed.ok) return { ok: false, error: parsed.error, data: null, errors: [parsed.error] };
  const errors = validateValue(parsed.data, schema);
  return { ok: errors.length === 0, error: errors[0] || null, data: parsed.data, errors, mode: parsed.mode };
}

/** A short, model-facing description of what went wrong, for the repair retry. */
export function repairNote(schemaName, errors) {
  return `Your previous reply was rejected. Return ONLY a JSON object matching the "${schemaName}" schema from the request, with no prose and no code fences. Problems: ${errors.slice(0, 6).join("; ")}`;
}

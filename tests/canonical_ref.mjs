// Reference canonical JSON digest. Usage: node canonical_ref.mjs file.json [...]
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new TypeError("only safe integers have a canonical form");
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const members = Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${members.join(",")}}`;
  }
  throw new TypeError(`${typeof value} has no canonical form`);
}

export function bundleDigest(bundle) {
  const { digest, ...body } = bundle;
  return createHash("sha256").update(canonicalJson(body), "utf8").digest("hex");
}

console.log(JSON.stringify(process.argv.slice(2).map((path) => bundleDigest(JSON.parse(readFileSync(path, "utf8"))))));

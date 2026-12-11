// The generated ER diagram and role matrix must match the migrated schema.
import { it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { generate } from "../scripts/generate-docs.mjs";

it("docs/architecture/*.md are current (run `pnpm db:docs` after changing migrations)", async () => {
  const { erDoc, rbacDoc } = await generate();
  const root = new URL("../../", import.meta.url);
  assert.equal(await readFile(new URL("docs/architecture/database-er.md", root), "utf8"), erDoc, "database-er.md is stale");
  assert.equal(await readFile(new URL("docs/architecture/roles-and-permissions.md", root), "utf8"), rbacDoc, "roles-and-permissions.md is stale");
});

#!/usr/bin/env node
// Read-only Hardcover staging contract and smoke check. Writes nothing.
const GRAPHQL_URL =
  process.env.HARDCOVER_GRAPHQL_URL || "https://api-staging.hardcover.app/v1/graphql";
const CAPABILITIES_URL =
  process.env.HARDCOVER_CAPABILITIES_URL || new URL("/capabilities", GRAPHQL_URL).href;
const TOKEN = process.env.HARDCOVER_API_KEY ?? "";

const REQUIRED_CAPABILITIES = {
  "read:catalog": ["books", "editions"],
  "read:library": ["user_books", "user_book_reads"],
  "read:me:content": ["me"],
  "write:library": [
    "insert_user_book",
    "insert_user_book_read",
    "update_user_book",
    "update_user_book_read",
  ],
};

function fail(message) {
  console.error(`hardcover staging check failed: ${message}`);
  process.exit(1);
}

function requireArray(value, label) {
  if (!Array.isArray(value)) fail(`${label} was not an array`);
  return value;
}

async function fetchJson(url, init, label) {
  let response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    fail(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    fail(`${label} returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  try {
    return await response.json();
  } catch {
    fail(`${label} did not return JSON`);
  }
}

async function graphql(query, variables, label) {
  const payload = await fetchJson(
    GRAPHQL_URL,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${TOKEN}`,
      },
      body: JSON.stringify({ query, variables }),
    },
    label,
  );
  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    fail(`${label} GraphQL errors: ${JSON.stringify(payload.errors).slice(0, 400)}`);
  }
  if (payload.data === undefined || payload.data === null) fail(`${label} returned no data`);
  return payload.data;
}

async function checkCapabilities() {
  const payload = await fetchJson(
    CAPABILITIES_URL,
    { headers: { accept: "application/json" } },
    "capabilities",
  );
  const scopes = requireArray(payload.scopes, "capabilities.scopes");
  for (const [scopeName, operations] of Object.entries(REQUIRED_CAPABILITIES)) {
    const scope = scopes.find((entry) => entry?.scope === scopeName);
    if (!scope) fail(`capabilities are missing scope ${scopeName}`);
    const listed = new Set(includeScopeOperations(scopes, scopeName));
    for (const operation of operations) {
      if (!listed.has(operation)) {
        fail(`capabilities scope ${scopeName} is missing operation ${operation}`);
      }
    }
  }
  const searchScopes = ["read:catalog", "read:catalog:search"];
  const hasSearch = searchScopes.some((scopeName) =>
    includeScopeOperations(scopes, scopeName).includes("search"),
  );
  if (!hasSearch) fail("capabilities are missing the search operation");
}

function includeScopeOperations(scopes, scopeName) {
  const byName = new Map(scopes.map((entry) => [entry?.scope, entry]));
  const visit = (name, seen = new Set()) => {
    if (seen.has(name)) return [];
    seen.add(name);
    const entry = byName.get(name);
    if (!entry) return [];
    const own = Array.isArray(entry.operations) ? entry.operations : [];
    const implied = Array.isArray(entry.implies)
      ? entry.implies.flatMap((child) => visit(child, seen))
      : [];
    return [...own, ...implied];
  };
  return visit(scopeName);
}

async function checkReads() {
  const me = await graphql("query { me { id username } }", undefined, "me");
  const rows = Array.isArray(me.me) ? me.me : me.me ? [me.me] : [];
  if (rows.length === 0 || typeof rows[0]?.username !== "string" || rows[0].username.length === 0) {
    fail("me returned no username");
  }

  const book = await graphql(
    'query { books(where: { slug: { _eq: "dune" } }, limit: 1) { id title slug } }',
    undefined,
    "book lookup",
  );
  const books = requireArray(book.books, "books");
  if (books.length === 0)
    console.warn("hardcover staging check: Dune slug lookup returned no book");

  const search = await graphql(
    'query { search(query: "Dune", query_type: "Book", per_page: 5, page: 1) { ids } }',
    undefined,
    "search",
  );
  const ids = requireArray(search.search?.ids, "search.ids");
  if (ids.length === 0) console.warn("hardcover staging check: search returned no ids");
  return { username: rows[0].username, bookCount: books.length, searchIdCount: ids.length };
}

if (!TOKEN) fail("HARDCOVER_API_KEY is required for the staging check");
await checkCapabilities();
const summary = await checkReads();
console.log(
  `hardcover staging check OK: user=${summary.username} books=${summary.bookCount} searchIds=${summary.searchIdCount} url=${GRAPHQL_URL}`,
);

# External knowledge & source research

Use these tools when repository context alone is insufficient. Prefer the most
specific source for the question rather than a generic web search.

- **Context7 — official/current documentation:** Use for up-to-date,
  version-specific documentation, API references, configuration, and usage
  examples for libraries, frameworks, SDKs, and tools. Prefer Context7 over
  remembered API details.

- **GitHits — public source and package evidence:** Load the `githits-code`
  skill for open-source code, docs, examples, implementation details, call
  paths, and version changes, and `githits-package` for package metadata,
  advisories, dependency graphs, changelogs, and upgrade reviews. Invoke the
  CLI as `npx -y githits@latest <command>` and check sign-in with
  `npx -y githits@latest auth status`. Prefer GitHits when debugging how a
  dependency actually works rather than simply learning its public API.

- **Firecrawl — web research:** Use `firecrawl-search` whenever information
  must be obtained from the public web, including current information,
  technical research, GitHub issues/discussions, release information,
  comparisons, news, prices, or other information not available in the
  repository or through Context7/GitHits. Prefer official documentation,
  upstream repositories, and other primary sources. Do not guess when
  external verification is available.

## Tool selection

1. Current library/API documentation → **Context7**
2. Public source, dependency implementation, or runtime behavior → **GitHits**
3. General/current information or web research → **Firecrawl**
4. If multiple sources are relevant, use them together and cross-check
   important technical conclusions.

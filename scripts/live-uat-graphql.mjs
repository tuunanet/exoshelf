const API = "https://api.hardcover.app/v1/graphql";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tokenQueues = new Map();
const lastStart = new Map();
export const apiStats = { requests: 0, rateLimited: 0, dailyRemaining: null };

export async function graphql(token, query, variables) {
  const prev = tokenQueues.get(token) ?? Promise.resolve();
  let release;
  tokenQueues.set(token, new Promise((resolve) => (release = resolve)));
  await prev.catch(() => {});
  try {
    return await pacedGraphql(token, query, variables);
  } finally {
    release();
  }
}

async function pacedGraphql(token, query, variables) {
  for (let attempt = 1; ; attempt += 1) {
    const delay = (lastStart.get(token) ?? 0) + 1800 - Date.now();
    if (delay > 0) await sleep(delay);
    lastStart.set(token, Date.now());
    apiStats.requests += 1;
    let response;
    try {
      response = await fetch(API, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ query, variables: variables ?? {} }),
      });
    } catch (error) {
      if (attempt >= 8) throw error;
      console.log(`[live-uat] network error (${error.message}); retry ${attempt}`);
      await sleep(Math.min(attempt * 2000, 10000));
      continue;
    }
    const remaining = Number(response.headers.get("x-ratelimit-daily-remaining"));
    if (Number.isFinite(remaining)) apiStats.dailyRemaining = remaining;
    const text = await response.text();
    if (response.status === 429 || response.status >= 500) {
      if (response.status === 429) apiStats.rateLimited += 1;
      if (attempt >= 8)
        throw new Error(
          `Hardcover API ${response.status} after ${attempt} attempts: ${text.slice(0, 200)}`,
        );
      const retryAfter = Number(response.headers.get("retry-after"));
      const waitMs =
        response.status === 429
          ? Math.max(5000, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 0)
          : Math.min(attempt * 1000, 5000);
      console.log(`[live-uat] Hardcover API ${response.status}; retry ${attempt} in ${waitMs}ms`);
      await sleep(waitMs + 150);
      continue;
    }
    if (!response.ok) throw new Error(`Hardcover API ${response.status}: ${text.slice(0, 300)}`);
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error(`Hardcover API returned non-JSON: ${text.slice(0, 200)}`);
    }
    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      throw new Error(
        `Hardcover API error: ${payload.errors.map((entry) => entry.message).join("; ")}`,
      );
    }
    if (payload.data === undefined || payload.data === null)
      throw new Error("Hardcover API returned no data");
    return payload.data;
  }
}

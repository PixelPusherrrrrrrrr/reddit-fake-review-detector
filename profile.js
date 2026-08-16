// Profile-page enrichment: for a given username, fetches their profile
// overview page in the background (same-origin request, so the browser's
// existing logged-in session cookies apply automatically — no API key)
// and parses out whether their post/comment history is hidden.
//
// Throttled to one request every ~2.5s and cached in-memory per author so
// we never hammer Reddit or re-fetch someone we've already checked.

window.RedditFlagger = window.RedditFlagger || {};

(function () {
  const MIN_INTERVAL_MS = 2500;

  // author (lowercase) -> { status: 'pending'|'done'|'error', promise, data }
  const cache = new Map();
  const queue = [];
  let processing = false;
  let lastRequestAt = 0;

  function normalizeAuthor(author) {
    return (author || "").trim().toLowerCase();
  }

  // Reddit's own empty-state copy for a hidden profile, e.g.
  // "u/Critical-Clue1343 likes to keep their posts hidden, but check out
  // their stats to learn more about them." Verified directly against a
  // real hidden profile and a real visible one before writing this.
  const HIDDEN_HISTORY_PATTERN = /likes to keep (their|his|her) posts? hidden/i;

  function parseProfileHtml(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const bodyText = doc.body ? doc.body.textContent : "";
    const hasHiddenHistory = HIDDEN_HISTORY_PATTERN.test(bodyText);

    const karmaEl = doc.querySelector('[data-testid="karma-number"]');
    const karmaDigits = karmaEl ? karmaEl.textContent.replace(/[^0-9]/g, "") : "";
    const totalKarma = karmaDigits ? Number(karmaDigits) : null;

    const cakeDayEl = doc.querySelector('[data-testid="cake-day"]');
    const accountCreatedTimestamp = cakeDayEl ? cakeDayEl.getAttribute("datetime") : null;

    return { hasHiddenHistory, totalKarma, accountCreatedTimestamp };
  }

  async function fetchProfile(author) {
    const url = `https://www.reddit.com/user/${encodeURIComponent(author)}/`;
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    return parseProfileHtml(html);
  }

  function processQueue() {
    if (processing || queue.length === 0) return;
    processing = true;

    const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastRequestAt));
    setTimeout(async () => {
      const job = queue.shift();
      lastRequestAt = Date.now();
      try {
        const data = await fetchProfile(job.author);
        cache.set(job.key, { status: "done", data });
        job.resolve(data);
      } catch (err) {
        console.warn("[Reddit Review Flagger] Profile check failed for", job.author, err);
        cache.set(job.key, { status: "error", data: null });
        job.resolve(null); // resolve (not reject) so scoring just skips this signal
      }
      processing = false;
      processQueue();
    }, wait);
  }

  // Returns a Promise<{hasHiddenHistory, totalKarma, accountCreatedTimestamp} | null>.
  // Deduped/cached by lowercase author, so calling this again for the same
  // author (even across multiple comments, or a re-run) never re-fetches.
  function getProfileData(author) {
    const key = normalizeAuthor(author);
    if (!key) return Promise.resolve(null);

    const cached = cache.get(key);
    if (cached) {
      if (cached.status === "pending") return cached.promise;
      return Promise.resolve(cached.data);
    }

    let resolveFn;
    const promise = new Promise((resolve) => {
      resolveFn = resolve;
    });
    cache.set(key, { status: "pending", promise });
    queue.push({ author, key, resolve: resolveFn });
    processQueue();
    return promise;
  }

  window.RedditFlagger.getProfileData = getProfileData;
})();

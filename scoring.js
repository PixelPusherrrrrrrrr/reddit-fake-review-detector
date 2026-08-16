// Scoring module: turns an extracted post/comment object into a suspicion
// level (low/medium/high) plus a list of human-readable reasons.
//
// Loaded as a plain script (no ES modules) so it can share globals with
// content.js. Everything hangs off window.RedditFlagger so it stays out of
// the global namespace otherwise.

window.RedditFlagger = window.RedditFlagger || {};

(function () {
  // Headers/section titles common in "structured" fake reviews.
  const STRUCTURAL_HEADER_PATTERNS = [
    /\bwhat i like[d]?\b/i,
    /\bbottom line\b/i,
    /\bwhere it fell short\b/i,
    /\bpros?\s*:/i,
    /\bcons?\s*:/i,
    /\bthe good\b/i,
    /\bthe bad\b/i,
    /\bfinal (thoughts|verdict)\b/i,
    /\boverall\b.{0,20}(verdict|impression)/i,
  ];

  // Language that dismisses a specific complaint rather than engaging it.
  const DEFLECTING_PHRASES = [
    /you didn'?t take the time/i,
    /just try it/i,
    /skill issue/i,
    /user error/i,
    /works? fine for me/i,
    /none of this (is|post is) (accurate|true)/i,
    /not true/i,
    /not accurate/i,
    /clearly you/i,
    /sounds like you/i,
    /you'?re (just )?wrong/i,
    /didn'?t (even )?read/i,
  ];

  // Words/phrases a person naturally uses to refer to a product instead of
  // repeating its name — used as the baseline for the brand-density signal.
  const NATURAL_REFERENCE_PATTERN = /\b(it|this|that|these|those|the device|the product|mine)\b/gi;

  const WEIGHTS = { LOW: "LOW", MEDIUM: "MEDIUM", HIGH: "HIGH" };

  // Below this many days between the original post and an OP reply, we
  // don't treat the gap as suspicious — people legitimately reply to their
  // own posts within the first couple weeks all the time.
  const DEFLECTION_GAP_DAYS = 14;
  const LONG_GAP_DAYS = 30;

  // Edits within a few days of posting are typically typo/formatting
  // fixes, not suspicious.
  const EDIT_GAP_DAYS = 3;

  // Number of consecutive words used to detect copy-pasted/coordinated
  // phrasing between different commenters.
  const SHINGLE_LENGTH = 6;

  // Must mention the product name at least this many times, AND more often
  // than natural pronoun references, to count as unnaturally dense.
  const BRAND_MIN_MENTIONS = 3;

  function daysBetween(isoA, isoB) {
    if (!isoA || !isoB) return null;
    const a = new Date(isoA).getTime();
    const b = new Date(isoB).getTime();
    if (Number.isNaN(a) || Number.isNaN(b)) return null;
    return Math.abs(b - a) / (1000 * 60 * 60 * 24);
  }

  function countMatches(text, patterns) {
    if (!text) return 0;
    return patterns.reduce((n, re) => n + (re.test(text) ? 1 : 0), 0);
  }

  function countOccurrences(text, phrase) {
    if (!text || !phrase) return 0;
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\b${escaped}\\b`, "gi");
    const matches = text.match(re);
    return matches ? matches.length : 0;
  }

  function countNaturalReferences(text) {
    if (!text) return 0;
    const matches = text.match(NATURAL_REFERENCE_PATTERN);
    return matches ? matches.length : 0;
  }

  // --- Cross-author repetition ------------------------------------------
  // Coordinated/seeded content often reuses the same distinctive phrasing
  // across accounts that are supposed to be unrelated. We break each
  // comment into overlapping word-shingles and look for shingles that show
  // up under more than one author.

  function normalizeWords(text) {
    if (!text) return [];
    return text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean);
  }

  function shinglesOf(words, n) {
    const result = [];
    for (let i = 0; i + n <= words.length; i++) {
      result.push(words.slice(i, i + n).join(" "));
    }
    return result;
  }

  // items: array of {author, text} (posts/comments both work). Returns a
  // Map from item -> { matchedAuthors, sharedPhrase } for items that share
  // a distinctive phrase with at least one OTHER author in the thread.
  function detectCrossAuthorRepetition(items) {
    const shingleToAuthors = new Map();
    const perItemShingles = items.map((item) => shinglesOf(normalizeWords(item.text), SHINGLE_LENGTH));

    items.forEach((item, i) => {
      if (!item.author) return;
      perItemShingles[i].forEach((s) => {
        if (!shingleToAuthors.has(s)) shingleToAuthors.set(s, new Set());
        shingleToAuthors.get(s).add(item.author);
      });
    });

    const results = new Map();
    items.forEach((item, i) => {
      for (const s of perItemShingles[i]) {
        const authors = shingleToAuthors.get(s);
        if (!authors || authors.size <= 1) continue;
        const others = Array.from(authors).filter((a) => a !== item.author);
        if (others.length > 0) {
          results.set(item, { matchedAuthors: others, sharedPhrase: s });
          break;
        }
      }
    });

    return results;
  }

  // Best-effort guess at the product name from the post title, e.g.
  // "Pocket AI Review — Two Weeks of Real-World Use" -> "Pocket AI".
  function deriveProductName(postTitle) {
    if (!postTitle) return null;
    const cut = postTitle.split(/\breview\b|—|[:|]/i)[0].trim();
    if (!cut || cut.length < 2 || cut.length > 40) return null;
    return cut;
  }

  // options: {
  //   profileData?: { hasHiddenHistory: boolean, totalKarma: number|null, accountCreatedTimestamp: string|null },
  //   productName?: string,
  //   repetition?: { matchedAuthors: string[], sharedPhrase: string },
  //   authorHistory?: { otherHighCount: number },
  // }
  function scoreComment(item, post, options) {
    options = options || {};
    const profileData = options.profileData;
    const productName = options.productName;
    const repetition = options.repetition;

    // Behavioral signals are the only things allowed to independently raise
    // suspicion. Structural phrasing (headers like "Bottom Line", symmetrical
    // pros/cons) is collected separately and NEVER counted on its own —
    // plenty of genuine human comments are well-organized, so structure
    // alone must never be enough to flag someone. It only confirms/amplifies
    // a suspicion that a behavioral signal already raised.
    const behavioralReasons = [];

    if (profileData && profileData.hasHiddenHistory) {
      const ageNote = profileData.accountCreatedTimestamp
        ? ` Account created ${profileData.accountCreatedTimestamp.slice(0, 10)}.`
        : "";
      const karmaNote =
        typeof profileData.totalKarma === "number" ? ` ${profileData.totalKarma} total karma.` : "";
      behavioralReasons.push({
        signal: "sparse-or-hidden-history",
        weight: WEIGHTS.MEDIUM,
        detail: `Author's post/comment history is hidden on their profile.${ageNote}${karmaNote}`,
      });
    }

    const gapDays = daysBetween(post && post.createdTimestamp, item.createdTimestamp);
    const isOpReply = Boolean(item.isOP) && Number(item.depth) > 0;
    const deflectingMatches = countMatches(item.text, DEFLECTING_PHRASES);

    if (isOpReply && deflectingMatches > 0 && gapDays !== null && gapDays >= DEFLECTION_GAP_DAYS) {
      behavioralReasons.push({
        signal: "deflecting-late-reply",
        weight: WEIGHTS.HIGH,
        detail: `OP replied ${Math.round(gapDays)} days after the original post using deflecting language, without addressing the specific complaint.`,
      });
    }

    if (isOpReply && gapDays !== null && gapDays >= LONG_GAP_DAYS) {
      behavioralReasons.push({
        signal: "long-activity-gap",
        weight: WEIGHTS.HIGH,
        detail: `OP's reply activity here lands ${Math.round(gapDays)} days after the original post — a long gap, especially if clustered around criticism.`,
      });
    }

    if (item.wasEdited) {
      const editGapDays = daysBetween(item.createdTimestamp, item.editedTimestamp);
      if (editGapDays !== null && editGapDays >= EDIT_GAP_DAYS) {
        const escalate = Boolean(item.isOP) && editGapDays >= LONG_GAP_DAYS;
        behavioralReasons.push({
          signal: "late-edit",
          weight: escalate ? WEIGHTS.HIGH : WEIGHTS.MEDIUM,
          detail: `Edited ${Math.round(editGapDays)} days after it was originally posted${
            item.isOP ? ", by the post's own author" : ""
          } — worth checking whether that follows pushback in the thread.`,
        });
      }
    }

    if (repetition && repetition.matchedAuthors && repetition.matchedAuthors.length > 0) {
      behavioralReasons.push({
        signal: "cross-author-repetition",
        weight: WEIGHTS.MEDIUM,
        detail: `Shares a distinctive phrase ("${repetition.sharedPhrase}") with ${repetition.matchedAuthors.length} other commenter(s) (${repetition.matchedAuthors.join(", ")}) — possible copy-pasted or coordinated content.`,
      });
    }

    if (productName) {
      const mentionCount = countOccurrences(item.text, productName);
      const naturalCount = countNaturalReferences(item.text);
      if (mentionCount >= BRAND_MIN_MENTIONS && mentionCount > naturalCount) {
        behavioralReasons.push({
          signal: "brand-mention-density",
          weight: WEIGHTS.MEDIUM,
          detail: `Says "${productName}" ${mentionCount} times but only uses natural references (it/this/the device) ${naturalCount} times — unnatural for organic writing.`,
        });
      }
    }

    // Cross-item signal: this author showed high-suspicion behavior
    // SOMEWHERE ELSE in the thread (e.g. a deflecting late reply). That
    // doesn't mean THIS item's text changed — it means we've learned
    // something about the account that's relevant context for judging it.
    // Callers compute this by scoring the whole thread once first, then
    // passing the count back in for a second pass (see content.js).
    if (options.authorHistory && options.authorHistory.otherHighCount > 0) {
      const n = options.authorHistory.otherHighCount;
      behavioralReasons.push({
        signal: "author-behavioral-history",
        weight: n >= 2 ? WEIGHTS.HIGH : WEIGHTS.MEDIUM,
        detail: `This author has ${n} other comment(s)/post(s) elsewhere in this thread that scored high on behavioral evidence (e.g. a deflecting late reply) — relevant context for judging this one too, even though this text itself wasn't flagged directly.`,
      });
    }

    // Base level comes from behavioral evidence only.
    let level = "low";
    if (behavioralReasons.some((r) => r.weight === WEIGHTS.HIGH)) level = "high";
    else if (behavioralReasons.length > 0) level = "medium";

    const reasons = behavioralReasons.slice();

    const structuralMatches = countMatches(item.text, STRUCTURAL_HEADER_PATTERNS);
    if (structuralMatches >= 2) {
      const countedTowardLevel = level === "medium";
      reasons.push({
        signal: "structural-phrasing",
        weight: WEIGHTS.MEDIUM,
        detail: `Text matches ${structuralMatches} structured-review patterns (e.g. "What I Like", "Bottom Line", symmetrical pros/cons)${
          countedTowardLevel
            ? " — reinforces the behavioral suspicion above."
            : " — noted, but not counted since no behavioral signal was also triggered."
        }`,
        countedTowardLevel,
      });

      // Structure only ever confirms an already-medium suspicion into a
      // higher one. It can't create suspicion from nothing (level "low"),
      // and "high" is already the ceiling.
      if (countedTowardLevel) level = "high";
    }

    return { level, reasons };
  }

  window.RedditFlagger.scoreComment = scoreComment;
  window.RedditFlagger.detectCrossAuthorRepetition = detectCrossAuthorRepetition;
  window.RedditFlagger.deriveProductName = deriveProductName;
  window.RedditFlagger.WEIGHTS = WEIGHTS;
})();

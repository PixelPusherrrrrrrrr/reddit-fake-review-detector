// Step 1: detect a Reddit thread page, extract the post + comments,
// and log everything to the console so we can verify extraction works
// before building anything else.

function isThreadPage() {
  return /\/r\/[^/]+\/comments\/[^/]+/.test(location.pathname);
}

// Reddit's current UI ("new Reddit") renders posts/comments as custom
// elements <shreddit-post> and <shreddit-comment>, which carry data like
// author and timestamp as HTML attributes. old.reddit.com uses plain
// classed <div>s instead, so we try shreddit-style selectors first and
// fall back to old-Reddit-style selectors.

// Reply comments are nested INSIDE their parent comment's DOM (a reply is a
// descendant element of the comment it's replying to), not siblings. So
// when scanning a comment's subtree for its own metadata, we have to stop
// at the boundary of any nested reply — otherwise a parent with no edits of
// its own can pick up its child's "edited" indicator (or any other
// metadata) and misattribute it.
function isInsideNestedComment(node, containerEl, nestedCommentSelector) {
  if (!nestedCommentSelector) return false;
  let ancestor = node.parentElement;
  while (ancestor && ancestor !== containerEl) {
    if (ancestor.matches(nestedCommentSelector)) return true;
    ancestor = ancestor.parentElement;
  }
  return false;
}

// Looks for a small "edited" indicator (e.g. "Edited 3d ago") near a post's
// or comment's timestamp, without matching the word "edited" if it just
// happens to appear inside the post/comment's own text, or inside a nested
// reply's metadata. We don't know Reddit's exact markup for this ahead of
// time, so this is a best-effort heuristic: any short (<=40 char), shallow
// (<=2 children) element, outside the body text and outside any nested
// reply, that contains the word "edited".
function extractEditInfo(containerEl, bodyEl, nestedCommentSelector) {
  const nodes = Array.from(containerEl.querySelectorAll("*"));
  for (const node of nodes) {
    if (bodyEl && (bodyEl === node || bodyEl.contains(node))) continue;
    if (isInsideNestedComment(node, containerEl, nestedCommentSelector)) continue;
    if (node.children.length > 2) continue;
    const text = (node.textContent || "").trim();
    if (text.length === 0 || text.length > 40) continue;
    if (!/\bedited\b/i.test(text)) continue;

    const timeEl = node.tagName === "TIME" ? node : node.querySelector("time");
    return {
      wasEdited: true,
      editedTimestamp: timeEl ? timeEl.getAttribute("datetime") : null,
    };
  }
  return { wasEdited: false, editedTimestamp: null };
}

function extractShredditPost() {
  const postEl = document.querySelector("shreddit-post");
  if (!postEl) return null;

  const textBodyEl =
    postEl.querySelector('[slot="text-body"]') || postEl.querySelector(".md");
  const editInfo = extractEditInfo(postEl, textBodyEl, null);

  return {
    kind: "shreddit",
    element: postEl,
    author: postEl.getAttribute("author"),
    authorId: postEl.getAttribute("author-id"),
    title:
      postEl.getAttribute("post-title") ||
      document.querySelector("h1")?.textContent?.trim() ||
      null,
    createdTimestamp: postEl.getAttribute("created-timestamp"),
    score: postEl.getAttribute("score"),
    permalink:
      postEl.getAttribute("permalink") || postEl.getAttribute("content-href"),
    text: textBodyEl ? textBodyEl.innerText.trim() : null,
    wasEdited: editInfo.wasEdited,
    editedTimestamp: editInfo.editedTimestamp,
  };
}

function extractOldRedditPost() {
  const postEl = document.querySelector(
    '#siteTable .thing.link, div.thing[data-type="link"]'
  );
  if (!postEl) return null;

  const titleEl = postEl.querySelector("a.title, p.title a");
  const authorEl = postEl.querySelector("a.author");
  const textEl = postEl.querySelector(".usertext-body .md");
  const timeEl = postEl.querySelector("time");
  const editInfo = extractEditInfo(postEl, textEl, null);

  return {
    kind: "old-reddit",
    element: postEl,
    author: authorEl ? authorEl.textContent.trim() : null,
    authorId: null,
    title: titleEl ? titleEl.textContent.trim() : null,
    createdTimestamp: timeEl ? timeEl.getAttribute("datetime") : null,
    score: postEl.getAttribute("data-score"),
    permalink: postEl.getAttribute("data-permalink"),
    text: textEl ? textEl.innerText.trim() : null,
    wasEdited: editInfo.wasEdited,
    editedTimestamp: editInfo.editedTimestamp,
  };
}

function extractShredditComments() {
  const nodes = document.querySelectorAll("shreddit-comment");
  return Array.from(nodes).map((el) => {
    const bodyEl = el.querySelector('[slot="comment"]') || el.querySelector(".md");
    const timeEl = el.querySelector("time");
    const editInfo = extractEditInfo(el, bodyEl, "shreddit-comment");

    return {
      kind: "shreddit",
      element: el,
      author: el.getAttribute("author"),
      authorId: el.getAttribute("author-id"),
      thingId: el.getAttribute("thingid") || el.id || null,
      depth: el.getAttribute("depth"),
      score: el.getAttribute("score"),
      permalink: el.getAttribute("permalink"),
      createdTimestamp: timeEl ? timeEl.getAttribute("datetime") : null,
      text: bodyEl ? bodyEl.innerText.trim() : null,
      wasEdited: editInfo.wasEdited,
      editedTimestamp: editInfo.editedTimestamp,
    };
  });
}

function extractOldRedditComments() {
  const nodes = document.querySelectorAll(
    '.commentarea .thing.comment, div.thing[data-type="comment"]'
  );
  return Array.from(nodes).map((el) => {
    const authorEl = el.querySelector("a.author");
    const textEl = el.querySelector(".usertext-body .md");
    const timeEl = el.querySelector("time");
    const editInfo = extractEditInfo(el, textEl, ".thing.comment");

    return {
      kind: "old-reddit",
      element: el,
      author: authorEl ? authorEl.textContent.trim() : null,
      authorId: null,
      thingId: el.getAttribute("data-fullname") || el.id || null,
      depth: null, // old Reddit nests comments via DOM structure, not an attribute
      score: el.getAttribute("data-score"),
      permalink: el.getAttribute("data-permalink"),
      createdTimestamp: timeEl ? timeEl.getAttribute("datetime") : null,
      text: textEl ? textEl.innerText.trim() : null,
      wasEdited: editInfo.wasEdited,
      editedTimestamp: editInfo.editedTimestamp,
    };
  });
}

function extractThread() {
  const post = extractShredditPost() || extractOldRedditPost();

  let comments = extractShredditComments();
  if (comments.length === 0) comments = extractOldRedditComments();

  comments.forEach((c) => {
    c.isOP = Boolean(post && post.author && c.author && c.author === post.author);
  });

  return { post, comments };
}

// --- Badge injection ---------------------------------------------------
// Colors match the spec: grey/yellow/red = low/medium/high suspicion, plus
// a dimmed "pending" state while a profile check is still in flight.
// Never a hard "fake" label — just a suspicion level.

const LEVEL_COLORS = {
  pending: "#c6c6c6",
  low: "#9aa0a6",
  medium: "#f2b400",
  high: "#d93025",
};

const LEVEL_TEXT_COLORS = {
  pending: "#3c4043", // dark text on light grey
  low: "#ffffff", // white text on mid grey
  medium: "#3c2f00", // dark text on yellow (white would be low-contrast)
  high: "#ffffff", // white text on red
};

const LEVEL_LABELS = {
  pending: "checking…",
  low: "boringly human",
  medium: "hmm",
  high: "smells like shAIt",
};

function findAuthorAnchor(containerEl, author) {
  if (!containerEl || !author) return null;
  const anchors = containerEl.querySelectorAll('a[href*="/user/"]');
  const needle = author.toLowerCase();
  for (const a of anchors) {
    const href = a.getAttribute("href");
    if (href && href.toLowerCase().includes(`/user/${needle}`)) return a;
  }
  return anchors[0] || null;
}

// Comment headers wrap the timestamp as: <time> -> <faceplate-timeago> ->
// <a> (permalink) -> <faceplate-tracker class="contents">. That outermost
// tracker has display:contents, so it doesn't create its own box — its
// child renders as if IT were the direct sibling in the header row
// alongside the avatar/username. That's the right element to insert after.
function findTimestampContainer(containerEl) {
  if (!containerEl) return null;
  const timeEl = containerEl.querySelector("time");
  if (!timeEl) return null;

  const tracker = timeEl.closest("faceplate-tracker");
  if (tracker && containerEl.contains(tracker)) return tracker;

  const anchor = timeEl.closest("a");
  if (anchor && containerEl.contains(anchor)) return anchor;

  return timeEl.closest("faceplate-timeago") || timeEl;
}

// Creates the badge <span> the first time it's needed for a given
// post/comment element and remembers it directly on the element, so later
// calls (a diagnostic re-run, or a profile check resolving) update the same
// badge in place instead of inserting duplicates.
function getOrCreateBadge(containerEl, author) {
  if (!containerEl) return null;
  if (containerEl._redditFlaggerBadge) return containerEl._redditFlaggerBadge;

  const badge = document.createElement("span");
  badge.className = "reddit-flagger-badge";
  badge.style.cssText = [
    "display:inline-flex",
    "align-items:center",
    "margin-left:6px",
    "padding:1px 8px",
    "border-radius:999px",
    "font-size:10px",
    "line-height:1.6",
    "font-weight:600",
    "font-family:inherit",
    "white-space:nowrap",
    "vertical-align:middle",
    "cursor:pointer",
    "border:1px solid rgba(0,0,0,0.15)",
  ].join(";");

  const anchor = findTimestampContainer(containerEl) || findAuthorAnchor(containerEl, author);
  if (anchor && anchor.parentNode) {
    anchor.parentNode.insertBefore(badge, anchor.nextSibling);
  } else {
    console.warn(
      "[Reddit Review Flagger] Couldn't find a timestamp or username link to anchor the badge next to — inserted at the start of the element instead. Inspect this element if badges look misplaced:",
      containerEl
    );
    containerEl.insertBefore(badge, containerEl.firstChild);
  }

  containerEl._redditFlaggerBadge = badge;
  return badge;
}

function updateBadgeAppearance(badge, level, reasons) {
  if (!badge) return;
  badge.setAttribute("data-level", level);
  badge.style.backgroundColor = LEVEL_COLORS[level] || LEVEL_COLORS.low;
  badge.style.color = LEVEL_TEXT_COLORS[level] || LEVEL_TEXT_COLORS.low;
  badge.style.opacity = level === "pending" ? "0.7" : "1";
  badge.textContent = LEVEL_LABELS[level] || level;
  // Native title tooltip as a placeholder explanation until step 5 builds
  // a proper click-to-expand tooltip.
  badge.title =
    level === "pending"
      ? "Checking profile history… suspicion level will update in a moment."
      : reasons && reasons.length
        ? reasons.map((r) => `[${r.weight}] ${r.detail}`).join("\n")
        : "No suspicion signals triggered.";
}

function scoreAndInject(post, comments) {
  const productName = window.RedditFlagger.deriveProductName(post ? post.title : null);
  console.log('[Reddit Review Flagger] Derived product name for brand-density check:', productName);

  // A lightweight stand-in for the post so it can be scored the same way as
  // a comment (only structural-phrasing and edit-history apply to it, since
  // "OP replying late" doesn't make sense for the post it originated from)
  // and so it participates in cross-author repetition detection alongside
  // real comments.
  const postAsItem = post
    ? {
        text: post.text,
        author: post.author,
        isOP: true,
        depth: 0,
        createdTimestamp: post.createdTimestamp,
        wasEdited: post.wasEdited,
        editedTimestamp: post.editedTimestamp,
      }
    : null;

  const scorableItems = postAsItem ? [postAsItem, ...comments] : comments;
  const repetitionMap = window.RedditFlagger.detectCrossAuthorRepetition(scorableItems);

  function elementFor(item) {
    return item === postAsItem ? post.element : item.element;
  }

  // Pass 1: score every item on its own merits only (no cross-item or
  // profile knowledge yet), so we can see which authors show high-suspicion
  // behavior ANYWHERE in the thread before scoring their other items.
  const prelimResults = new Map();
  scorableItems.forEach((item) => {
    const result = window.RedditFlagger.scoreComment(item, post, {
      productName,
      repetition: repetitionMap.get(item),
    });
    prelimResults.set(item, result);
  });

  const highCountByAuthor = new Map();
  scorableItems.forEach((item) => {
    if (!item.author) return;
    if (prelimResults.get(item).level === "high") {
      highCountByAuthor.set(item.author, (highCountByAuthor.get(item.author) || 0) + 1);
    }
  });

  // Final score for an item, given whatever profile data is available right
  // now (null until that author's throttled profile check resolves). Also
  // layers in the author-behavioral-history bonus from pass 1 (excluding
  // this item's own contribution, so a high item doesn't cite itself).
  function finalScoreFor(item, profileData) {
    const ownHighContribution = prelimResults.get(item).level === "high" ? 1 : 0;
    const otherHighCount = (highCountByAuthor.get(item.author) || 0) - ownHighContribution;
    return window.RedditFlagger.scoreComment(item, post, {
      productName,
      repetition: repetitionMap.get(item),
      profileData: profileData || undefined,
      authorHistory: otherHighCount > 0 ? { otherHighCount } : undefined,
    });
  }

  // Render immediately using every signal that doesn't require a profile
  // check, so the page never sits unscored — but show "pending" instead of
  // a final color, since the profile-history signal hasn't resolved yet.
  scorableItems.forEach((item) => {
    const prelim = finalScoreFor(item, null);
    item.suspicionScore = prelim;
    const badge = getOrCreateBadge(elementFor(item), item.author);
    updateBadgeAppearance(badge, "pending", prelim.reasons);
  });

  // Kick off one throttled profile check per unique author. As each one
  // resolves, re-score just that author's items (comments + the post, if
  // they're the OP) and update their already-inserted badges in place.
  const uniqueAuthors = Array.from(new Set(scorableItems.map((i) => i.author).filter(Boolean)));
  const itemsByAuthor = new Map();
  scorableItems.forEach((item) => {
    if (!item.author) return;
    if (!itemsByAuthor.has(item.author)) itemsByAuthor.set(item.author, []);
    itemsByAuthor.get(item.author).push(item);
  });

  console.log(
    `[Reddit Review Flagger] Checking ${uniqueAuthors.length} unique author profile(s) in the background ` +
      `(throttled to ~1 every 2.5s — this can take a while on a long thread)...`
  );

  let profilesChecked = 0;
  uniqueAuthors.forEach((author) => {
    window.RedditFlagger.getProfileData(author).then((profileData) => {
      profilesChecked++;
      console.log(
        `[Reddit Review Flagger] Profile checked (${profilesChecked}/${uniqueAuthors.length}): ${author} ->`,
        profileData
      );

      (itemsByAuthor.get(author) || []).forEach((item) => {
        const finalResult = finalScoreFor(item, profileData);
        item.suspicionScore = finalResult;
        const badge = getOrCreateBadge(elementFor(item), item.author);
        updateBadgeAppearance(badge, finalResult.level, finalResult.reasons);
      });
    });
  });
}

function logExtraction() {
  const { post, comments } = extractThread();
  scoreAndInject(post, comments);

  console.group(
    "%c[Reddit Review Flagger] Thread extraction",
    "color: #ff4500; font-weight: bold;"
  );

  if (!post) {
    console.warn(
      "No post found. Reddit's markup may differ from what this script expects — " +
        "selectors probably need updating."
    );
  } else {
    console.log("POST:", {
      kind: post.kind,
      author: post.author,
      title: post.title,
      createdTimestamp: post.createdTimestamp,
      score: post.score,
      suspicionLevel: post.suspicionScore ? post.suspicionScore.level : null,
      suspicionReasons: post.suspicionScore
        ? post.suspicionScore.reasons.map((r) => `${r.signal}:${r.weight}`)
        : [],
      text: post.text,
    });
    console.log("Raw post element (inspect this to fix selectors if fields above are wrong/missing):", post.element);
  }

  console.log(`COMMENTS: found ${comments.length}`);
  if (comments.length === 0) {
    console.warn(
      "No comments found. Either selectors need updating, or comments hadn't " +
        "finished loading yet — try refreshing the page. (window.__redditFlaggerExtract() " +
        "is exposed for manual re-runs, but only callable from the console's content-script " +
        "context, not the default 'top' context — see the dropdown at the top of the Console panel.)"
    );
  } else {
    console.table(
      comments.map((c) => ({
        author: c.author,
        isOP: c.isOP,
        depth: c.depth,
        wasEdited: c.wasEdited,
        editedTimestamp: c.editedTimestamp,
        level: c.suspicionScore ? c.suspicionScore.level : null,
        reasons: c.suspicionScore ? c.suspicionScore.reasons.map((r) => r.signal).join(", ") : "",
        createdTimestamp: c.createdTimestamp,
        textPreview: c.text ? c.text.slice(0, 60) : null,
      }))
    );
    console.log(
      "Raw first comment element (inspect this to fix selectors if fields above are wrong/missing):",
      comments[0].element
    );

    // console.table's grid is easy to misread and its collapsed array
    // preview truncates object properties, so also print a full,
    // copy-pasteable, non-truncated dump for debugging scoring specifically.
    console.log(
      "Full comment scores (JSON, safe to copy/paste in full):\n" +
        JSON.stringify(
          comments.map((c) => ({
            author: c.author,
            isOP: c.isOP,
            depth: c.depth,
            wasEdited: c.wasEdited,
            editedTimestamp: c.editedTimestamp,
            level: c.suspicionScore ? c.suspicionScore.level : null,
            reasons: c.suspicionScore
              ? c.suspicionScore.reasons.map((r) => `${r.signal}:${r.weight}`)
              : [],
          })),
          null,
          2
        )
    );
  }

  console.groupEnd();

  return { post, comments };
}

function init() {
  if (!isThreadPage()) return;

  console.log("[Reddit Review Flagger] Thread page detected:", location.href);

  // Comments render asynchronously (and can lazy-load more as you scroll),
  // so we wait a beat before the first extraction attempt. The extractor is
  // also exposed on window so you can re-run it manually from the console
  // at any time, e.g. after scrolling to load more comments.
  window.__redditFlaggerExtract = logExtraction;
  setTimeout(logExtraction, 1500);
}

init();

# Smells like shAIt: Fake Review Detector

Reddit is overrun with biased AI "reviews," written by LLMs and seeded by marketers trying to scam you out of a buck.

Smells like shAIt checks the post and the account behind it: hidden history, suspiciously well-timed defensiveness, replying to a complaint about "their" product three months later like their job depends on it.

No verdicts, just receipts. Every flag shows its reasoning so you can make the call yourself.

## Why I built this

I was researching a product on Reddit and hit one too many glowing reviews. My bullshit detector went off. They all sounded the same. The OPs were vigorously (and weirdly) defending the product any time another user criticized it in the comments below.

It was 5am. I was over being scammed by scammy marketing tactics. I built this extension to identify possible AI shite. And now I'm sharing it with others who also know that special kind of rage.

## What it does

On any `reddit.com/r/*/comments/*` thread, it:

- Reads the post and all visible comments (author, text, timestamp, whether they're OP)
- Checks each unique commenter's profile for hidden/sparse post history (throttled, so it doesn't hammer Reddit)
- Scores each comment/post using a weighted mix of signals:
  - Structured "review" phrasing (headers like "What I Like," "Bottom Line," symmetrical pros/cons) — only counts as *supporting* evidence, never enough on its own
  - Hidden or sparse post/comment history on the author's profile
  - The author replying to criticism long after the original post, with deflecting language, rather than engaging with the specific complaint
  - A long gap between the original post and the author's own reply activity, especially clustered around criticism
  - Edits made well after the fact, especially by the post's own author
  - The same distinctive phrasing showing up across multiple "unrelated" commenters (possible coordinated/copy-pasted content)
  - The product name repeated unnaturally often relative to normal pronoun use
- Shows a small colored pill next to flagged usernames — never a hard "FAKE" label, just a suspicion level
- Hovering a badge explains exactly which signals triggered and why

## What it doesn't do

- It never votes, comments, or posts anything on your behalf — strictly read-only
- It doesn't use the Reddit API or require any login of its own — it just reads pages your own logged-in browser session can already see
- It doesn't send your data anywhere — everything runs locally in your browser; the only network requests it makes are to reddit.com itself (to check a commenter's profile page), throttled to roughly one request every 2–3 seconds

## An honest note on what this actually is

This is a personal suspicion heuristic, not a verdict. It doesn't definitively prove anything is fake or AI-generated — it surfaces patterns (structure, timing, account behavior) that are worth a second look. Treat every flag as a prompt to think critically, not as a fact-check result. False positives and false negatives are both entirely possible.

## Disclaimer

This tool is provided **as-is, with no warranty of accuracy**. It does not access any private data, and it cannot verify anything with certainty — it surfaces patterns, not facts.

The author is not responsible for how this tool's output is used, shared, or acted on by anyone who installs it.

**Do not treat a flag as confirmation that any specific person or account is fake, a bot, or acting in bad faith.** Always use your own judgment.

## Installation

This isn't published on the Chrome Web Store — you install it manually in developer mode:

1. Download or clone this repository to your computer
2. Open Chrome and go to `chrome://extensions`
3. Turn on **Developer mode** (toggle in the top-right corner)
4. Click **Load unpacked**
5. Select this project's folder
6. Visit any Reddit thread (`reddit.com/r/*/comments/*`) and you should see suspicion badges appear next to commenters as the page loads and profile checks complete in the background

## Status

Personal project, built iteratively and tested against real threads. Contributions/issues welcome, but there's no roadmap or support commitment — use at your own judgment, same as the flags it shows you.

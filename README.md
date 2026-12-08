# Outcome Agent

An AI agent that runs my job search, with a human in the loop.

Outcome Agent handles the repetitive parts of a job search: finding postings, judging fit, logging matches and drafting outreach. I keep the decisions. It never sends anything or applies anywhere on its own. It gets everything ready, and I review it and click Apply.

> **Status:** In progress. Started December 2026.

## What it does

- **Profile store:** Keeps a structured record of my experience, skills and resume versions, so every match and draft starts from the same facts.
- **Posting ingestion:** Finds full-time job and contract postings and puts them into one format.
- **Fit scoring:** Uses Claude to score each posting against my profile and explain the score: strengths, gaps and which resume version fits best.
- **Match tracker:** Logs promising matches to a tracker with their score, source and status.
- **Outreach drafts:** Drafts a short, personalized email to a relevant contact at each company. Drafts only. Nothing is ever sent automatically.
- **Notifications:** Tells me when new matches and drafts are ready, so all I have to do is review, edit and apply.
- **Response tracking and analytics:** Tracks replies, interviews and outcomes, and reports which resume versions perform best.

## Human in the loop

The agent prepares and I decide. Every outbound action, whether an application or an email, needs my explicit review and action. The goal is to spend less time on searching and admin and more on the opportunities that fit.

## Tech stack

- **Language/runtime:** TypeScript, Node.js
- **Database:** Postgres (profile, postings, matches, outreach, outcomes)
- **AI:** Anthropic Claude API (fit scoring, outreach drafting)

## Roadmap

1. **Foundation:** profile store, posting ingestion and fit scoring
2. **Outreach:** contact lookup and email drafts (drafts only)
3. **Notifications:** alerts when new matches and drafts are ready to review
4. **Insights:** response and interview tracking, plus resume version analytics

# Idea inbox

This branch only exists so its pull request ("Idea inbox (do not merge)") can collect comments.
`.github/workflows/ideawatch.yml` (on main) checks Bradley's Google Calendar every 15 minutes for events with
"claude" in the title and posts each new one here as a comment: `NEW IDEA: <title> | <date> | event <id>`.
Claude's calendar-ideas thread subscribes to the PR and picks the ideas up from those comments.
Do not merge.

---
name: project-context
description: Guidelines for accessing the project's ongoing state, session notes, and shared coding-agent instructions.
---

# Project Context and Instructions

This project maintains important state, rules, and guidelines shared across coding-agent workflows. Consult these files to maintain continuity:

1. `AGENTS.md` (root directory): The entry point for every coding agent: repository conventions and the validation sequence.
2. `CLAUDE.md` (root directory): Architecture, development commands, Docker setup and project constraints (for example, tests are Mocha + Chai and Vitest, not Jest).
3. `agent/TODO.md`: The improvement roadmap and remaining work for the project.
4. `agent/SESSION_NOTES.md`: Ongoing session-by-session progress.

**Instructions for coding agents:**
- Before substantive work, read `AGENTS.md` and `CLAUDE.md`.
- Review `agent/TODO.md` and `agent/SESSION_NOTES.md` if the user asks you to continue prior work or check project health.
- Workflows for this project (such as `spec-init` and `steering`) are located in `.agents/workflows/`; consult the relevant workflow when the user invokes it.

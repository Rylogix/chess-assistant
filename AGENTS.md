# AGENTS.md

## Project Summary
Personal-use browser extension that reads the live chess.com board, analyzes locally, and shows a suggested move with a visual mini-board preview and a live timer. No automation, no server calls, no paid APIs.

## Core Constraints
- Must run fully client-side (local analysis only).
- Do not automate play or interact with chess.com input controls.
- Must not degrade chess.com performance or UI responsiveness.
- Keep UI minimal: mini board, suggested move preview, timer.

## Architecture (Target)
- Manifest V3.
- Content script: reads board state and detects orientation/turn.
- Background/service worker or offscreen (if needed): analysis loop.
- Popup (or side panel): mini-board preview + timer + status.

## Board Reading Guidance
- Prefer DOM-based board parsing on chess.com.
- Derive piece placement, side to move, and orientation.
- Update on board changes with MutationObserver; avoid polling when possible.

## Analysis Engine Guidance
- Local only; no network requests for analysis.
- Keep analysis time bounded; allow incremental improvements and updates.
- Provide a clear suggested move with origin/destination squares.

## UI/UX
- Simple and clean; avoid heavy configuration.
- Preview must visually highlight origin/destination squares.
- Timer starts on analysis start and stops on pause/reset.

## Testing / Validation
- Manual: load unpacked extension, open a chess.com game, verify detection, move updates, timer, and no UI interference.
- Performance: ensure MutationObserver and analysis loop are lightweight.

## File Conventions
- Use ASCII where possible.
- Keep modules small and focused; avoid global state.
- Prefer explicit types/interfaces if using TypeScript.

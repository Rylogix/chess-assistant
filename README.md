# Chess Assistant Extension

Personal-use browser extension for chess.com that reads the live board, runs local analysis, and shows a suggested move with a visual mini-board preview and timer.

## Load Unpacked
1. Open Chrome and go to chrome://extensions
2. Enable Developer mode
3. Click "Load unpacked" and select this folder
4. Open a chess.com game tab
5. Click the extension icon to view the popup

## How It Works
- Content script reads the board state from chess.com DOM
- A local Web Worker runs a lightweight analysis loop
- Popup displays a mini board, suggested move highlight, and timer

## Current Limitations
- Castling and en-passant are intentionally disabled to avoid illegal suggestions without full move history
- Promotions default to Queen
- Board/side detection relies on chess.com DOM classes and may need tweaks if chess.com updates

## Notes
- No network calls are made for analysis
- The extension does not play moves or interact with the board UI

(() => {
  const STORAGE_KEY = "chessAssistantState";
  const boardEl = document.getElementById("board");
  const statusEl = document.getElementById("status");
  const calcEl = document.getElementById("calc");
  const thinkingEl = document.getElementById("thinking");
  const connectionEl = document.getElementById("connection");
  const openSidePanelBtn = document.getElementById("openSidePanel");
  const LOG_PREFIX = "[Chess Assistant]";
  const pingKey = "chessAssistantPing";
  const spriteUrl = chrome.runtime.getURL("assets/pieces/classic_60.png");
  const spriteOrder = ["P", "N", "B", "R", "Q", "K", "p", "n", "b", "r", "q", "k"];

  let state = {
    board: null,
    orientation: "white",
    sideToMove: null,
    suggestion: null,
    analysisStart: null,
    analysisElapsed: 0,
    analysisRunning: false,
    status: "Waiting for board"
  };

  const squares = [];

  function buildBoard() {
    boardEl.innerHTML = "";
    for (let row = 0; row < 8; row += 1) {
      for (let col = 0; col < 8; col += 1) {
        const square = document.createElement("div");
        square.className = `square ${(row + col) % 2 === 0 ? "light" : "dark"}`;
        boardEl.appendChild(square);
        squares.push({
          el: square,
          row,
          col
        });
      }
    }
  }

  function boardIndexFromDisplay(row, col, orientation) {
    if (orientation === "black") {
      const file = 7 - col;
      const rank = row;
      return rank * 8 + file;
    }
    const file = col;
    const rank = 7 - row;
    return rank * 8 + file;
  }

  function formatTimer() {
    let elapsed = state.analysisElapsed || 0;
    if (state.analysisRunning && state.analysisStart) {
      elapsed = Date.now() - state.analysisStart;
    }
    const totalSeconds = Math.max(0, elapsed) / 1000;
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = Math.floor(totalSeconds % 60);
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  function renderBoard() {
    const orientation = state.orientation || "white";
    const suggestion = state.suggestion;
    const highlightFrom = suggestion ? suggestion.from : null;
    const highlightTo = suggestion ? suggestion.to : null;

    for (let i = 0; i < squares.length; i += 1) {
      const square = squares[i];
      const boardIndex = boardIndexFromDisplay(square.row, square.col, orientation);
      const piece = state.board ? state.board[boardIndex] : null;
      if (piece) {
        square.el.dataset.piece = piece;
        const size = square.el.clientWidth || 1;
        const index = Math.max(0, spriteOrder.indexOf(piece));
        square.el.style.backgroundImage = `url("${spriteUrl}")`;
        square.el.style.backgroundRepeat = "no-repeat";
        square.el.style.backgroundSize = `${size * 12}px ${size}px`;
        square.el.style.backgroundPosition = `${-index * size}px 0px`;
      } else {
        square.el.removeAttribute("data-piece");
        square.el.style.backgroundImage = "";
      }
      square.el.classList.toggle("white-piece", piece && piece === piece.toUpperCase());
      square.el.classList.toggle("black-piece", piece && piece === piece.toLowerCase());
      square.el.classList.toggle("from", boardIndex === highlightFrom);
      square.el.classList.toggle("to", boardIndex === highlightTo);
    }
  }

  function renderInfo() {
    statusEl.textContent = state.status || "Waiting for board";
    if (calcEl && calcEl.firstChild) {
      calcEl.firstChild.nodeValue = `Calculating: ${formatTimer()}`;
    }
    if (thinkingEl) {
      if (state.analysisRunning) {
        thinkingEl.classList.remove("off");
      } else {
        thinkingEl.classList.add("off");
      }
    }
  }

  function render() {
    renderBoard();
    renderInfo();
  }

  function loadState() {
    chrome.storage.local.get([STORAGE_KEY], (result) => {
      if (result && result[STORAGE_KEY]) {
        state = { ...state, ...result[STORAGE_KEY] };
      }
      render();
    });
  }

  function injectContentScript() {
    if (!chrome.scripting || !chrome.tabs) return;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) return;
      chrome.scripting.executeScript(
        {
          target: { tabId: tab.id, allFrames: true },
          files: ["content.js"]
        },
        () => {
          if (chrome.runtime.lastError) {
            console.warn(LOG_PREFIX, "Popup injection failed", chrome.runtime.lastError.message);
          } else {
            console.info(LOG_PREFIX, "Popup injection attempted");
          }
        }
      );
    });
  }

  function pingContentScript() {
    if (!chrome.tabs) return;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) return;
      chrome.tabs.sendMessage(tab.id, { type: "chess-assistant-ping" }, (response) => {
        if (chrome.runtime.lastError || !response || !response.ok) {
          if (connectionEl) connectionEl.textContent = "Connection: none";
          return;
        }
        if (response.url && response.url.startsWith("http")) {
          if (connectionEl) connectionEl.textContent = `Connection: ${new URL(response.url).hostname}`;
        } else {
          if (connectionEl) connectionEl.textContent = "Connection: active";
        }
      });
    });
  }

  chrome.storage.onChanged.addListener((changes) => {
    if (!changes[STORAGE_KEY]) return;
    state = { ...state, ...changes[STORAGE_KEY].newValue };
    render();
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== "chess-assistant-state") return;
    if (message.state) {
      state = { ...state, ...message.state };
      render();
    }
  });

  buildBoard();
  injectContentScript();
  loadState();
  pingContentScript();

  setInterval(() => {
    if (state.analysisRunning && calcEl && calcEl.firstChild) {
      calcEl.firstChild.nodeValue = `Calculating: ${formatTimer()}`;
    }
  }, 200);

  if (openSidePanelBtn && chrome.sidePanel && chrome.sidePanel.open) {
    openSidePanelBtn.addEventListener("click", async () => {
      try {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const tab = tabs && tabs[0];
        if (!tab || !tab.id) return;
        await chrome.sidePanel.open({ tabId: tab.id });
      } catch (err) {
        console.warn(LOG_PREFIX, "Failed to open side panel", err);
      }
    });
  }

  chrome.storage.onChanged.addListener((changes) => {
    if (changes[pingKey] && changes[pingKey].newValue) {
      const ping = changes[pingKey].newValue;
      if (ping && ping.url) {
        if (connectionEl) connectionEl.textContent = `Connection: ${new URL(ping.url).hostname}`;
      }
    }
  });
})();

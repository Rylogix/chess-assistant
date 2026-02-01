importScripts("engine.js");

let currentRequestId = 0;

const SEARCH_LIMIT_MS = 1200;
const MAX_DEPTH = 4;
const MATE_SCORE = 100000;

const ABORT = { abort: true };

function alphaBeta(state, depth, alpha, beta, ctx) {
  if (performance.now() > ctx.deadline || ctx.requestId !== currentRequestId) {
    throw ABORT;
  }

  const legalMoves = generateLegalMoves(state);
  if (depth === 0 || legalMoves.length === 0) {
    if (legalMoves.length === 0) {
      if (inCheck(state, state.side)) {
        const mateScore = state.side === "w" ? -MATE_SCORE + ctx.depthOffset : MATE_SCORE - ctx.depthOffset;
        return { score: mateScore };
      }
      return { score: 0 };
    }
    return { score: evaluateState(state) };
  }

  const maximizing = state.side === "w";
  let bestMove = null;

  if (maximizing) {
    let value = -Infinity;
    for (const move of legalMoves) {
      const next = makeMove(state, move);
      const result = alphaBeta(next, depth - 1, alpha, beta, ctx);
      if (result.score > value) {
        value = result.score;
        bestMove = move;
      }
      alpha = Math.max(alpha, value);
      if (alpha >= beta) break;
      if (performance.now() > ctx.deadline || ctx.requestId !== currentRequestId) {
        throw ABORT;
      }
    }
    return { score: value, bestMove };
  }

  let value = Infinity;
  for (const move of legalMoves) {
    const next = makeMove(state, move);
    const result = alphaBeta(next, depth - 1, alpha, beta, ctx);
    if (result.score < value) {
      value = result.score;
      bestMove = move;
    }
    beta = Math.min(beta, value);
    if (alpha >= beta) break;
    if (performance.now() > ctx.deadline || ctx.requestId !== currentRequestId) {
      throw ABORT;
    }
  }
  return { score: value, bestMove };
}

function search(state, requestId) {
  const start = performance.now();
  const deadline = start + SEARCH_LIMIT_MS;
  let bestMove = null;
  let bestScore = null;
  let lastDepth = 0;

  for (let depth = 1; depth <= MAX_DEPTH; depth += 1) {
    const ctx = { deadline, requestId, depthOffset: depth };
    try {
      const result = alphaBeta(state, depth, -Infinity, Infinity, ctx);
      if (requestId !== currentRequestId) return;
      if (result.bestMove) {
        bestMove = result.bestMove;
        bestScore = result.score;
        lastDepth = depth;
        postMessage({
          type: "bestmove",
          move: bestMove,
          depth,
          score: bestScore,
          elapsed: performance.now() - start,
          status: "Analyzing"
        });
      }
    } catch (err) {
      if (err === ABORT) {
        return;
      }
      throw err;
    }
  }

  postMessage({
    type: "done",
    elapsed: performance.now() - start,
    status: bestMove ? "Done" : "No moves"
  });
}

onmessage = (event) => {
  const msg = event.data;
  if (!msg || msg.type !== "analyze") return;
  currentRequestId = msg.requestId;

  const state = {
    board: msg.position.board,
    side: msg.position.side
  };

  const legalMoves = generateLegalMoves(state);
  if (!legalMoves.length) {
    postMessage({
      type: "done",
      elapsed: 0,
      status: inCheck(state, state.side) ? "Checkmate" : "Stalemate"
    });
    return;
  }

  search(state, msg.requestId);
};

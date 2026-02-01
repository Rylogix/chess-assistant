const PIECE_VALUES = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 20000
};

const KNIGHT_OFFSETS = [
  [1, 2], [2, 1], [2, -1], [1, -2],
  [-1, -2], [-2, -1], [-2, 1], [-1, 2]
];

const KING_OFFSETS = [
  [1, 1], [1, 0], [1, -1], [0, -1],
  [-1, -1], [-1, 0], [-1, 1], [0, 1]
];

function isWhite(piece) {
  return piece && piece === piece.toUpperCase();
}

function sideOf(piece) {
  return isWhite(piece) ? "w" : "b";
}

function indexToFileRank(index) {
  return { file: index % 8, rank: Math.floor(index / 8) };
}

function fileRankToIndex(file, rank) {
  return rank * 8 + file;
}

function inBounds(file, rank) {
  return file >= 0 && file < 8 && rank >= 0 && rank < 8;
}

function findKing(board, side) {
  const target = side === "w" ? "K" : "k";
  for (let i = 0; i < 64; i += 1) {
    if (board[i] === target) return i;
  }
  return -1;
}

function isSquareAttacked(board, square, bySide) {
  const { file, rank } = indexToFileRank(square);

  // Pawn attacks
  if (bySide === "w") {
    const r = rank - 1;
    if (r >= 0) {
      if (file - 1 >= 0 && board[fileRankToIndex(file - 1, r)] === "P") return true;
      if (file + 1 < 8 && board[fileRankToIndex(file + 1, r)] === "P") return true;
    }
  } else {
    const r = rank + 1;
    if (r < 8) {
      if (file - 1 >= 0 && board[fileRankToIndex(file - 1, r)] === "p") return true;
      if (file + 1 < 8 && board[fileRankToIndex(file + 1, r)] === "p") return true;
    }
  }

  // Knight attacks
  for (const [df, dr] of KNIGHT_OFFSETS) {
    const nf = file + df;
    const nr = rank + dr;
    if (!inBounds(nf, nr)) continue;
    const piece = board[fileRankToIndex(nf, nr)];
    if (!piece) continue;
    if (bySide === "w" && piece === "N") return true;
    if (bySide === "b" && piece === "n") return true;
  }

  // Sliding pieces
  const directions = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [1, -1], [-1, 1], [-1, -1]
  ];

  for (const [df, dr] of directions) {
    let nf = file + df;
    let nr = rank + dr;
    let distance = 1;
    while (inBounds(nf, nr)) {
      const piece = board[fileRankToIndex(nf, nr)];
      if (piece) {
        const isW = isWhite(piece);
        if ((bySide === "w" && isW) || (bySide === "b" && !isW)) {
          const type = piece.toLowerCase();
          if (distance === 1) {
            if (type === "k") return true;
          }
          if (df === 0 || dr === 0) {
            if (type === "r" || type === "q") return true;
          }
          if (df !== 0 && dr !== 0) {
            if (type === "b" || type === "q") return true;
          }
        }
        break;
      }
      nf += df;
      nr += dr;
      distance += 1;
    }
  }

  return false;
}

function inCheck(state, side) {
  const kingIndex = findKing(state.board, side);
  if (kingIndex === -1) return false;
  const opponent = side === "w" ? "b" : "w";
  return isSquareAttacked(state.board, kingIndex, opponent);
}

function generateMoves(state) {
  const moves = [];
  const { board } = state;
  const side = state.side;

  for (let i = 0; i < 64; i += 1) {
    const piece = board[i];
    if (!piece) continue;
    if (sideOf(piece) !== side) continue;

    const { file, rank } = indexToFileRank(i);
    const type = piece.toLowerCase();

    if (type === "p") {
      const dir = side === "w" ? 1 : -1;
      const startRank = side === "w" ? 1 : 6;
      const promoteRank = side === "w" ? 7 : 0;

      const oneRank = rank + dir;
      if (inBounds(file, oneRank)) {
        const forwardIndex = fileRankToIndex(file, oneRank);
        if (!board[forwardIndex]) {
          if (oneRank === promoteRank) {
            moves.push({ from: i, to: forwardIndex, promotion: "q" });
          } else {
            moves.push({ from: i, to: forwardIndex });
          }

          if (rank === startRank) {
            const twoRank = rank + dir * 2;
            const twoIndex = fileRankToIndex(file, twoRank);
            if (inBounds(file, twoRank) && !board[twoIndex]) {
              moves.push({ from: i, to: twoIndex });
            }
          }
        }
      }

      for (const df of [-1, 1]) {
        const nf = file + df;
        const nr = rank + dir;
        if (!inBounds(nf, nr)) continue;
        const targetIndex = fileRankToIndex(nf, nr);
        const targetPiece = board[targetIndex];
        if (targetPiece && sideOf(targetPiece) !== side) {
          if (nr === promoteRank) {
            moves.push({ from: i, to: targetIndex, promotion: "q" });
          } else {
            moves.push({ from: i, to: targetIndex });
          }
        }
      }
    } else if (type === "n") {
      for (const [df, dr] of KNIGHT_OFFSETS) {
        const nf = file + df;
        const nr = rank + dr;
        if (!inBounds(nf, nr)) continue;
        const targetIndex = fileRankToIndex(nf, nr);
        const targetPiece = board[targetIndex];
        if (!targetPiece || sideOf(targetPiece) !== side) {
          moves.push({ from: i, to: targetIndex });
        }
      }
    } else if (type === "b" || type === "r" || type === "q") {
      const directions = [];
      if (type === "b" || type === "q") {
        directions.push([1, 1], [1, -1], [-1, 1], [-1, -1]);
      }
      if (type === "r" || type === "q") {
        directions.push([1, 0], [-1, 0], [0, 1], [0, -1]);
      }

      for (const [df, dr] of directions) {
        let nf = file + df;
        let nr = rank + dr;
        while (inBounds(nf, nr)) {
          const targetIndex = fileRankToIndex(nf, nr);
          const targetPiece = board[targetIndex];
          if (!targetPiece) {
            moves.push({ from: i, to: targetIndex });
          } else {
            if (sideOf(targetPiece) !== side) {
              moves.push({ from: i, to: targetIndex });
            }
            break;
          }
          nf += df;
          nr += dr;
        }
      }
    } else if (type === "k") {
      for (const [df, dr] of KING_OFFSETS) {
        const nf = file + df;
        const nr = rank + dr;
        if (!inBounds(nf, nr)) continue;
        const targetIndex = fileRankToIndex(nf, nr);
        const targetPiece = board[targetIndex];
        if (!targetPiece || sideOf(targetPiece) !== side) {
          moves.push({ from: i, to: targetIndex });
        }
      }
    }
  }

  return moves;
}

function makeMove(state, move) {
  const board = state.board.slice();
  const piece = board[move.from];
  const nextSide = state.side === "w" ? "b" : "w";
  let placed = piece;
  if (move.promotion) {
    placed = state.side === "w" ? move.promotion.toUpperCase() : move.promotion.toLowerCase();
  }
  board[move.from] = null;
  board[move.to] = placed;
  return { board, side: nextSide };
}

function generateLegalMoves(state) {
  const moves = generateMoves(state);
  const legal = [];
  for (const move of moves) {
    const next = makeMove(state, move);
    if (!inCheck(next, state.side)) {
      legal.push(move);
    }
  }
  return legal;
}

function evaluate(board) {
  let score = 0;
  for (let i = 0; i < 64; i += 1) {
    const piece = board[i];
    if (!piece) continue;
    const value = PIECE_VALUES[piece.toLowerCase()] || 0;
    score += isWhite(piece) ? value : -value;
  }
  return score;
}

function evaluateState(state) {
  return evaluate(state.board);
}

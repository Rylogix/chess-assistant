(() => {
  if (window.__chessAssistantInjected) return;
  window.__chessAssistantInjected = true;
  if (!location.href || location.href.startsWith("about:") || location.protocol === "edge:") {
    return;
  }
  const STORAGE_KEY = "chessAssistantState";
  const OWNER_KEY = "chessAssistantOwner";
  const CLIENT_ID = Math.random().toString(36).slice(2);
  const OWNER_TTL_MS = 5000;
  const LOG_PREFIX = "[Chess Assistant]";
  let worker = null;
  let boardContext = null;
  let observer = null;
  let discoveryTimer = null;
  let pendingRead = null;
  let lastPositionKey = "";
  let requestId = 0;
  let isOwner = true;
  let lastEvalBase = null;
  const ANALYSIS_TIME_MS = 15000;
  const MAX_DEPTH = 10;
  let workerUrl = null;
  let lastBoardSnapshot = null;
  let activePositionKey = "";
  let lastSuggestedMove = null;
  let lastLogKey = "";
  let state = {
    board: null,
    orientation: "white",
    sideToMove: null,
    suggestion: null,
    analysisStart: null,
    analysisElapsed: 0,
    analysisRunning: false,
    status: "Waiting for board",
    lastUpdate: null
  };

  function saveState() {
    chrome.storage.local.set({
      [STORAGE_KEY]: state
    });
  }

  function updateState(partial) {
    state = { ...state, ...partial, lastUpdate: Date.now() };
    saveState();
    chrome.runtime.sendMessage({ type: "chess-assistant-state", state });
  }

  function initWorker() {
    if (worker) return;
    try {
      if (!workerUrl) {
        const workerCode = `
          let currentRequestId = 0;
          const PIECE_VALUES = { p:100,n:320,b:330,r:500,q:900,k:20000 };
          const KNIGHT = [[1,2],[2,1],[2,-1],[1,-2],[-1,-2],[-2,-1],[-2,1],[-1,2]];
          const KING = [[1,1],[1,0],[1,-1],[0,-1],[-1,-1],[-1,0],[-1,1],[0,1]];
          const MATE = 100000;
          const TT = new Map();
          function isWhite(p){ return p && p===p.toUpperCase(); }
          function sideOf(p){ return isWhite(p) ? "w" : "b"; }
          function idxToFR(i){ return {f:i%8,r:Math.floor(i/8)}; }
          function frToIdx(f,r){ return r*8+f; }
          function inB(f,r){ return f>=0&&f<8&&r>=0&&r<8; }
          function removeCastling(c, rem){ if(!c) return ""; let n=c; for(const ch of rem){ n=n.replace(ch,""); } return n; }
          function findKing(board, side){ const t= side==="w" ? "K":"k"; for(let i=0;i<64;i++){ if(board[i]===t) return i; } return -1; }
          function isAttacked(board, sq, by){
            const {f,r}=idxToFR(sq);
            if(by==="w"){
              const rr=r-1;
              if(rr>=0){
                if(f-1>=0 && board[frToIdx(f-1,rr)]==="P") return true;
                if(f+1<8 && board[frToIdx(f+1,rr)]==="P") return true;
              }
            } else {
              const rr=r+1;
              if(rr<8){
                if(f-1>=0 && board[frToIdx(f-1,rr)]==="p") return true;
                if(f+1<8 && board[frToIdx(f+1,rr)]==="p") return true;
              }
            }
            for(const [df,dr] of KNIGHT){
              const nf=f+df, nr=r+dr;
              if(!inB(nf,nr)) continue;
              const p=board[frToIdx(nf,nr)];
              if(by==="w" && p==="N") return true;
              if(by==="b" && p==="n") return true;
            }
            const dirs=[[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
            for(const [df,dr] of dirs){
              let nf=f+df, nr=r+dr, dist=1;
              while(inB(nf,nr)){
                const p=board[frToIdx(nf,nr)];
                if(p){
                  const isW=isWhite(p);
                  if((by==="w" && isW) || (by==="b" && !isW)){
                    const t=p.toLowerCase();
                    if(dist===1 && t==="k") return true;
                    if(df===0||dr===0){ if(t==="r"||t==="q") return true; }
                    if(df!==0&&dr!==0){ if(t==="b"||t==="q") return true; }
                  }
                  break;
                }
                nf+=df; nr+=dr; dist++;
              }
            }
            return false;
          }
          function inCheck(state, side){
            const k=findKing(state.board, side);
            if(k===-1) return false;
            const opp=side==="w" ? "b":"w";
            return isAttacked(state.board, k, opp);
          }
          function genMoves(state){
            const moves=[]; const b=state.board; const side=state.side; const castling=state.castling||""; const ep=state.ep;
            for(let i=0;i<64;i++){
              const p=b[i]; if(!p) continue; if(sideOf(p)!==side) continue;
              const {f,r}=idxToFR(i); const t=p.toLowerCase();
              if(t==="p"){
                const dir= side==="w" ? 1 : -1;
                const start= side==="w" ? 1 : 6;
                const promo= side==="w" ? 7 : 0;
                const r1=r+dir;
                if(inB(f,r1)){
                  const idx=frToIdx(f,r1);
                  if(!b[idx]){
                    if(r1===promo) moves.push({from:i,to:idx,promotion:"q"});
                    else moves.push({from:i,to:idx});
                    if(r===start){
                      const r2=r+dir*2; const idx2=frToIdx(f,r2);
                      if(inB(f,r2)&&!b[idx2]) moves.push({from:i,to:idx2});
                    }
                  }
                }
                for(const df of [-1,1]){
                  const nf=f+df, nr=r+dir;
                  if(!inB(nf,nr)) continue;
                  const tidx=frToIdx(nf,nr); const tp=b[tidx];
                  if(tp && sideOf(tp)!==side){
                    if(nr===promo) moves.push({from:i,to:tidx,promotion:"q"});
                    else moves.push({from:i,to:tidx});
                  }
                  if(!tp && typeof ep==="number" && ep===tidx){
                    moves.push({from:i,to:tidx,enPassant:true});
                  }
                }
              } else if(t==="n"){
                for(const [df,dr] of KNIGHT){
                  const nf=f+df,nr=r+dr;
                  if(!inB(nf,nr)) continue;
                  const tidx=frToIdx(nf,nr); const tp=b[tidx];
                  if(!tp || sideOf(tp)!==side) moves.push({from:i,to:tidx});
                }
              } else if(t==="b"||t==="r"||t==="q"){
                const dirs=[];
                if(t==="b"||t==="q") dirs.push([1,1],[1,-1],[-1,1],[-1,-1]);
                if(t==="r"||t==="q") dirs.push([1,0],[-1,0],[0,1],[0,-1]);
                for(const [df,dr] of dirs){
                  let nf=f+df,nr=r+dr;
                  while(inB(nf,nr)){
                    const tidx=frToIdx(nf,nr); const tp=b[tidx];
                    if(!tp) moves.push({from:i,to:tidx});
                    else { if(sideOf(tp)!==side) moves.push({from:i,to:tidx}); break; }
                    nf+=df; nr+=dr;
                  }
                }
              } else if(t==="k"){
                for(const [df,dr] of KING){
                  const nf=f+df,nr=r+dr;
                  if(!inB(nf,nr)) continue;
                  const tidx=frToIdx(nf,nr); const tp=b[tidx];
                  if(!tp || sideOf(tp)!==side) moves.push({from:i,to:tidx});
                }
                if(side==="w" && i===4){
                  if(castling.includes("K")){
                    if(!b[5]&&!b[6] && b[7]==="R"){
                      const safe=!inCheck(state,"w") && !isAttacked(b,5,"b") && !isAttacked(b,6,"b");
                      if(safe) moves.push({from:i,to:6,castle:"K"});
                    }
                  }
                  if(castling.includes("Q")){
                    if(!b[3]&&!b[2]&&!b[1] && b[0]==="R"){
                      const safe=!inCheck(state,"w") && !isAttacked(b,3,"b") && !isAttacked(b,2,"b");
                      if(safe) moves.push({from:i,to:2,castle:"Q"});
                    }
                  }
                }
                if(side==="b" && i===60){
                  if(castling.includes("k")){
                    if(!b[61]&&!b[62] && b[63]==="r"){
                      const safe=!inCheck(state,"b") && !isAttacked(b,61,"w") && !isAttacked(b,62,"w");
                      if(safe) moves.push({from:i,to:62,castle:"k"});
                    }
                  }
                  if(castling.includes("q")){
                    if(!b[59]&&!b[58]&&!b[57] && b[56]==="r"){
                      const safe=!inCheck(state,"b") && !isAttacked(b,59,"w") && !isAttacked(b,58,"w");
                      if(safe) moves.push({from:i,to:58,castle:"q"});
                    }
                  }
                }
              }
            }
            return moves;
          }
          function makeMove(state, move){
            const b=state.board.slice(); const p=b[move.from];
            const next= state.side==="w" ? "b":"w";
            let placed=p; let castling=state.castling||""; let ep=null;
            if(move.promotion){ placed = state.side==="w" ? move.promotion.toUpperCase() : move.promotion.toLowerCase(); }
            const captured=b[move.to];
            b[move.from]=null; b[move.to]=placed;
            if(move.enPassant){
              const dir= state.side==="w" ? -1 : 1;
              b[move.to + dir*8]=null;
            }
            if(move.castle){
              if(move.castle==="K"){ b[7]=null; b[5]="R"; }
              if(move.castle==="Q"){ b[0]=null; b[3]="R"; }
              if(move.castle==="k"){ b[63]=null; b[61]="r"; }
              if(move.castle==="q"){ b[56]=null; b[59]="r"; }
            }
            if(p==="K") castling=removeCastling(castling,"KQ");
            if(p==="k") castling=removeCastling(castling,"kq");
            if(p==="R"){ if(move.from===0) castling=removeCastling(castling,"Q"); if(move.from===7) castling=removeCastling(castling,"K"); }
            if(p==="r"){ if(move.from===56) castling=removeCastling(castling,"q"); if(move.from===63) castling=removeCastling(castling,"k"); }
            if(captured==="R"){ if(move.to===0) castling=removeCastling(castling,"Q"); if(move.to===7) castling=removeCastling(castling,"K"); }
            if(captured==="r"){ if(move.to===56) castling=removeCastling(castling,"q"); if(move.to===63) castling=removeCastling(castling,"k"); }
            if(p && p.toLowerCase()==="p" && Math.abs(move.to-move.from)===16){
              const dir= state.side==="w" ? 1 : -1;
              ep = move.from + dir*8;
            }
            return { board:b, side:next, castling, ep };
          }
          function legalMoves(state){
            const m=genMoves(state); const out=[];
            for(const mv of m){ const n=makeMove(state,mv); if(!inCheck(n, state.side)) out.push(mv); }
            return out;
          }
          function evaluate(board){
            let s=0;
            let queens=0, majorMinor=0;
            const pawnsW=[], pawnsB=[];
            let wK=null, bK=null;
            let wR=0, bR=0, wQ=0, bQ=0, wM=0, bM=0, wP=0, bP=0;
            for(let i=0;i<64;i++){
              const p=board[i]; if(!p) continue;
              const v=PIECE_VALUES[p.toLowerCase()]||0; s+= isWhite(p)?v:-v;
              const t=p.toLowerCase();
              if(t==="q") queens++;
              if(t==="r"||t==="b"||t==="n") majorMinor++;
              if(t==="p"){ (isWhite(p)?pawnsW:pawnsB).push(i); }
              if(t==="k"){ if(isWhite(p)) wK=i; else bK=i; }
              if(t==="r"){ if(isWhite(p)) wR++; else bR++; }
              if(t==="q"){ if(isWhite(p)) wQ++; else bQ++; }
              if(t==="b"||t==="n"){ if(isWhite(p)) wM++; else bM++; }
              if(t==="p"){ if(isWhite(p)) wP++; else bP++; }
            }
            const isEndgame = queens===0 || majorMinor<=2;
            const file=i=>i%8, rank=i=>Math.floor(i/8);
            const manhattan=(a,b)=>Math.abs(file(a)-file(b))+Math.abs(rank(a)-rank(b));
            for(const idx of pawnsW){
              const r=rank(idx); s+= r*6;
              let passed=true; const f=file(idx);
              for(const p of pawnsB){ const pf=file(p), pr=rank(p); if(Math.abs(pf-f)<=1 && pr>r){ passed=false; break; } }
              if(passed) s+=20 + r*4;
            }
            for(const idx of pawnsB){
              const r=rank(idx); s-= (7-r)*6;
              let passed=true; const f=file(idx);
              for(const p of pawnsW){ const pf=file(p), pr=rank(p); if(Math.abs(pf-f)<=1 && pr<r){ passed=false; break; } }
              if(passed) s-=20 + (7-r)*4;
            }
            for(let i=0;i<64;i++){
              const p=board[i]; if(!p) continue;
              if(p.toLowerCase()!=="r") continue;
              const isW=isWhite(p); const r=rank(i); const f=file(i);
              if(isW && r===6) s+=20;
              if(!isW && r===1) s-=20;
              if(isW && bK!==null){
                const kf=file(bK), kr=rank(bK);
                if(kf===f) s+= Math.max(0, Math.abs(kr-r)-1)*3;
                if(kr===r) s+= Math.max(0, Math.abs(kf-f)-1)*3;
              }
              if(!isW && wK!==null){
                const kf=file(wK), kr=rank(wK);
                if(kf===f) s-= Math.max(0, Math.abs(kr-r)-1)*3;
                if(kr===r) s-= Math.max(0, Math.abs(kf-f)-1)*3;
              }
              let fileHasPawn=false;
              for(let rr=0; rr<8; rr++){
                const pp=board[rr*8+f];
                if(pp && pp.toLowerCase()==="p"){ fileHasPawn=true; break; }
              }
              if(!fileHasPawn) s+= isW ? 10 : -10;
            }
            if(isEndgame){
              if(wK!==null){
                const wf=file(wK), wr=rank(wK);
                const cd=Math.abs(wf-3.5)+Math.abs(wr-3.5);
                s+= Math.round((4.5-cd)*6);
              }
              if(bK!==null){
                const bf=file(bK), br=rank(bK);
                const cd=Math.abs(bf-3.5)+Math.abs(br-3.5);
                s-= Math.round((4.5-cd)*6);
              }
              if(wK!==null && bK!==null){
                const dist=manhattan(wK,bK);
                s+= (14-dist)*2;
              }
            }
            const onlyWhiteKR = wR===1 && wQ===0 && wM===0 && wP===0 && bR===0 && bQ===0 && bM===0 && bP===0 && wK!==null && bK!==null;
            const onlyBlackKR = bR===1 && bQ===0 && bM===0 && bP===0 && wR===0 && wQ===0 && wM===0 && wP===0 && wK!==null && bK!==null;
            const onlyWhiteKQ = wQ===1 && wR===0 && wM===0 && wP===0 && bR===0 && bQ===0 && bM===0 && bP===0 && wK!==null && bK!==null;
            const onlyBlackKQ = bQ===1 && bR===0 && bM===0 && bP===0 && wR===0 && wQ===0 && wM===0 && wP===0 && wK!==null && bK!==null;
            const edgeDist=i=>Math.min(file(i),7-file(i),rank(i),7-rank(i));
            if(onlyWhiteKR || onlyWhiteKQ){
              const dist=edgeDist(bK); s+= (3-dist) * (onlyWhiteKQ ? 80 : 50);
            }
            if(onlyBlackKR || onlyBlackKQ){
              const dist=edgeDist(wK); s-= (3-dist) * (onlyBlackKQ ? 80 : 50);
            }
            return s;
          }
          function scoreMove(state, move, lastMove){
            let s=0; const t=state.board[move.to];
            if(t){ s+=(PIECE_VALUES[t.toLowerCase()]||0)*10; const m=state.board[move.from]; if(m) s-=PIECE_VALUES[m.toLowerCase()]||0; }
            if(lastMove && move.from===lastMove.from && move.to===lastMove.to){ s-=50; }
            if(lastMove && move.from===lastMove.to && move.to===lastMove.from){ s-=200; }
            return s;
          }
          function orderMoves(state, moves, lastMove){
            return moves.map(m=>({m, s:scoreMove(state,m,lastMove)})).sort((a,b)=>b.s-a.s).map(e=>e.m);
          }
          function alphaBeta(state, depth, alpha, beta, deadline, lastMove){
            if(performance.now()>deadline) return {aborted:true};
            const tkey = keyOf(state, depth);
            const tentry = TT.get(tkey);
            if(tentry && tentry.depth >= depth){
              return { score: tentry.score, bestMove: tentry.bestMove };
            }
            const moves=legalMoves(state);
            if(moves.length===0){
              if(inCheck(state, state.side)){
                const mate = state.side==="w" ? -MATE+depth : MATE-depth;
                return { score: mate };
              }
              return { score: 0 };
            }
            if(depth===0) return { score: evaluate(state.board) };
            const max = state.side==="w";
            let best=null;
            const ordered=orderMoves(state, moves, lastMove);
            if(max){
              let val=-Infinity;
              for(const mv of ordered){
                const res=alphaBeta(makeMove(state,mv), depth-1, alpha, beta, deadline, lastMove);
                if(res.aborted) return res;
                if(res.score>val){ val=res.score; best=mv; }
                alpha=Math.max(alpha,val); if(alpha>=beta) break;
              }
              TT.set(tkey, { score: val, bestMove: best, depth });
              return { score: val, bestMove: best };
            } else {
              let val=Infinity;
              for(const mv of ordered){
                const res=alphaBeta(makeMove(state,mv), depth-1, alpha, beta, deadline, lastMove);
                if(res.aborted) return res;
                if(res.score<val){ val=res.score; best=mv; }
                beta=Math.min(beta,val); if(alpha>=beta) break;
              }
              TT.set(tkey, { score: val, bestMove: best, depth });
              return { score: val, bestMove: best };
            }
          }
          function search(state, maxDepth, timeMs, requestId, positionKey, lastMove){
            const start=performance.now(); const deadline=start+timeMs;
            let bestMove=null, bestScore=null;
            const openingMoves = legalMoves(state);
            if(openingMoves.length){
              bestMove = openingMoves[0];
              postMessage({ type:"bestmove", move: bestMove, score: null, depth: 0, elapsed: 0, positionKey });
            }
            for(let depth=1; depth<=maxDepth; depth++){
              const res=alphaBeta(state, depth, -Infinity, Infinity, deadline, lastMove);
              if(res.aborted || requestId!==currentRequestId) break;
              if(res.bestMove){
                bestMove=res.bestMove; bestScore=res.score;
                postMessage({ type:"bestmove", move: bestMove, score: bestScore, depth, elapsed: performance.now()-start, positionKey });
              }
            }
            postMessage({ type:"done", elapsed: performance.now()-start, positionKey });
          }
          onmessage = (e)=>{
            const msg=e.data; if(!msg) return;
            if(msg.type==="analyze"){
              currentRequestId = msg.requestId;
              search(
                { board: msg.position.board, side: msg.position.side, castling: msg.position.castling || "", ep: msg.position.ep },
                msg.maxDepth || 10,
                msg.timeMs || 15000,
                msg.requestId,
                msg.positionKey || "",
                msg.lastMove || null
              );
            }
          };
        `;
        const blob = new Blob([workerCode], { type: "text/javascript" });
        workerUrl = URL.createObjectURL(blob);
      }
      worker = new Worker(workerUrl);
    } catch (err) {
      worker = null;
      console.warn(LOG_PREFIX, "Worker blocked, falling back to local analysis", err);
      updateState({ status: "Local analysis (no worker)" });
      return;
    }
    worker.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === "bestmove") {
        if (msg.positionKey && msg.positionKey !== activePositionKey) {
          return;
        }
        let annotation = null;
        if (typeof msg.score === "number" && typeof lastEvalBase === "number") {
          const deltaRaw = msg.score - lastEvalBase;
          const delta = deltaRaw * (state.sideToMove === "w" ? 1 : -1);
          annotation = classifyDelta(delta);
        }
        if (msg.move && state.board && state.sideToMove) {
          const givesCheck = LocalSearch.isCheckAfterMove(state.board, state.sideToMove, msg.move);
          if (givesCheck) annotation = "Checking";
        }
        if (msg.move && state.board && !moveMatchesSide(state.board, state.sideToMove, msg.move)) {
          return;
        }
        if (msg.move && state.board && LocalSearch && LocalSearch.isLegalMove && !LocalSearch.isLegalMove(state.board, state.sideToMove, msg.move, state.castling, state.ep)) {
          return;
        }
        if (msg.move) {
          lastSuggestedMove = msg.move;
        }
        updateState({
          suggestion: msg.move || null,
          annotation,
          analysisElapsed: msg.elapsed || 0,
          analysisRunning: true,
          status: msg.status || "Analyzing"
        });
      } else if (msg.type === "done") {
        if (msg.positionKey && msg.positionKey !== activePositionKey) {
          return;
        }
        updateState({
          analysisElapsed: msg.elapsed || state.analysisElapsed || 0,
          analysisRunning: false,
          status: msg.status || "Idle"
        });
      }
    };
  }

  function classifyDelta(delta) {
    if (delta >= 300) return "Setting up";
    if (delta >= 100) return "Strong";
    if (delta >= -100) return "Steady";
    if (delta >= -300) return "Risky";
    if (delta >= -700) return "Mistake";
    return "Blunder";
  }

  function moveMatchesSide(board, side, move) {
    if (!move || !board) return false;
    const piece = board[move.from];
    if (!piece) return false;
    const isWhitePiece = piece === piece.toUpperCase();
    return side === "w" ? isWhitePiece : !isWhitePiece;
  }

  function inferMovedSide(prevBoard, nextBoard) {
    if (!prevBoard || !nextBoard) return null;
    let whiteChanges = 0;
    let blackChanges = 0;
    for (let i = 0; i < 64; i += 1) {
      const prev = prevBoard[i];
      const next = nextBoard[i];
      if (prev === next) continue;
      if (prev) {
        if (prev === prev.toUpperCase()) whiteChanges += 1;
        else blackChanges += 1;
      }
      if (next) {
        if (next === next.toUpperCase()) whiteChanges += 1;
        else blackChanges += 1;
      }
    }
    if (whiteChanges > blackChanges) return "w";
    if (blackChanges > whiteChanges) return "b";
    return null;
  }

  function claimOwnership() {
    isOwner = true;
  }

  function releaseOwnership() {
    // no-op
  }

  function ensureOwnership(callback) {
    isOwner = true;
    if (callback) callback(true);
  }

  function searchRootForBoard(root) {
    const selectors = [
      "chess-board",
      "wc-chess-board",
      "chess-board-player",
      "[data-board]",
      "[data-fen]",
      "[class*='board']",
      "[id*='board']"
    ];

    const candidates = new Map();

    for (const selector of selectors) {
      const nodes = root.querySelectorAll(selector);
      nodes.forEach((node) => {
        candidates.set(node, 0);
      });
    }

    const pieceNodes = deepQueryAll(root, ".piece, [class*='piece']");
    pieceNodes.forEach((node) => {
      const container = node.closest(
        "chess-board, wc-chess-board, chess-board-player, [class*='board'], [id*='board']"
      );
      if (container) candidates.set(container, 0);
    });

    let best = null;
    let bestScore = -1;

    candidates.forEach((_, node) => {
      const searchRoot = node.shadowRoot || node;
      const pieceCount = deepQueryAll(searchRoot, ".piece, [class*='piece']").length;
      const squareCount = deepQueryAll(searchRoot, "[class*='square-']").length;
      const fenAttr =
        node.getAttribute("data-fen") ||
        node.getAttribute("data-position") ||
        node.getAttribute("data-fen-string");
      const score = pieceCount + squareCount + (fenAttr ? 20 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    });

    if (!best) return null;
    return { host: best, root: best.shadowRoot || best };
  }

  function collectRoots() {
    const roots = [];
    const queue = [document];
    const seen = new Set();

    while (queue.length) {
      const root = queue.shift();
      if (!root || seen.has(root)) continue;
      seen.add(root);
      roots.push(root);

      const scope = root === document ? document.documentElement : root;
      if (!scope || !scope.querySelectorAll) continue;
      const elements = scope.querySelectorAll("*");
      elements.forEach((el) => {
        if (el.shadowRoot) queue.push(el.shadowRoot);
        if (el.tagName === "IFRAME") {
          try {
            if (el.contentDocument) queue.push(el.contentDocument);
          } catch (err) {
            // cross-origin iframe; ignore
          }
        }
      });
    }

    return roots;
  }

  function deepQueryAll(root, selector) {
    const results = [];
    const queue = [root];
    const seen = new Set();

    while (queue.length) {
      const current = queue.shift();
      if (!current || seen.has(current)) continue;
      seen.add(current);

      if (current.querySelectorAll) {
        results.push(...current.querySelectorAll(selector));
        const elements = current.querySelectorAll("*");
        elements.forEach((el) => {
          if (el.shadowRoot) queue.push(el.shadowRoot);
        });
      }
    }

    return results;
  }

  function findBoardRoot() {
    const roots = collectRoots();
    for (const root of roots) {
      const found = searchRootForBoard(root);
      if (found) return found;
    }
    return null;
  }

  function detectOrientation(host, root) {
    const target = host && host.classList ? host : root && root.host && root.host.classList ? root.host : null;
    if (!target) return "white";
    const cls = target.classList;
    if (
      cls.contains("flipped") ||
      cls.contains("orientation-black") ||
      cls.contains("board-flipped") ||
      cls.contains("black") && cls.contains("orientation")
    ) {
      return "black";
    }
    const attr =
      target.getAttribute("data-orientation") ||
      target.getAttribute("data-flipped") ||
      target.getAttribute("data-orientation-state");
    if (attr && String(attr).toLowerCase().includes("black")) {
      return "black";
    }
    return "white";
  }

  function hasAncestorClass(node, pattern) {
    let current = node;
    while (current && current !== document.body) {
      if (current.classList) {
        for (const cls of current.classList) {
          if (pattern.test(cls)) return true;
        }
      }
      current = current.parentElement;
    }
    return false;
  }

  function detectSideToMove() {
    return null;
  }

  function parseSquareFromClassList(classList) {
    for (const cls of classList) {
      const match = cls.match(/square-(\d)(\d)/);
      if (match) {
        const file = Number(match[1]) - 1;
        const rank = Number(match[2]) - 1;
        if (file >= 0 && file < 8 && rank >= 0 && rank < 8) {
          return { file, rank };
        }
      }
    }
    return null;
  }

  function findSquareForNode(node) {
    if (!node) return null;
    if (node.classList) {
      const direct = parseSquareFromClassList(node.classList);
      if (direct) return direct;
    }
    if (node.getAttribute) {
      const attr = node.getAttribute("data-square");
      if (attr && /^[a-h][1-8]$/i.test(attr)) {
        const square = attr.toLowerCase();
        const file = square.charCodeAt(0) - 97;
        const rank = Number(square[1]) - 1;
        return { file, rank };
      }
    }
    if (node.parentElement && node.parentElement.classList) {
      const parent = parseSquareFromClassList(node.parentElement.classList);
      if (parent) return parent;
    }
    if (node.dataset && node.dataset.square) {
      const square = String(node.dataset.square).trim().toLowerCase();
      if (/^[a-h][1-8]$/.test(square)) {
        const file = square.charCodeAt(0) - 97;
        const rank = Number(square[1]) - 1;
        return { file, rank };
      }
    }
    return null;
  }

  function parsePieceFromClassList(classList) {
    for (const cls of classList) {
      let match = cls.match(/^([wb])([prnbqk])$/i);
      if (!match) {
        match = cls.match(/^piece-([wb])([prnbqk])$/i);
      }
      if (!match) {
        match = cls.match(/^([wb])([prnbqk])[\-_]?/i);
      }
      if (match) {
        const side = match[1].toLowerCase();
        const kind = match[2].toLowerCase();
        const piece = side === "w" ? kind.toUpperCase() : kind;
        return piece;
      }
    }
    return null;
  }

  function parsePieceFromData(node) {
    const data =
      node.getAttribute("data-piece") ||
      node.getAttribute("data-type") ||
      node.getAttribute("data-piece-type");
    if (!data) return null;
    const match = String(data).match(/^([wb])([prnbqk])$/i);
    if (!match) return null;
    const side = match[1].toLowerCase();
    const kind = match[2].toLowerCase();
    return side === "w" ? kind.toUpperCase() : kind;
  }

  function extractFenFromNode(node) {
    if (!node) return null;
    if (node.getAttribute) {
      const attr =
        node.getAttribute("data-fen") ||
        node.getAttribute("data-position") ||
        node.getAttribute("data-fen-string");
      if (attr) return attr;
    }
    if (node.dataset) {
      if (node.dataset.fen) return node.dataset.fen;
      if (node.dataset.position) return node.dataset.position;
    }
    if (typeof node.fen === "string") return node.fen;
    if (typeof node.position === "string" && node.position.includes("/")) return node.position;
    return null;
  }

  function parseFen(fen) {
    if (!fen) return null;
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 2) return null;
    const boardPart = parts[0];
    const side = parts[1] === "b" ? "b" : "w";
    const castling = parts[2] && parts[2] !== "-" ? parts[2] : "";
    const ep = parts[3] && parts[3] !== "-" ? parts[3] : null;
    const rows = boardPart.split("/");
    if (rows.length !== 8) return null;
    const board = new Array(64).fill(null);

    for (let r = 0; r < 8; r += 1) {
      const row = rows[r];
      let file = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) {
          file += Number(ch);
        } else {
          if (file >= 8) return null;
          const index = (7 - r) * 8 + file;
          board[index] = ch;
          file += 1;
        }
      }
      if (file !== 8) return null;
    }

    let epIndex = null;
    if (ep && /^[a-h][1-8]$/i.test(ep)) {
      const file = ep.toLowerCase().charCodeAt(0) - 97;
      const rank = Number(ep[1]) - 1;
      epIndex = rank * 8 + file;
    }

    return { board, side, castling, ep: epIndex };
  }

  function readBoardState() {
    if (!boardContext) boardContext = findBoardRoot();
    const fallbackOrientation = "white";

    // If a piece is being dragged or a ghost piece is present, skip reading for now.
    if (document.querySelector(".piece.dragging, .piece.is-dragging, .dragging, .ghost, [data-dragging='true']")) {
      return null;
    }

    if (boardContext) {
      const { host, root } = boardContext;

      const fen =
        extractFenFromNode(host) ||
        (root && root.host ? extractFenFromNode(root.host) : null) ||
        (root && root.querySelector ? extractFenFromNode(root.querySelector("[data-fen], [data-position], [data-fen-string]")) : null);

      if (fen) {
        const parsed = parseFen(fen);
        if (parsed) {
          return {
            board: parsed.board,
            orientation: detectOrientation(host, root),
            sideToMove: parsed.side,
            castling: parsed.castling,
            ep: parsed.ep
          };
        }
      }

      const board = new Array(64).fill(null);
      const nodes = deepQueryAll(root, ".piece");
      const pieceNodes = nodes.length ? nodes : deepQueryAll(root, "[class*='piece']");

      pieceNodes.forEach((node) => {
        const square = findSquareForNode(node);
        if (!square) return;
        const piece = (node.classList ? parsePieceFromClassList(node.classList) : null) || parsePieceFromData(node);
        if (!piece) return;
        const index = square.rank * 8 + square.file;
        board[index] = piece;
      });

      const pieceCount = board.filter(Boolean).length;
      if (pieceCount > 0) {
        return {
          board,
          orientation: detectOrientation(host, root),
          sideToMove: detectSideToMove()
        };
      }
    }

    // Fallback: parse pieces across the whole document if board root is unclear
    const fallbackBoard = new Array(64).fill(null);
    const globalNodes = deepQueryAll(document, ".piece");
    const globalPieceNodes = globalNodes.length ? globalNodes : deepQueryAll(document, "[class*='piece']");
    globalPieceNodes.forEach((node) => {
      const square = findSquareForNode(node);
      if (!square) return;
      const piece = (node.classList ? parsePieceFromClassList(node.classList) : null) || parsePieceFromData(node);
      if (!piece) return;
      const index = square.rank * 8 + square.file;
      fallbackBoard[index] = piece;
    });

    // Global FEN fallback if board root doesn't expose it.
    const fenNodes = document.querySelectorAll("[data-fen], [data-position], [data-fen-string]");
    let bestFen = null;
    fenNodes.forEach((node) => {
      const candidate = extractFenFromNode(node);
      if (candidate && candidate.includes("/")) {
        if (!bestFen || candidate.length > bestFen.length) {
          bestFen = candidate;
        }
      }
    });
    if (bestFen) {
      const parsed = parseFen(bestFen);
      if (parsed) {
        return {
          board: parsed.board,
          orientation: fallbackOrientation,
          sideToMove: parsed.side,
          castling: parsed.castling,
          ep: parsed.ep
        };
      }
    }

    if (fallbackBoard.some(Boolean)) {
      return {
        board: fallbackBoard,
        orientation: fallbackOrientation,
        sideToMove: detectSideToMove()
      };
    }

    return null;
  }

  function positionKey(position) {
    if (!position || !position.board) return "";
    return `${position.sideToMove}|${position.board.map((p) => p || ".").join("")}`;
  }

  // No user-configured settings; analysis runs for a fixed time budget.

  function analyzePosition(position) {
    if (!position) return;
    const playerSide = position.orientation === "black" ? "b" : "w";
    if (position.sideToMove !== "w" && position.sideToMove !== "b") {
      position.sideToMove = playerSide;
    }
    const key = positionKey(position);
    if (key === lastPositionKey) return;
    lastPositionKey = key;
    activePositionKey = key;
    const movedSide = inferMovedSide(lastBoardSnapshot, position.board);
    lastBoardSnapshot = position.board.slice();
    if (movedSide === playerSide) {
      updateState({
        board: position.board,
        orientation: position.orientation,
        sideToMove: position.sideToMove,
        suggestion: null,
        annotation: null,
        analysisRunning: false,
        status: "Waiting for opponent move"
      });
      return;
    }
    if (key !== lastLogKey) {
      lastLogKey = key;
      const pieceCount = position.board ? position.board.filter(Boolean).length : 0;
      console.info(LOG_PREFIX, "Position detected", {
        pieces: pieceCount,
        side: position.sideToMove,
        orientation: position.orientation,
        frame: location.href
      });
    }

    requestId += 1;
    initWorker();

    lastEvalBase = LocalSearch.evaluate(position.board);

    updateState({
      board: position.board,
      orientation: position.orientation,
      sideToMove: position.sideToMove,
      analysisStart: Date.now(),
      analysisElapsed: 0,
      analysisRunning: true,
      status: "Analyzing"
    });

    if (worker) {
      // Seed a quick suggestion to avoid waiting for deep search.
      try {
        const quick = LocalSearch.run(
          { board: position.board, side: position.sideToMove },
          1,
          50
        );
        if (quick && quick.move) {
          updateState({
            suggestion: quick.move,
            annotation: "Setting up"
          });
        }
      } catch (err) {
        // ignore quick seed errors
      }
      worker.postMessage({
        type: "analyze",
        requestId,
        maxDepth: MAX_DEPTH,
        timeMs: ANALYSIS_TIME_MS,
        lastMove: lastSuggestedMove ? { from: lastSuggestedMove.from, to: lastSuggestedMove.to } : null,
        position: {
          board: position.board,
          side: position.sideToMove,
          castling: position.castling || "",
          ep: typeof position.ep === "number" ? position.ep : null
        },
        positionKey: activePositionKey
      });
      return;
    }

    updateState({
      analysisRunning: false,
      status: "Worker unavailable"
    });
  }

  let pendingConfirm = null;
  function scheduleRead() {
    if (pendingRead) clearTimeout(pendingRead);
    pendingRead = setTimeout(() => {
      pendingRead = null;
      let position = null;
      try {
        position = readBoardState();
      } catch (err) {
        console.warn("Chess assistant read error", err);
        updateState({ status: "Board read error", analysisRunning: false });
        return;
      }
      if (!position) {
        if (observer) observer.disconnect();
        observer = null;
        boardContext = null;
        updateState({ status: "Waiting for board", analysisRunning: false });
        releaseOwnership();
        if (!discoveryTimer) {
          discoveryTimer = setInterval(discoverBoard, 1000);
        }
        return;
      }

      claimOwnership();
      const pieceCount = position.board ? position.board.filter(Boolean).length : 0;
      if (pieceCount > 0) {
        updateState({ status: `Board detected (${pieceCount} pieces)` });
      }
      // Confirm the board state is stable before analyzing (avoids invalid drag moves).
      if (pendingConfirm) clearTimeout(pendingConfirm);
      const firstKey = positionKey(position);
      pendingConfirm = setTimeout(() => {
        let confirm = null;
        try {
          confirm = readBoardState();
        } catch (err) {
          return;
        }
        if (!confirm) return;
        const confirmKey = positionKey(confirm);
        if (confirmKey !== firstKey) return;
        analyzePosition(confirm);
      }, 120);
    }, 120);
  }

  function observeBoard() {
    if (!boardContext) return;
    if (observer) observer.disconnect();
    const target = boardContext.root || boardContext.host;
    if (!target) return;
    observer = new MutationObserver(scheduleRead);
    observer.observe(target, { attributes: true, childList: true, subtree: true });
    scheduleRead();
  }

  function discoverBoard() {
    boardContext = findBoardRoot();
    if (boardContext) {
      ensureOwnership();
      if (discoveryTimer) clearInterval(discoveryTimer);
      discoveryTimer = null;
      observeBoard();
      scheduleRead();
      return;
    }
    scheduleRead();
  }

  function start() {
    initWorker();
    discoverBoard();
    if (!boardContext) {
      discoveryTimer = setInterval(discoverBoard, 1000);
    }
  }

  console.info(LOG_PREFIX, "Content script loaded", location.href);
  if (location.href && location.href.startsWith("http")) {
    chrome.storage.local.set({
      chessAssistantPing: { ts: Date.now(), url: location.href }
    });
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message && message.type === "chess-assistant-ping") {
      if (location.href && location.href.startsWith("http")) {
        sendResponse({ ok: true, url: location.href });
      } else {
        sendResponse({ ok: true, url: "" });
      }
    }
  });
  start();
})();


var LocalSearch = window.__chessAssistantLocalSearch;
if (!LocalSearch) {
  LocalSearch = (() => {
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

  function removeCastling(castling, remove) {
    if (!castling) return "";
    let next = castling;
    for (const ch of remove) {
      next = next.replace(ch, "");
    }
    return next;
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

    for (const [df, dr] of KNIGHT_OFFSETS) {
      const nf = file + df;
      const nr = rank + dr;
      if (!inBounds(nf, nr)) continue;
      const piece = board[fileRankToIndex(nf, nr)];
      if (!piece) continue;
      if (bySide === "w" && piece === "N") return true;
      if (bySide === "b" && piece === "n") return true;
    }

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
        if (!targetPiece && typeof state.ep === "number" && state.ep === targetIndex) {
          moves.push({ from: i, to: targetIndex, enPassant: true });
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

      const castling = state.castling || "";
      if (side === "w" && i === 4) {
        if (castling.includes("K")) {
          const f1 = 5;
          const g1 = 6;
          if (!board[f1] && !board[g1]) {
            const safe =
              !inCheck(state, "w") &&
              !isSquareAttacked(board, f1, "b") &&
              !isSquareAttacked(board, g1, "b") &&
              board[7] === "R";
            if (safe) moves.push({ from: i, to: g1, castle: "K" });
          }
        }
        if (castling.includes("Q")) {
          const d1 = 3;
          const c1 = 2;
          const b1 = 1;
          if (!board[d1] && !board[c1] && !board[b1]) {
            const safe =
              !inCheck(state, "w") &&
              !isSquareAttacked(board, d1, "b") &&
              !isSquareAttacked(board, c1, "b") &&
              board[0] === "R";
            if (safe) moves.push({ from: i, to: c1, castle: "Q" });
          }
        }
      }

      if (side === "b" && i === 60) {
        if (castling.includes("k")) {
          const f8 = 61;
          const g8 = 62;
          if (!board[f8] && !board[g8]) {
            const safe =
              !inCheck(state, "b") &&
              !isSquareAttacked(board, f8, "w") &&
              !isSquareAttacked(board, g8, "w") &&
              board[63] === "r";
            if (safe) moves.push({ from: i, to: g8, castle: "k" });
          }
        }
        if (castling.includes("q")) {
          const d8 = 59;
          const c8 = 58;
          const b8 = 57;
          if (!board[d8] && !board[c8] && !board[b8]) {
            const safe =
              !inCheck(state, "b") &&
              !isSquareAttacked(board, d8, "w") &&
              !isSquareAttacked(board, c8, "w") &&
              board[56] === "r";
            if (safe) moves.push({ from: i, to: c8, castle: "q" });
          }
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
    let castling = state.castling || "";
    let ep = null;

    if (move.promotion) {
      placed = state.side === "w" ? move.promotion.toUpperCase() : move.promotion.toLowerCase();
    }

    const captured = board[move.to];
    board[move.from] = null;
    board[move.to] = placed;

    // En passant capture
    if (move.enPassant) {
      const dir = state.side === "w" ? -1 : 1;
      const capIndex = move.to + dir * 8;
      board[capIndex] = null;
    }

    // Castling move: move rook
    if (move.castle) {
      if (move.castle === "K") {
        board[7] = null;
        board[5] = "R";
      } else if (move.castle === "Q") {
        board[0] = null;
        board[3] = "R";
      } else if (move.castle === "k") {
        board[63] = null;
        board[61] = "r";
      } else if (move.castle === "q") {
        board[56] = null;
        board[59] = "r";
      }
    }

    // Update castling rights if king or rook moved/captured
    if (piece === "K") castling = removeCastling(castling, "KQ");
    if (piece === "k") castling = removeCastling(castling, "kq");
    if (piece === "R") {
      if (move.from === 0) castling = removeCastling(castling, "Q");
      if (move.from === 7) castling = removeCastling(castling, "K");
    }
    if (piece === "r") {
      if (move.from === 56) castling = removeCastling(castling, "q");
      if (move.from === 63) castling = removeCastling(castling, "k");
    }
    if (captured === "R") {
      if (move.to === 0) castling = removeCastling(castling, "Q");
      if (move.to === 7) castling = removeCastling(castling, "K");
    }
    if (captured === "r") {
      if (move.to === 56) castling = removeCastling(castling, "q");
      if (move.to === 63) castling = removeCastling(castling, "k");
    }

    // Set en passant target after a double pawn push
    if (piece && piece.toLowerCase() === "p" && Math.abs(move.to - move.from) === 16) {
      const dir = state.side === "w" ? 1 : -1;
      ep = move.from + dir * 8;
    }

    return { board, side: nextSide, castling, ep };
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
    let queens = 0;
    let majorMinor = 0;
    const pawnsWhite = [];
    const pawnsBlack = [];
    let whiteKing = null;
    let blackKing = null;
    let whiteRooks = 0;
    let blackRooks = 0;
    let whiteQueens = 0;
    let blackQueens = 0;
    let whiteMinors = 0;
    let blackMinors = 0;
    let whitePawns = 0;
    let blackPawns = 0;

    for (let i = 0; i < 64; i += 1) {
      const piece = board[i];
      if (!piece) continue;
      const value = PIECE_VALUES[piece.toLowerCase()] || 0;
      const isW = isWhite(piece);
      score += isW ? value : -value;
      const type = piece.toLowerCase();
      if (type === "q") queens += 1;
      if (type === "r" || type === "b" || type === "n") majorMinor += 1;
      if (type === "p") {
        if (isW) pawnsWhite.push(i);
        else pawnsBlack.push(i);
      }
      if (type === "r") {
        if (isW) whiteRooks += 1;
        else blackRooks += 1;
      }
      if (type === "q") {
        if (isW) whiteQueens += 1;
        else blackQueens += 1;
      }
      if (type === "b" || type === "n") {
        if (isW) whiteMinors += 1;
        else blackMinors += 1;
      }
      if (type === "p") {
        if (isW) whitePawns += 1;
        else blackPawns += 1;
      }
      if (type === "k") {
        if (isW) whiteKing = i;
        else blackKing = i;
      }
    }

    const isEndgame = queens === 0 || majorMinor <= 2;

    function fileOf(idx) { return idx % 8; }
    function rankOf(idx) { return Math.floor(idx / 8); }
    function manhattan(a, b) {
      return Math.abs(fileOf(a) - fileOf(b)) + Math.abs(rankOf(a) - rankOf(b));
    }

    // Pawn advancement + passed pawns
    for (const idx of pawnsWhite) {
      const r = rankOf(idx);
      score += r * 6;
      let passed = true;
      const f = fileOf(idx);
      for (const p of pawnsBlack) {
        const pf = fileOf(p);
        const pr = rankOf(p);
        if (Math.abs(pf - f) <= 1 && pr > r) {
          passed = false;
          break;
        }
      }
      if (passed) score += 20 + r * 4;
    }
    for (const idx of pawnsBlack) {
      const r = rankOf(idx);
      score -= (7 - r) * 6;
      let passed = true;
      const f = fileOf(idx);
      for (const p of pawnsWhite) {
        const pf = fileOf(p);
        const pr = rankOf(p);
        if (Math.abs(pf - f) <= 1 && pr < r) {
          passed = false;
          break;
        }
      }
      if (passed) score -= 20 + (7 - r) * 4;
    }

    // Rook activity: 7th rank + open file
    for (let i = 0; i < 64; i += 1) {
      const piece = board[i];
      if (!piece) continue;
      const type = piece.toLowerCase();
      if (type !== "r") continue;
      const isW = isWhite(piece);
      const r = rankOf(i);
      const f = fileOf(i);
      if (isW && r === 6) score += 20;
      if (!isW && r === 1) score -= 20;
      if (isW && blackKing !== null) {
        const kf = fileOf(blackKing);
        const kr = rankOf(blackKing);
        if (kf === f) score += Math.max(0, Math.abs(kr - r) - 1) * 3;
        if (kr === r) score += Math.max(0, Math.abs(kf - f) - 1) * 3;
      }
      if (!isW && whiteKing !== null) {
        const kf = fileOf(whiteKing);
        const kr = rankOf(whiteKing);
        if (kf === f) score -= Math.max(0, Math.abs(kr - r) - 1) * 3;
        if (kr === r) score -= Math.max(0, Math.abs(kf - f) - 1) * 3;
      }
      let fileHasPawn = false;
      for (let rr = 0; rr < 8; rr += 1) {
        const p = board[rr * 8 + f];
        if (p && p.toLowerCase() === "p") {
          fileHasPawn = true;
          break;
        }
      }
      if (!fileHasPawn) score += isW ? 10 : -10;
    }

    if (isEndgame) {
      // King activity: closer to center, and closer to enemy king.
      if (whiteKing !== null) {
        const wf = fileOf(whiteKing);
        const wr = rankOf(whiteKing);
        const centerDist = Math.abs(wf - 3.5) + Math.abs(wr - 3.5);
        score += Math.round((4.5 - centerDist) * 6);
      }
      if (blackKing !== null) {
        const bf = fileOf(blackKing);
        const br = rankOf(blackKing);
        const centerDist = Math.abs(bf - 3.5) + Math.abs(br - 3.5);
        score -= Math.round((4.5 - centerDist) * 6);
      }
      if (whiteKing !== null && blackKing !== null) {
        const dist = manhattan(whiteKing, blackKing);
        score += (14 - dist) * 2;
      }
    }

    // Basic mate pattern heuristics: K+R vs K, K+Q vs K
    const onlyWhiteKR =
      whiteRooks === 1 && whiteQueens === 0 && whiteMinors === 0 && whitePawns === 0 &&
      blackRooks === 0 && blackQueens === 0 && blackMinors === 0 && blackPawns === 0 &&
      whiteKing !== null && blackKing !== null;
    const onlyBlackKR =
      blackRooks === 1 && blackQueens === 0 && blackMinors === 0 && blackPawns === 0 &&
      whiteRooks === 0 && whiteQueens === 0 && whiteMinors === 0 && whitePawns === 0 &&
      whiteKing !== null && blackKing !== null;
    const onlyWhiteKQ =
      whiteQueens === 1 && whiteRooks === 0 && whiteMinors === 0 && whitePawns === 0 &&
      blackRooks === 0 && blackQueens === 0 && blackMinors === 0 && blackPawns === 0 &&
      whiteKing !== null && blackKing !== null;
    const onlyBlackKQ =
      blackQueens === 1 && blackRooks === 0 && blackMinors === 0 && blackPawns === 0 &&
      whiteRooks === 0 && whiteQueens === 0 && whiteMinors === 0 && whitePawns === 0 &&
      whiteKing !== null && blackKing !== null;

    function edgeDistance(idx) {
      const f = fileOf(idx);
      const r = rankOf(idx);
      return Math.min(f, 7 - f, r, 7 - r);
    }

    if (onlyWhiteKR || onlyWhiteKQ) {
      const distEdge = edgeDistance(blackKing);
      score += (3 - distEdge) * (onlyWhiteKQ ? 80 : 50);
    }
    if (onlyBlackKR || onlyBlackKQ) {
      const distEdge = edgeDistance(whiteKing);
      score -= (3 - distEdge) * (onlyBlackKQ ? 80 : 50);
    }

    return score;
  }

  function isCheckAfterMove(board, side, move) {
    const next = makeMove({ board, side }, move);
    const opponent = side === "w" ? "b" : "w";
    return inCheck(next, opponent);
  }

  function isLegalMove(board, side, move, castling, ep) {
    const legal = generateLegalMoves({ board, side, castling: castling || "", ep: typeof ep === "number" ? ep : null });
    return legal.some((m) => m.from === move.from && m.to === move.to && (m.promotion || null) === (move.promotion || null) && !!m.enPassant === !!move.enPassant && (m.castle || "") === (move.castle || ""));
  }

  function scoreMoveForOrdering(state, move) {
    let score = 0;
    const target = state.board[move.to];
    if (target) {
      score += (PIECE_VALUES[target.toLowerCase()] || 0) * 10;
      const mover = state.board[move.from];
      if (mover) {
        score -= PIECE_VALUES[mover.toLowerCase()] || 0;
      }
    }
    if (isCheckAfterMove(state.board, state.side, move)) {
      score += 900;
    }
    return score;
  }

  function orderMoves(state, moves) {
    return moves
      .map((move) => ({ move, score: scoreMoveForOrdering(state, move) }))
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.move);
  }

  function alphaBeta(state, depth, alpha, beta, deadline) {
    if (performance.now() > deadline) {
      return { aborted: true };
    }

    const legalMoves = generateLegalMoves(state);
    if (legalMoves.length === 0) {
      if (inCheck(state, state.side)) {
        const mateScore = state.side === "w" ? -100000 + depth : 100000 - depth;
        return { score: mateScore };
      }
      return { score: 0 };
    }
    if (depth === 0) {
      return { score: evaluate(state.board) };
    }

    const maximizing = state.side === "w";
    let bestMove = null;
    const orderedMoves = orderMoves(state, legalMoves);

    if (maximizing) {
      let value = -Infinity;
      for (const move of orderedMoves) {
        const next = makeMove(state, move);
        const result = alphaBeta(next, depth - 1, alpha, beta, deadline);
        if (result.aborted) return result;
        if (result.score > value) {
          value = result.score;
          bestMove = move;
        }
        alpha = Math.max(alpha, value);
        if (alpha >= beta) break;
      }
      return { score: value, bestMove };
    }

    let value = Infinity;
    for (const move of orderedMoves) {
      const next = makeMove(state, move);
      const result = alphaBeta(next, depth - 1, alpha, beta, deadline);
      if (result.aborted) return result;
      if (result.score < value) {
        value = result.score;
        bestMove = move;
      }
      beta = Math.min(beta, value);
      if (alpha >= beta) break;
    }
    return { score: value, bestMove };
  }

  function run(state, maxDepth, timeLimitMs, onUpdate) {
    const start = performance.now();
    const deadline = start + timeLimitMs;
    let bestMove = null;
    let bestScore = null;

    const depthLimit = Math.max(1, Math.min(12, maxDepth || 10));
    for (let depth = 1; depth <= depthLimit; depth += 1) {
      const result = alphaBeta(state, depth, -Infinity, Infinity, deadline);
      if (result.aborted) break;
      if (result.bestMove) {
        bestMove = result.bestMove;
        bestScore = result.score;
        if (onUpdate) {
          onUpdate({ move: bestMove, score: bestScore, depth, elapsed: performance.now() - start });
        }
      }
    }

    return { move: bestMove, score: bestScore };
  }

  return { run, evaluate, isCheckAfterMove, isLegalMove };
})();
  window.__chessAssistantLocalSearch = LocalSearch;
}
          function keyOf(state, depth){
            const boardKey = state.board.map(p => p || ".").join("");
            const castle = state.castling || "";
            const ep = (typeof state.ep === "number") ? state.ep : "-";
            return boardKey + "|" + state.side + "|" + castle + "|" + ep + "|" + depth;
          }

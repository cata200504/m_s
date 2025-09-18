/* script.js
   Calculadora Simplex (Big-M) — Implementación cliente
   - Maneja Maximizar/Minimizar
   - Admite <=, >=, =
   - Construye tableau con variables de holgura/superávit/artificiales
   - Big-M: penalidad grande para variables artificiales
   - Itera automáticamente hasta optimalidad, ilimitado o no factible.
*/

(() => {
  // ------ Configurables ------
  const M = 1e6; // Big-M penalty (ajustable si es necesario)
  const EPS = 1e-9;

  // ------ Helpers DOM ------
  const $ = (id) => document.getElementById(id);

  const optType = $('opt-type');
  const numVars = $('num-vars');
  const numCons = $('num-cons');
  const generateBtn = $('generate');
  const constraintsArea = $('constraints-area');
  const objectiveRow = $('objective-row');
  const solveBtn = $('solve');
  const clearBtn = $('clearForm');
  const summaryDiv = $('summary');
  const tableauxDiv = $('tableaux');
  const exportBtn = $('export');

  // Initialize form
  function makeForm() {
    const n = parseInt(numVars.value, 10);
    const m = parseInt(numCons.value, 10);

    // Objective
    objectiveRow.innerHTML = '';
    for (let j = 0; j < n; j++) {
      const wrap = document.createElement('div');
      wrap.className = 'var';
      wrap.innerHTML = `
        <label>x<sub>${j+1}</sub></label>
        <input class="obj-coef" type="text" value="${j===0? '1' : '0'}" />
      `;
      objectiveRow.appendChild(wrap);
    }

    // Constraints
    constraintsArea.innerHTML = '';
    const list = document.createElement('div');
    list.className = 'constraints-list';
    for (let i = 0; i < m; i++){
      const row = document.createElement('div');
      row.className = 'constraint';
      let inner = '<div style="display:flex;gap:6px;align-items:center">';
      for (let j = 0; j < n; j++){
        inner += `<input class="coef coef-${i}-${j}" type="text" placeholder="a${i+1}${j+1}" value="${(i===j)? '1' : '0'}" />`;
      }
      inner += '</div>';
      inner += `
        <select class="ineq">
          <option value="<=">≤</option>
          <option value=">=">≥</option>
          <option value="=">=</option>
        </select>
        <input class="rhs" type="text" value="${i===0? '8' : i===1?'6':'10'}" />
        <button class="remove muted" title="Quitar" type="button">✕</button>
      `;
      row.innerHTML = inner;
      list.appendChild(row);

      // remove handler
      row.querySelector('.remove').addEventListener('click', () => {
        list.removeChild(row);
      });
    }

    // add "añadir" control
    const addBtn = document.createElement('button');
    addBtn.textContent = "+ Añadir restricción";
    addBtn.type = 'button';
    addBtn.className = 'muted';
    addBtn.addEventListener('click', () => {
      addConstraintRow(list, n);
    });

    constraintsArea.appendChild(list);
    constraintsArea.appendChild(addBtn);
  }

  function addConstraintRow(container, numVariables){
    const row = document.createElement('div');
    row.className = 'constraint';
    let inner = '<div style="display:flex;gap:6px;align-items:center">';
    for (let j = 0; j < numVariables; j++){
      inner += `<input class="coef" type="text" placeholder="0" value="0" />`;
    }
    inner += '</div>';
    inner += `
      <select class="ineq">
        <option value="<=">≤</option>
        <option value=">=">≥</option>
        <option value="=">=</option>
      </select>
      <input class="rhs" type="text" value="0" />
      <button class="remove muted" title="Quitar" type="button">✕</button>
    `;
    row.innerHTML = inner;
    container.appendChild(row);
    row.querySelector('.remove').addEventListener('click', () => container.removeChild(row));
  }

  // utility parse float safe
  function parseNum(str){
    const s = String(str).trim();
    if (s === '') return 0;
    const val = Number(s);
    return Number.isFinite(val) ? val : NaN;
  }

  // read problem from form
  function readProblem(){
    const type = optType.value; // max|min
    const n = objectiveRow.querySelectorAll('.obj-coef').length;
    const objCoefs = Array.from(objectiveRow.querySelectorAll('.obj-coef')).map(i => parseNum(i.value));
    const constraintNodes = Array.from(constraintsArea.querySelectorAll('.constraint'));
    const constraints = constraintNodes.map(node => {
      const coefs = Array.from(node.querySelectorAll('.coef')).map(i => parseNum(i.value));
      const ineq = node.querySelector('.ineq').value;
      const rhs = parseNum(node.querySelector('.rhs').value);
      return { coefs, ineq, rhs };
    });

    // validation
    if (objCoefs.some(v => Number.isNaN(v))) throw new Error("Coeficientes objetivo inválidos");
    for (const c of constraints) {
      if (c.coefs.length !== n) throw new Error("Cada restricción debe tener el mismo número de coeficientes que variables");
      if (c.coefs.some(v => Number.isNaN(v)) || Number.isNaN(c.rhs)) throw new Error("Coeficiente o rhs inválido en restricciones");
    }

    return { type, n, objCoefs, constraints };
  }

  // Build tableau using Big-M approach
  function buildTableau(problem){
    // problem: {type, n, objCoefs, constraints}
    // We will build:
    // - columns: original variables x1..xn, slack vars, surplus vars (as negative slack), artificial vars
    // - table: m constraint rows + 1 objective row
    const { type, n, objCoefs, constraints } = problem;
    // if minimization, convert: minimize f => maximize -f
    let objective = objCoefs.slice();
    let isMin = (type === 'min');
    if (isMin) objective = objective.map(v => -v);

    const m = constraints.length;
    // columns bookkeeping
    const varNames = [];
    for (let j=0;j<n;j++) varNames.push(`x${j+1}`);

    const rows = []; // each with: coefs for original vars (length n), then extra columns filled later, rhs, basicVar index
    // We'll add slack/surplus/artificial dynamically
    let slackCount = 0, artificialCount = 0, surplusCount = 0;
    const rowMeta = []; // hold for each constraint which extra vars added and the index

    // first pass to decide extra vars counts and mark types
    for (let i=0;i<m;i++){
      const c = constraints[i];
      if (c.ineq === '<='){
        slackCount++;
        rowMeta.push({type:'slack'}); // will add slack var
      } else if (c.ineq === '>='){
        surplusCount++;
        artificialCount++;
        rowMeta.push({type:'surplus+art'}); // -surplus + artificial
      } else { // "="
        artificialCount++;
        rowMeta.push({type:'art'}); // artificial only
      }
    }

    // Build final column ordering: originals, slacks, surplus (note surplus will be negative in row), artificials
    const slackIndices = [];
    const surplusIndices = [];
    const artIndices = [];

    // base columns count
    const totalCols = n + slackCount + surplusCount + artificialCount;

    // assemble varNames with added columns
    let colIdx = n;
    for (let s=0;s<slackCount;s++){
      varNames.push(`s${s+1}`);
      slackIndices.push(colIdx++);
    }
    for (let s=0;s<surplusCount;s++){
      varNames.push(`r${s+1}`); // r = surplus
      surplusIndices.push(colIdx++);
    }
    for (let a=0;a<artificialCount;a++){
      varNames.push(`a${a+1}`);
      artIndices.push(colIdx++);
    }

    // Build each constraint row coefficients into full length
    let sCounter=0, rCounter=0, aCounter=0;
    for (let i=0;i<m;i++){
      const c = constraints[i];
      // base row: originals
      const full = new Array(totalCols).fill(0);
      for (let j=0;j<n;j++) full[j] = c.coefs[j];
      let basicVar = null; // index of basic var for this row if slack or artificial
      if (rowMeta[i].type === 'slack'){
        // add slack +1
        const idx = slackIndices[sCounter++];
        full[idx] = 1;
        basicVar = idx;
      } else if (rowMeta[i].type === 'surplus+art'){
        // add surplus (-1) and artificial (+1)
        const ridx = surplusIndices[rCounter++];
        const aidx = artIndices[aCounter++];
        full[ridx] = -1;
        full[aidx] = 1;
        basicVar = aidx; // artificial in basis initially
      } else if (rowMeta[i].type === 'art'){
        const aidx = artIndices[aCounter++];
        full[aidx] = 1;
        basicVar = aidx;
      }
      rows.push({coefs: full, rhs: c.rhs, basic: basicVar});
    }

    // objective row: length totalCols + rhs
    // Initialization: objective row in simplex tableau usually stores reduced costs: we will keep row 'zRow' as coefficients for tableau (negated for maximization)
    // Basic approach: make initial objective row = -(objective) for original vars, zeros for other columns.
    const zRow = new Array(totalCols).fill(0);
    for (let j=0;j<n;j++) zRow[j] = -objective[j]; // negative because tableau uses z - sum(cj*xj)
    let zRhs = 0;

    // Big-M adjustments: For each artificial var a_k in basis, we must adjust objective row by -M * (that row)
    // For maximization, to penalize artificial in objective we add -M * a_k to objective coefficients (i.e. zRow -= M*(row coefs) and zRhs -= M*rhs) or equivalently zRow = zRow - M*row
    // But we also need to set coefficient for artificial var itself to -M initially
    // We'll loop through rows to find artificials in basis and apply adjustments
    let artIndexList = artIndices.slice(); // copy
    for (let i=0;i<m;i++){
      const basic = rows[i].basic;
      if (basic !== null && artIndexList.includes(basic)){
        // this row has an artificial in basis
        const factor = -M;
        for (let col=0; col<totalCols; col++){
          zRow[col] += factor * rows[i].coefs[col];
        }
        zRhs += factor * rows[i].rhs;
      }
    }
    // Also, ensure coefficients for artificial vars in objective row include penalty (if not already from adjustment)
    for (let ai of artIndices){
      // we want the objective reduced cost to include -M for artificial (if not adjusted already)
      // But above adjustment usually produces those entries; to be safe do:
      zRow[ai] += -M;
    }

    // Build structured tableau object
    const tableau = { rows, zRow, zRhs, varNames, nOriginal: n, artIndices, slackIndices, surplusIndices };
    return tableau;
  }

  // Render tableau (for UI)
  function renderTableau(tableau, iteration){
    const container = document.createElement('div');
    container.className = 'tableau';
    const title = document.createElement('div');
    title.innerHTML = `<strong>Iteración ${iteration}</strong>`;
    container.appendChild(title);

    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const headerRow = document.createElement('tr');
    headerRow.appendChild(document.createElement('th')); // basic var col
    // column headers
    for (let name of tableau.varNames){
      const th = document.createElement('th');
      th.textContent = name;
      headerRow.appendChild(th);
    }
    const thb = document.createElement('th'); thb.textContent = 'RHS';
    headerRow.appendChild(thb);
    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    tableau.rows.forEach((r, i) => {
      const tr = document.createElement('tr');
      const basicName = r.basic !== null ? tableau.varNames[r.basic] : '-';
      const th = document.createElement('th'); th.textContent = basicName; tr.appendChild(th);
      r.coefs.forEach(val => {
        const td = document.createElement('td'); td.textContent = formatNum(val);
        tr.appendChild(td);
      });
      const tdR = document.createElement('td'); tdR.textContent = formatNum(r.rhs);
      tr.appendChild(tdR);
      tbody.appendChild(tr);
    });

    // objective row
    const tro = document.createElement('tr');
    const tho = document.createElement('th'); tho.textContent = 'z';
    tro.appendChild(tho);
    tableau.zRow.forEach(c => {
      const td = document.createElement('td'); td.textContent = formatNum(c);
      tro.appendChild(td);
    });
    const tdr = document.createElement('td'); tdr.textContent = formatNum(tableau.zRhs);
    tro.appendChild(tdr);
    tbody.appendChild(tro);

    table.appendChild(tbody);
    container.appendChild(table);
    return container;
  }

  function formatNum(x){
    if (Math.abs(x) < 1e-8) return '0';
    if (Math.abs(x) < 1) return Number(x.toFixed(8)).toString();
    return Number(x.toFixed(6)).toString();
  }

  // Simplex pivot operations
  function findEnteringIndex(zRow){
    // For maximization with tableau zRow (reduced costs), entering variable = most positive negative? We built zRow as reduced costs in tableau form where objective row stored as zRow coefficients.
    // Condition optimal: all zRow >= 0 (no negative reduced cost for maximization)
    // Choose most negative entry as entering (Bland could be used but skip for brevity)
    let minVal = 0;
    let idx = -1;
    for (let j=0;j<zRow.length;j++){
      if (zRow[j] < minVal - EPS){
        minVal = zRow[j];
        idx = j;
      }
    }
    return idx; // -1 if optimal
  }

  function findLeavingRow(tableau, enteringIdx){
    // ratio test: min positive (rhs / coef[entering]) among rows with coef > 0
    let bestRatio = Infinity;
    let bestRow = -1;
    for (let i=0;i<tableau.rows.length;i++){
      const row = tableau.rows[i];
      const a = row.coefs[enteringIdx];
      if (a > EPS){
        const ratio = row.rhs / a;
        if (ratio + EPS < bestRatio){
          bestRatio = ratio;
          bestRow = i;
        }
      }
    }
    return bestRow;
  }

  function pivot(tableau, rowIdx, colIdx){
    const row = tableau.rows[rowIdx];
    const pivotVal = row.coefs[colIdx];
    if (Math.abs(pivotVal) < EPS) throw new Error("Pivote ≈ 0 (error numérico)");
    // normalize pivot row
    const inv = 1 / pivotVal;
    for (let j=0;j<row.coefs.length;j++) row.coefs[j] *= inv;
    row.rhs *= inv;
    // set basic var
    row.basic = colIdx;

    // eliminate in other rows
    for (let i=0;i<tableau.rows.length;i++){
      if (i === rowIdx) continue;
      const factor = tableau.rows[i].coefs[colIdx];
      if (Math.abs(factor) < EPS) continue;
      for (let j=0;j<tableau.rows[i].coefs.length;j++){
        tableau.rows[i].coefs[j] -= factor * row.coefs[j];
      }
      tableau.rows[i].rhs -= factor * row.rhs;
    }
    // eliminate in objective row
    const zfactor = tableau.zRow[colIdx];
    if (Math.abs(zfactor) > EPS){
      for (let j=0;j<tableau.zRow.length;j++){
        tableau.zRow[j] -= zfactor * row.coefs[j];
      }
      tableau.zRhs -= zfactor * row.rhs;
    }
  }

  // Main solver
  function solve(problem, onIter){
    const tableau = buildTableau(problem);
    const maxIter = 200;
    let it = 0;

    // initial check: if any rhs is negative but has artificial in basis? Big-M initialization handled earlier.
    // Iterations
    while (it < maxIter){
      onIter && onIter(tableau, it);
      const entering = findEnteringIndex(tableau.zRow);
      if (entering === -1){
        // optimal
        onIter && onIter(tableau, it+1, true);
        return {status:'optimal', tableau, iterations:it};
      }
      const leaving = findLeavingRow(tableau, entering);
      if (leaving === -1){
        // unbounded
        onIter && onIter(tableau, it+1, false, 'unbounded');
        return {status:'unbounded', tableau, iterations:it};
      }
      pivot(tableau, leaving, entering);
      it++;
    }
    // too many iterations
    return {status:'max_iter', tableau, iterations:it};
  }

  // Interpret final tableau: get variable values and objective
  function interpretSolution(tableau, problem){
    const res = {};
    const varCount = tableau.varNames.length;
    const values = new Array(varCount).fill(0);
    for (let i=0;i<tableau.rows.length;i++){
      const b = tableau.rows[i].basic;
      if (b !== null) values[b] = tableau.rows[i].rhs;
    }
    // objective value zRhs
    const z = tableau.zRhs;
    // original variables are first nOriginal
    const x = values.slice(0, tableau.nOriginal);
    res.x = x;
    res.z = z;
    // detect artificial variables > EPS -> infeasible
    const infeasibleArts = (tableau.artIndices || []).filter(ai => Math.abs(values[ai]) > 1e-6);
    res.infeasible = infeasibleArts.length > 0;
    // detect possible multiple opt: some non-basic original variable has reduced cost == 0
    const reducedCosts = tableau.zRow.slice(0, tableau.nOriginal);
    let multiple = false;
    for (let j=0;j<reducedCosts.length;j++){
      // if var is nonbasic (value approx 0) and reduced cost approx 0 => alternative optimum
      if (Math.abs(values[j]) < 1e-8 && Math.abs(reducedCosts[j]) < 1e-8) {
        multiple = true; break;
      }
    }
    res.multiple = multiple;
    return res;
  }

  // UI: hooking solve and rendering steps
  generateBtn.addEventListener('click', () => {
    makeForm();
    summaryDiv.innerHTML = '';
    tableauxDiv.innerHTML = '';
  });

  clearBtn.addEventListener('click', () => {
    // reset to defaults
    numVars.value = 2;
    numCons.value = 3;
    optType.value = 'max';
    makeForm();
    summaryDiv.innerHTML = '';
    tableauxDiv.innerHTML = '';
  });

  solveBtn.addEventListener('click', () => {
    try {
      const problem = readProblem();
      summaryDiv.innerHTML = `<div class="summary-block small">Resolviendo... (tipo: ${problem.type})</div>`;
      tableauxDiv.innerHTML = '';
      const iterDOM = (tableau, iter, final = false, flag) => {
        const node = renderTableau(cloneDeep(tableau), iter+1);
        tableauxDiv.appendChild(node);
        if (final) {
          // nothing special here; we'll parse after solve returns
        } else if (flag === 'unbounded'){
          const note = document.createElement('div'); note.className='bad small'; note.textContent='Detectado: sol. ilimitada (unbounded).';
          tableauxDiv.appendChild(note);
        }
      };
      const result = solve(problem, iterDOM);
      // final tableau is returned in result.tableau
      const sol = interpretSolution(result.tableau, problem);

      // build summary
      let html = `<div class="summary-block">`;
      if (result.status === 'unbounded'){
        html += `<div class="bad">Problema ilimitado (unbounded).</div>`;
      } else if (result.status === 'max_iter'){
        html += `<div class="muted">Se alcanzó el límite de iteraciones (${result.iterations}).</div>`;
      } else {
        if (sol.infeasible){
          html += `<div class="bad">Problema no factible (artificiales > 0). Ver tabla final.</div>`;
        } else {
          const objectiveDisplayed = (problem.type === 'min') ? (-sol.z) : sol.z;
          html += `<div><strong>Valor óptimo (z):</strong> ${formatNum(objectiveDisplayed)}</div>`;
          html += `<div><strong>Valores de variables:</strong></div><ul>`;
          sol.x.forEach((val, idx) => {
            html += `<li>x<sub>${idx+1}</sub> = ${formatNum(val)}</li>`;
          });
          html += `</ul>`;
          if (sol.multiple){
            html += `<div class="small">Nota: posible <strong>multiplicidad de soluciones</strong> detectada (costos reducidos 0 para variables no básicas).</div>`;
          }
        }
      }
      html += `</div>`;
      summaryDiv.innerHTML = html;

    } catch (err){
      summaryDiv.innerHTML = `<div class="summary-block bad">Error: ${err.message}</div>`;
    }
  });

  exportBtn.addEventListener('click', () => {
    try {
      const problem = readProblem();
      const blob = new Blob([JSON.stringify(problem, null, 2)], {type:'application/json'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'lp_problem.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err){
      summaryDiv.innerHTML = `<div class="summary-block bad">Error: ${err.message}</div>`;
    }
  });

  // initial form
  makeForm();

  // --- util: deep clone for rendering (avoid mutating internal tableau when printing) ---
  function cloneDeep(obj){
    return JSON.parse(JSON.stringify(obj));
  }

})();

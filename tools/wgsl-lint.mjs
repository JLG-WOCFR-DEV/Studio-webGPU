// Lint WGSL : détecte le piège TSL (piège 1 de docs/codex/_COMMUN.md).
// Une variable du shader assignée seulement dans un bloc (if / for) puis lue après la fermeture de ce bloc,
// sans initialisation au niveau de la fonction, lit la valeur 0 dans les autres cas.
//
// Usage : node tools/wgsl-lint.mjs --self-test          (cas de test du lint, sans navigateur)
//         node tools/wgsl-lint.mjs fichier.wgsl …         (lint de fichiers)
// API   : lintWGSL(code) -> Issue[] (fonction pure, exportée pour T42 de tools/tests.mjs)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @typedef {Object} Issue
 * @property {string} fn            fonction WGSL où la variable est lue
 * @property {string} variable      nom de la variable (nodeVarN ou autre var)
 * @property {number} assignedLine  ligne (1-based) de l'assignation conditionnelle
 * @property {number} readLine      ligne (1-based) de la première lecture non couverte
 * @property {string} snippet       extrait : assignation … lecture
 * @property {number} reads         nombre de lectures non couvertes dans cette fonction
 */

const IDENT = /(?<![\w.])[A-Za-z_]\w*/g;

/** Retire les commentaires de ligne et de bloc (sur une ligne). */
function stripComment(line) {
  return line.replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '');
}

/** Analyse le texte entre accolades : déclarations, assignations, lectures. */
function scanText(text, blk, lineNo, parsed) {
  if (blk.top) {
    const m = /^\s*var<private>\s+(\w+)/.exec(text);
    if (m) parsed.moduleVars.add(m[1]);
    return;
  }
  const fn = blk.fn;
  if (!fn) return; // hors fonction (struct, etc.)
  let t = text;
  const isFor = /^\s*for\b/.test(t);
  if (isFor) {
    // Variables de boucle : ignorées (ni lecture, ni assignation suivie).
    const lm = /^\s*for\s*\(\s*(?:var\s+)?(\w+)/.exec(t);
    if (lm) fn.loopVars.add(lm[1]);
  } else {
    const d = /\bvar\s+(\w+)\s*(:[^=;]*)?/.exec(t);
    if (d) {
      fn.vars.add(d[1]);
      t = t.slice(0, d.index) + t.slice(d.index + d[0].length);
      if (/^\s*=(?!=)/.test(t)) {
        // Déclaration avec initialisation : assignation au niveau du bloc de déclaration.
        t = t.replace(/^\s*=/, '');
        blk.stmts.push({ kind: 'assign', name: d[1], line: lineNo });
        fn.events.push({ kind: 'assign', name: d[1], line: lineNo, blk });
      }
    }
  }
  // Membre gauche d'une assignation : `x = …` (assignation complète), `x.c = …` (écriture partielle, ignorée).
  const a = /^\s*(\w+)\s*=(?!=)/.exec(t);
  if (a && !isFor) {
    blk.stmts.push({ kind: 'assign', name: a[1], line: lineNo });
    fn.events.push({ kind: 'assign', name: a[1], line: lineNo, blk });
    t = t.slice(a[0].length);
  } else {
    const p = /^\s*(\w+)(?:\.\w+|\[[^\]]*\])+\s*=(?!=)/.exec(t);
    if (p) t = t.slice(p[0].length);
  }
  // Lectures : tous les identifiants restants (les variables de boucle sont exclues plus tard).
  for (const m of t.matchAll(IDENT)) {
    fn.events.push({ kind: 'read', name: m[0], line: lineNo, blk });
  }
}

/** Parse le WGSL en blocs : chaque fonction a un arbre de blocs ; les if/else enchaînés forment une « chaîne ». */
function parse(code) {
  const lines = code.split(/\r?\n/);
  const top = { parent: null, top: true, fn: null, stmts: [], closeLine: null, chainItem: null };
  const parsed = { moduleVars: new Set(), fns: [], lines };
  let cur = top;
  let pendingFn = null;
  for (let li = 0; li < lines.length; li++) {
    const lineNo = li + 1;
    const clean = stripComment(lines[li]);
    const contElse = /^\s*\}\s*else\b/.test(clean);
    const plainElse = /^\s*\}\s*else\s*\{/.test(clean);
    let firstOpen = true;
    let lastClosed = null;
    let prevText = '';   // dernier segment de texte : en-tête du bloc qui s'ouvre juste après
    for (const part of clean.split(/([{}])/)) {
      if (part === '{') {
        const parent = cur;
        let fnInfo = null;
        if (cur.top && pendingFn) {
          fnInfo = { name: pendingFn, body: null, vars: new Set(), loopVars: new Set(), events: [] };
          parsed.fns.push(fnInfo);
          pendingFn = null;
        }
        const always = !fnInfo && parent.fn !== null && loopRunsOnce(prevText);
        const blk = {
          parent, top: false, openLine: lineNo, closeLine: null, stmts: [],
          fn: fnInfo ?? parent.fn, chainItem: null,
        };
        if (fnInfo) fnInfo.body = blk;
        if (contElse && firstOpen && lastClosed && lastClosed.chainItem && lastClosed.parent === parent) {
          lastClosed.chainItem.blocks.push(blk);
          lastClosed.chainItem.lastElse = plainElse;
          blk.chainItem = lastClosed.chainItem;
        } else {
          const item = { kind: 'chain', blocks: [blk], endLine: null, lastElse: false, always };
          parent.stmts.push(item);
          blk.chainItem = item;
        }
        firstOpen = false;
        prevText = '';
        cur = blk;
      } else if (part === '}') {
        if (cur.parent === null) continue; // accolade orpheline : ignorée
        cur.closeLine = lineNo;
        if (cur.chainItem) cur.chainItem.endLine = lineNo;
        lastClosed = cur;
        cur = cur.parent;
      } else if (part.length > 0) {
        if (cur.top && !cur.fn) {
          const f = /\bfn\s+(\w+)\s*\(/.exec(part);
          if (f) pendingFn = f[1];
        }
        scanText(part, cur, lineNo, parsed);
        prevText = part;
      }
    }
  }
  return parsed;
}

/** Vrai si toutes les branches d'un bloc assignent v (et donc, si le bloc s'exécute, v est initialisée). */
function blockDefines(blk, v) {
  return blk.stmts.some((s) => (s.kind === 'assign' && s.name === v) || (s.kind === 'chain' && chainDefines(s, v)));
}

/**
 * Chaîne if/else complète (dernier bloc = else simple) dont toutes les branches assignent v.
 * Une boucle `for (i = a; i < b; i++)` avec a < b littéraux s'exécute au moins une fois : son corps vaut « chaîne complète ».
 */
function chainDefines(item, v) {
  if (item.always) return item.blocks.every((b) => blockDefines(b, v));
  return item.lastElse && item.blocks.every((b) => blockDefines(b, v));
}

/** En-tête `for` à borne littérale qui garantit au moins une itération (compteur croissant, a < b ou a <= b). */
function loopRunsOnce(header) {
  const m = /^\s*for\s*\(\s*(?:var\s+)?(\w+)\s*(?::\s*\w+\s*)?=\s*(-?\d+)\s*;\s*\1\s*(<=?)\s*(-?\d+)\s*;/.exec(header);
  if (!m) return false;
  const [, name, a, op, b] = m;
  const runs = op === '<' ? Number(a) < Number(b) : Number(a) <= Number(b);
  const step = new RegExp(`\\b${name}\\s*(\\+\\+|=\\s*${name}\\s*\\+\\s*1)\\s*\\)`);
  return runs && step.test(header);
}

/** Vrai si v est initialisée avant la lecture r : une assignation (ou une chaîne complète) précède r dans un bloc englobant. */
function covered(r, v) {
  for (let b = r.blk; b; b = b.parent) {
    for (const s of b.stmts) {
      if (s.kind === 'assign' && s.name === v && s.line < r.line) return true;
      if (s.kind === 'chain' && s.endLine !== null && s.endLine < r.line && chainDefines(s, v)) return true;
    }
  }
  return false;
}

/**
 * Lint d'un source WGSL.
 * @param {string} code
 * @returns {Issue[]}
 */
export function lintWGSL(code) {
  const parsed = parse(code);
  const issues = [];
  for (const fn of parsed.fns) {
    const names = new Set([...fn.vars, ...parsed.moduleVars]);
    for (const l of fn.loopVars) names.delete(l);
    const byName = new Map();
    for (const e of fn.events) {
      if (!names.has(e.name)) continue;
      if (!byName.has(e.name)) byName.set(e.name, []);
      byName.get(e.name).push(e);
    }
    for (const [v, evs] of byName) {
      const assigns = evs.filter((e) => e.kind === 'assign');
      if (assigns.length === 0) continue;
      let first = null, count = 0;
      for (const r of evs) {
        if (r.kind !== 'read' || covered(r, v)) continue;
        // Assignation conditionnelle (hors niveau fonction) antérieure à la lecture.
        const a = assigns.find((x) => x.line < r.line && x.blk !== fn.body);
        if (!a) continue;
        count++;
        if (!first) first = { a, r };
      }
      if (first) {
        const snip = (ln) => (parsed.lines[ln - 1] ?? '').trim();
        issues.push({
          fn: fn.name, variable: v, assignedLine: first.a.line, readLine: first.r.line,
          snippet: `${snip(first.a.line)}  …  ${snip(first.r.line)}`.slice(0, 200), reads: count,
        });
      }
    }
  }
  return issues;
}

// ============================================================================ cas de test (self-test)
const CAS_A = `
@fragment
fn main( stageIn : FragmentInput ) -> FragmentOutput {

	var nodeVar0 : vec3<f32>;
	var nodeVar1 : f32;

	if ( ( uCaustics > 0.5 ) ) {

		nodeVar0 = normalWorld;

	}

	nodeVar1 = dot( nodeVar0, vec3<f32>( 0.0, 1.0, 0.0 ) );

	return FragmentOutput( vec4<f32>( nodeVar1 ) );

}`;

const CAS_B = `
@fragment
fn main( stageIn : FragmentInput ) -> FragmentOutput {

	var nodeVar0 : vec3<f32>;
	var nodeVar1 : f32;

	nodeVar0 = vec3<f32>( 0.0 );

	if ( ( uCaustics > 0.5 ) ) {

		nodeVar0 = normalWorld;

	}

	nodeVar1 = dot( nodeVar0, vec3<f32>( 0.0, 1.0, 0.0 ) );

	return FragmentOutput( vec4<f32>( nodeVar1 ) );

}`;

const CAS_C = `
fn main( stageIn : FragmentInput ) -> FragmentOutput {

	var nodeVar0 : f32;
	var nodeVar1 : f32;

	nodeVar1 = 0.0;

	for ( var nodeLoop0 : i32 = 0; nodeLoop0 < impactCount; nodeLoop0 = nodeLoop0 + 1 ) {

		nodeVar0 = length( positionWorld.xz * scale - impact.xy );

	}

	nodeVar1 = nodeVar0 * 2.0;

	return FragmentOutput( vec4<f32>( nodeVar1 ) );

}`;

const CAS_D = `
fn main( stageIn : FragmentInput ) -> FragmentOutput {

	var nodeVar0 : f32;
	var nodeVar1 : f32;

	if ( ( nodeVar2 > 0.0 ) ) {

		nodeVar0 = 1.0;

	} else {

		nodeVar0 = 2.0;

	}

	nodeVar1 = nodeVar0 * 3.0;

	return FragmentOutput( vec4<f32>( nodeVar1 ) );

}`;

// Hors demande initiale : une chaîne complète dans une boucle n'initialise pas la variable après la boucle (la boucle peut ne pas tourner).
const CAS_E = `
fn main( stageIn : FragmentInput ) -> FragmentOutput {

	var nodeVar0 : f32;
	var nodeVar1 : f32;

	for ( var nodeLoop0 : i32 = 0; nodeLoop0 < impactCount; nodeLoop0 = nodeLoop0 + 1 ) {

		if ( ( nodeVar2 > 0.0 ) ) {

			nodeVar0 = 1.0;

		} else {

			nodeVar0 = 2.0;

		}

	}

	nodeVar1 = nodeVar0 * 3.0;

	return FragmentOutput( vec4<f32>( nodeVar1 ) );

}`;

// Hors demande initiale : la même chaîne complète, lue dans la même itération, est initialisée.
const CAS_F = `
fn main( stageIn : FragmentInput ) -> FragmentOutput {

	var nodeVar0 : f32;
	var nodeVar1 : f32;

	nodeVar1 = 0.0;

	for ( var nodeLoop0 : i32 = 0; nodeLoop0 < impactCount; nodeLoop0 = nodeLoop0 + 1 ) {

		if ( ( nodeVar2 > 0.0 ) ) {

			nodeVar0 = 1.0;

		} else {

			nodeVar0 = 2.0;

		}

		nodeVar1 = nodeVar0 * 3.0;

	}

	return FragmentOutput( vec4<f32>( nodeVar1 ) );

}`;

// Supplément : boucle à borne littérale (i < 3) toujours exécutée (cas réel du WGSL natif de three) : lecture après = 0.
const CAS_G = `
fn main( stageIn : FragmentInput ) -> FragmentOutput {

	var nodeVar0 : vec3<f32>;
	var nodeVar1 : f32;

	for ( var i : i32 = 0; i < 3; i ++ ) {

		nodeVar0 = normalize( positionWorld + vec3<f32>( f32( i ) ) );

	}

	nodeVar1 = dot( nodeVar0, vec3<f32>( 0.0, 1.0, 0.0 ) );

	return FragmentOutput( vec4<f32>( nodeVar1 ) );

}`;

const CASES = [
  { id: 'a', name: 'caustiques : assignation dans if, lecture après (1 signalement)', code: CAS_A, expect: 1 },
  { id: 'b', name: 'même code, assignation avant le if (0)', code: CAS_B, expect: 0 },
  { id: 'c', name: 'surface mouillée : assignation dans for, lecture après (1 signalement)', code: CAS_C, expect: 1 },
  { id: 'd', name: 'assignée dans if ET else puis lue (0, motif select)', code: CAS_D, expect: 0 },
  { id: 'e', name: 'supplément : chaîne complète dans une boucle, lue après la boucle (1)', code: CAS_E, expect: 1 },
  { id: 'f', name: 'supplément : chaîne complète dans une boucle, lue dans la même itération (0)', code: CAS_F, expect: 0 },
  { id: 'g', name: 'supplément : boucle à borne littérale i < 3, lue après la boucle (0)', code: CAS_G, expect: 0 },
];

/** Exécute les cas de test du lint. Renvoie les résultats sans effet de bord. */
export function selfTest() {
  return CASES.map((c) => {
    const issues = lintWGSL(c.code);
    return { id: c.id, name: c.name, expect: c.expect, got: issues.length, pass: issues.length === c.expect, issues };
  });
}

// ============================================================================ CLI
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    const res = selfTest();
    for (const r of res) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.id}  ${r.name}  (attendu ${r.expect}, obtenu ${r.got})`);
    const ok = res.filter((r) => r.pass).length;
    console.log(`${ok}/${res.length} PASS`);
    process.exitCode = ok === res.length ? 0 : 1;
  } else {
    let total = 0;
    for (const f of args) {
      const issues = lintWGSL(fs.readFileSync(f, 'utf8'));
      total += issues.length;
      for (const i of issues) console.log(`${f}: ${i.fn} ${i.variable} assignée l.${i.assignedLine}, lue l.${i.readLine} : ${i.snippet}`);
    }
    console.log(`${total} signalement(s)`);
    process.exitCode = total === 0 ? 0 : 1;
  }
}

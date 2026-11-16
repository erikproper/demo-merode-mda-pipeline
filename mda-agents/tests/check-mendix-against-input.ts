// check-mendix-against-input
// Checks the Mendix model read back by dump-mendix-domain.ts against the
// DEMO or MERODE input model - that is, against the start of the chain, not against
// the PIM. This verifies the entire pipeline and not just its last step.
//
// Among the things checked:
//   - every EntityType / ObjectType has a Mendix entity
//   - every categorical ValueType / DomainType has an enumeration with the same literals
//   - every non-categorical ValueType / DomainType has an entity of its own
//   - every attribute has a Mendix column of the expected type, or an association
//   - every FactType / ExistenceDependency has an association WITH THE CORRECT DIRECTION
//     (Mendix parent = many-side, child = one-side)
//   - every specialization is a generalization or an event-triggered association
//   - every lifecycle has a status enum with the same states
//   - every EventType / BusinessEventType has a behaviour artefact
//   - no Mendix artefact without an origin in the input model
//
// Usage:  npx ts-node tests/check-mendix-against-input.ts <basename>

import * as fs from "fs";
import * as path from "path";

type Kind = "MISSING" | "WRONG" | "EXTRA" | "NOTMAPPED";

interface Finding {
  kind:  Kind;
  rule:  string;
  text:  string;
}

const findings: Finding[] = [];
const add = (kind: Kind, rule: string, text: string) => findings.push({ kind, rule, text });

let checks = 0;
const ok = () => { checks++; };

// ---------------------------------------------------------------- Helper functions

// Mirrors makeAttributeType() from pim-to-mendix-agent.ts
function expectedPrimitive(typeName: string | undefined): string {
  switch ((typeName ?? "").toLowerCase()) {
    case "integer":  return "Integer";
    case "boolean":  return "Boolean";
    case "datetime": return "DateTime";
    case "real":
    case "decimal":  return "Decimal";
    default:         return "String";
  }
}

function sameLiterals(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

interface ExpectedAssoc {
  parent: string;   // many-side, holds the reference
  child:  string;   // one-side
  origin: string;   // origin in the input model, for the message
  rule:   string;
}

interface ExpectedAttribute {
  type: string;
  def?: string;
}

interface Expectation {
  entities:        Map<string, { attributes: Map<string, ExpectedAttribute>; origin: string }>;
  enums:           Map<string, { literals: string[]; origin: string }>;
  assocs:          Map<string, ExpectedAssoc>;
  generalizations: Map<string, string>;          // child -> parent
  pages:           Set<string>;
  behaviour:       { artefacts: string[]; origin: string }[];
}

function emptyExpectation(): Expectation {
  return {
    entities: new Map(), enums: new Map(), assocs: new Map(),
    generalizations: new Map(), pages: new Set(), behaviour: [],
  };
}

function entityOf(exp: Expectation, name: string, origin: string) {
  if (!exp.entities.has(name)) exp.entities.set(name, { attributes: new Map(), origin });
  return exp.entities.get(name)!;
}

// ---------------------------------------------------------------- DEMO

function expectFromDemo(demo: any): Expectation {
  const exp = emptyExpectation();

  const valueTypes  = demo.valueTypes ?? [];
  const categorical = new Map<string, string[]>();
  const nonCategorical = new Set<string>();

  for (const vt of valueTypes) {
    if (vt.kind === "categorical") {
      categorical.set(vt.name, vt.literals ?? []);
      exp.enums.set(vt.name, { literals: vt.literals ?? [], origin: `ValueType "${vt.name}" (kategorial)` });
    } else if (vt.kind === "nonCategorical") {
      nonCategorical.add(vt.name);
      entityOf(exp, vt.name, `ValueType "${vt.name}" (non-categorical)`);
    } else if (vt.kind === "associationClass") {
      const e = entityOf(exp, vt.name, `ValueType "${vt.name}" (AssociationClass)`);
      for (const a of vt.attributes ?? []) {
        e.attributes.set(a.name, { type: categorical.has(a.valueType) ? `Enumeration(${a.valueType})` : expectedPrimitive(a.valueType) });
      }
      for (const related of vt.relatesEntityTypes ?? []) {
        exp.assocs.set(`${vt.name}_${related}`, {
          parent: vt.name, child: related,
          origin: `AssociationClass "${vt.name}"`, rule: "A8/B8",
        });
      }
    }
  }

  for (const et of demo.entityTypes ?? []) {
    const e = entityOf(exp, et.name, `EntityType "${et.name}"`);
    e.attributes.set(`${et.name}ID`, { type: "Integer" });           // A3 and A9: business identifier
    exp.pages.add(`${et.name}_Overview`);

    for (const a of et.attributes ?? []) {
      if (a.derivationRule) {
        add("NOTMAPPED", "A4/B3", `derived attribute "${et.name}.${a.name}" is omitted in Mendix - no OCL equivalent (rule: ${a.derivationRule})`);
        continue;
      }
      if (nonCategorical.has(a.valueType)) {
        exp.assocs.set(`${et.name}_${a.name}`, {
          parent: et.name, child: a.valueType,
          origin: `attribute "${et.name}.${a.name}" of type "${a.valueType}"`, rule: "A2/B5",
        });
        continue;
      }
      e.attributes.set(a.name, { type: categorical.has(a.valueType) ? `Enumeration(${a.valueType})` : expectedPrimitive(a.valueType) });
    }
  }

  // Specializations
  for (const et of demo.entityTypes ?? []) {
    if (et.parent === undefined) continue;
    if (et.triggerEventType) {
      exp.assocs.set(`${et.name}IsA${et.parent}`, {
        parent: et.name, child: et.parent,
        origin: `ereignisgetriggerte Spezialisierung "${et.name}" von "${et.parent}"`, rule: "A7/B9",
      });
    } else if (et.isDerived) {
      exp.assocs.set(`${et.name}IsA${et.parent}`, {
        parent: et.name, child: et.parent,
        origin: `abgeleitete Spezialisierung "${et.name}" von "${et.parent}"`, rule: "A9/B9",
      });
    } else {
      exp.generalizations.set(et.name, et.parent);
    }
  }

  // FactTypes -> associations, direction taken from the role multiplicities
  for (const ft of demo.factTypes ?? []) {
    const [r0, r1] = ft.roles;
    const isMany = (r: any) => r.upper === "*" || (typeof r.upper === "number" && r.upper > 1);
    if (isMany(r0) && isMany(r1)) {
      add("WRONG", "A12/B9", `FactType "${ft.name}" is n:m (both roles upper="*") - Mendix can only represent this as a directed Reference, one side loses its multiplicity`);
    }
    const manyRole = isMany(r0) ? r0 : r1;
    const oneRole  = isMany(r0) ? r1 : r0;
    exp.assocs.set(ft.name, {
      parent: manyRole.entityType, child: oneRole.entityType,
      origin: `FactType "${ft.name}" (role "${manyRole.name}" is the many-side)`,
      rule: ft.isAggregation ? "A11/B9" : "A12/B9",
    });

    if (ft.isAggregation) {
      const whole = entityOf(exp, oneRole.entityType, `EntityType "${oneRole.entityType}"`);
      whole.attributes.set(`${manyRole.name}ID`, { type: "Integer" });   // A11
    }
  }

  // A6: every EventType becomes a Boolean attribute on its entity
  for (const ev of demo.eventTypes ?? []) {
    entityOf(exp, ev.entityType, `EntityType "${ev.entityType}"`)
      .attributes.set(ev.name, { type: "Boolean", def: "false" });
    // B11/B12: one workflow per orthogonal region, B15: the corresponding Set microflow
    exp.behaviour.push({
      artefacts: [`WF_${ev.entityType}_${ev.name}`, `Set${ev.entityType}_${ev.name}`],
      origin: `EventType "${ev.name}" on "${ev.entityType}"`,
    });
  }

  return exp;
}

// ---------------------------------------------------------------- MERODE

function expectFromMerode(merode: any): Expectation {
  const exp = emptyExpectation();

  const categorical = new Map<string, string[]>();
  const nonCategorical = new Set<string>();

  for (const dt of merode.domainTypes ?? []) {
    if (dt.kind === "categorical") {
      categorical.set(dt.name, dt.literals ?? []);
      exp.enums.set(dt.name, { literals: dt.literals ?? [], origin: `DomainType "${dt.name}" (kategorial)` });
    } else {
      nonCategorical.add(dt.name);
      entityOf(exp, dt.name, `DomainType "${dt.name}" (non-categorical)`);
    }
  }

  for (const ot of merode.objectTypes ?? []) {
    const e = entityOf(exp, ot.name, `ObjectType "${ot.name}"`);
    e.attributes.set(`${ot.name}ID`, { type: "Integer" });              // M2
    exp.pages.add(`${ot.name}_Overview`);

    for (const a of ot.attributes ?? []) {
      if (nonCategorical.has(a.type)) {
        exp.assocs.set(`${ot.name}_${a.name}`, {
          parent: ot.name, child: a.type,
          origin: `attribute "${ot.name}.${a.name}" of type "${a.type}"`, rule: "M3/B5",
        });
        continue;
      }
      e.attributes.set(a.name, { type: categorical.has(a.type) ? `Enumeration(${a.type})` : expectedPrimitive(a.type) });
    }

    const states = ot.lifecycleStates ?? [];
    if (states.length > 0) {
      const statusEnum = `${ot.name}_Status`;
      exp.enums.set(statusEnum, { literals: states, origin: `Lebenszyklus von "${ot.name}"` });
      e.attributes.set("status", { type: `Enumeration(${statusEnum})` });
    }
  }

  for (const dep of merode.existenceDependencies ?? []) {
    exp.assocs.set(dep.name, {
      parent: dep.dependent, child: dep.master,
      origin: `ExistenceDependency "${dep.name}" ("${dep.dependent}" haengt von "${dep.master}" ab)`,
      rule: "M4/B9",
    });
  }

  for (const bet of merode.businessEventTypes ?? []) {
    const artefact =
      bet.role === "C" ? `Create_${bet.objectType}` :          // M6
      bet.role === "E" ? `End_${bet.objectType}`    :          // M8
                         `Set_${bet.objectType}_${bet.name}`;  // M7/B15
    exp.behaviour.push({ artefacts: [artefact], origin: `BusinessEventType "${bet.name}" (role ${bet.role}) on "${bet.objectType}"` });
  }

  return exp;
}

// ---------------------------------------------------------------- Comparison

function compare(exp: Expectation, dump: any): void {
  const mxEntities = new Map<string, any>(dump.entities.map((e: any) => [e.name, e]));
  const mxAssocs   = new Map<string, any>(dump.associations.map((a: any) => [a.name, a]));
  const mxEnums    = new Map<string, any>(dump.enumerations.map((e: any) => [e.name, e]));
  const mxPages    = new Set<string>(dump.pages);
  const behaviourNames = [...dump.microflows.map((m: any) => m.name), ...dump.workflows];

  // Entities + attributes
  for (const [name, e] of exp.entities) {
    const mx = mxEntities.get(name);
    if (!mx) { add("MISSING", "B2/B5", `${e.origin} has no Mendix entity "${name}"`); continue; }
    ok();

    const mxAttrs = new Map<string, any>(mx.attributes.map((a: any) => [a.name, a]));
    for (const [attrName, want] of e.attributes) {
      const actual = mxAttrs.get(attrName);
      if (actual === undefined) { add("MISSING", "B3/B13", `Entity "${name}": attribute "${attrName}" is missing (expected ${want.type})`); continue; }
      if (actual.type !== want.type) { add("WRONG", "B3/B13", `Entity "${name}.${attrName}": type is ${actual.type}, expected ${want.type}`); continue; }
      if (want.def !== undefined && actual.defaultValue !== want.def) {
        add("WRONG", "A6/B3", `Entity "${name}.${attrName}": default value is ${actual.defaultValue ?? "none"}, expected ${want.def}`);
        continue;
      }
      ok();
    }
    for (const attrName of mxAttrs.keys()) {
      if (!e.attributes.has(attrName)) add("EXTRA", "B3", `Entity "${name}": attribute "${attrName}" has no origin in the input model`);
    }
  }
  for (const name of mxEntities.keys()) {
    if (!exp.entities.has(name)) add("EXTRA", "B2", `Mendix entity "${name}" has no origin in the input model`);
  }

  // Enumerations
  for (const [name, en] of exp.enums) {
    const mx = mxEnums.get(name);
    if (!mx) { add("MISSING", "B4/B13", `${en.origin} has no enumeration "${name}"`); continue; }
    if (!sameLiterals(en.literals, mx.literals)) {
      add("WRONG", "B4/B13", `Enumeration "${name}": literals [${mx.literals.join(", ")}], expected [${en.literals.join(", ")}]`);
      continue;
    }
    ok();
  }
  for (const name of mxEnums.keys()) {
    if (!exp.enums.has(name)) add("EXTRA", "B4", `Mendix enumeration "${name}" has no origin in the input model`);
  }

  // Associations including direction
  for (const [name, a] of exp.assocs) {
    const mx = mxAssocs.get(name);
    if (!mx) { add("MISSING", a.rule, `${a.origin} has no association "${name}"`); continue; }
    if (mx.parent !== a.parent || mx.child !== a.child) {
      const flipped = mx.parent === a.child && mx.child === a.parent;
      add("WRONG", a.rule,
        `Association "${name}": direction is ${mx.parent}(*) -> ${mx.child}(1), expected ${a.parent}(*) -> ${a.child}(1)` +
        (flipped ? " - the sides are swapped, the foreign key is on the wrong entity" : "") +
        ` [${a.origin}]`);
      continue;
    }
    if (mx.type !== "Reference") {
      add("WRONG", a.rule, `Association "${name}": type is ${mx.type}, expected Reference (one-to-many)`);
      continue;
    }
    ok();
  }
  for (const name of mxAssocs.keys()) {
    if (!exp.assocs.has(name)) add("EXTRA", "B9", `Mendix association "${name}" has no origin in the input model`);
  }

  // Generalizations
  for (const [child, parent] of exp.generalizations) {
    const mx = mxEntities.get(child);
    if (!mx) continue;
    if (mx.generalization !== parent) {
      add("WRONG", "A10/B10", `Entity "${child}": generalization is ${mx.generalization ?? "none"}, expected "${parent}"`);
      continue;
    }
    ok();
  }
  for (const e of dump.entities) {
    if (e.generalization && exp.generalizations.get(e.name) !== e.generalization) {
      add("EXTRA", "B10", `Entity "${e.name}" inherits from "${e.generalization}", which the input model does not specify`);
    }
  }

  // Pages
  for (const page of exp.pages) {
    if (!mxPages.has(page)) { add("MISSING", "B14", `Page "${page}" is missing`); continue; }
    ok();
  }
  for (const page of mxPages) {
    if (!exp.pages.has(page)) add("EXTRA", "B14", `Mendix page "${page}" has no origin in the input model`);
  }

  // Behaviour
  const behaviourSet = new Set<string>(behaviourNames);
  for (const b of exp.behaviour) {
    const missing = b.artefacts.filter(a => !behaviourSet.has(a));
    if (missing.length > 0) {
      add("MISSING", "B11/B12/B15/B16", `${b.origin}: ${missing.map(f => `"${f}"`).join(" and ")} missing`);
      continue;
    }
    ok();
  }
}

// ---------------------------------------------------------------- main

function main(): void {
  const base = process.argv[2];
  if (!base) {
    console.error("Usage: npx ts-node tests/check-mendix-against-input.ts <basename>");
    process.exit(2);
  }

  const inputFile = path.resolve(__dirname, `${base}.json`);
  const dumpFile  = process.argv[3]
    ? path.resolve(process.cwd(), process.argv[3])
    : path.resolve(__dirname, `../../thesis-notes/EVAL/Eval_new/${base}.mendix.json`);

  for (const f of [inputFile, dumpFile]) {
    if (!fs.existsSync(f)) { console.error(`File not found: ${f}`); process.exit(2); }
  }

  const input = JSON.parse(fs.readFileSync(inputFile, "utf-8"));
  const dump  = JSON.parse(fs.readFileSync(dumpFile, "utf-8"));

  const language = input.entityTypes ? "DEMO" : input.objectTypes ? "MERODE" : null;
  if (!language) { console.error("Input model is neither DEMO nor MERODE"); process.exit(2); }

  console.log(`[check] Input   : ${inputFile}`);
  console.log(`[check] Mendix  : ${dumpFile}`);
  console.log(`[check] Language: ${language}\n`);

  const exp = language === "DEMO" ? expectFromDemo(input) : expectFromMerode(input);
  compare(exp, dump);

  const order: Kind[] = ["MISSING", "WRONG", "EXTRA", "NOTMAPPED"];
  for (const kind of order) {
    const group = findings.filter(f => f.kind === kind);
    if (group.length === 0) continue;
    console.log(`${kind} (${group.length}):`);
    for (const f of group) console.log(`  [${f.rule}] ${f.text}`);
    console.log("");
  }

  const errors = findings.filter(f => f.kind !== "NOTMAPPED").length;
  const notMapped = findings.filter(f => f.kind === "NOTMAPPED").length;
  console.log(`[check] ${checks} checks passed, ${errors} deviation(s), ${notMapped} justified omission(s)`);
  if (errors > 0) process.exit(1);
  console.log("[check] the Mendix model fully matches the input model");
}

main();

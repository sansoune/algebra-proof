import nerdamer from "nerdamer";

export type AlgebraOperation = "simplify" | "expand" | "factor" | "solve";

export interface EquivalenceReport {
  equivalent: boolean;
  simplifiedDifference: string;
  lhsCanonical: string;
  rhsCanonical: string;
  counterexample?: Record<string, number>;
  notes: string;
}

export function runNerdamerOp(
  expression: string,
  operation: AlgebraOperation,
  variable = "x"
): string {
  switch (operation) {
    case "expand":
      return nerdamer(`expand(${expression})`).text();
    case "factor":
      return nerdamer(`factor(${expression})`).text();
    case "solve":
      return nerdamer(`solve(${expression}, ${variable})`).text();
    case "simplify":
    default:
      return nerdamer(`simplify(${expression})`).text();
  }
}

export function verifyAlgebraicIdentity(
  lhs: string,
  rhs: string,
  variables: string[] = ["x", "y", "z"]
): EquivalenceReport {
  const lhsCanonical = nerdamer(`expand(${lhs})`).text();
  const rhsCanonical = nerdamer(`expand(${rhs})`).text();
  const simplifiedDifference = nerdamer(
    `simplify(expand((${lhs}) - (${rhs})))`
  ).text();

  if (simplifiedDifference === "0") {
    return {
      equivalent: true,
      simplifiedDifference: "0",
      lhsCanonical,
      rhsCanonical,
      notes: "Symbolic difference simplifies identically to 0.",
    };
  }

  // Multi-point probe to find concrete counterexamples when an identity is false
  const samplePool = [-3, -2, -1, 0.5, 1, 2, 3, 5, 7];
  const activeVars = variables.length > 0 ? variables : ["x", "y", "z"];

  for (let offset = 0; offset < samplePool.length; offset++) {
    const scope: Record<string, number> = {};
    activeVars.forEach((v, idx) => {
      scope[v] = samplePool[(offset + idx * 2) % samplePool.length];
    });

    try {
      const evaluated = Number(
        nerdamer(simplifiedDifference).evaluate(scope).text()
      );
      if (Number.isFinite(evaluated) && Math.abs(evaluated) > 1e-7) {
        return {
          equivalent: false,
          simplifiedDifference,
          lhsCanonical,
          rhsCanonical,
          counterexample: scope,
          notes: `Identity fails at ${JSON.stringify(scope)} where (LHS - RHS) = ${evaluated}.`,
        };
      }
    } catch {
      // Skip points that hit division by zero or domain errors
    }
  }

  return {
    equivalent: false,
    simplifiedDifference,
    lhsCanonical,
    rhsCanonical,
    notes: "Expressions do not simplify to zero; equivalence not established.",
  };
}
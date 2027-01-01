export type RepeatedConditionFixture = {
  id: string;
  expected: readonly string[];
  actual: readonly string[] | undefined;
  sourceStated?: readonly string[];
};

export type RepeatedConditionRow = {
  id: string;
  expected: string[];
  actual: string[];
  joinedExpected: string[];
  lostExpected: string[];
  unexpectedActual: string[];
  abstained: boolean;
  sourceStatedPreserved: boolean | undefined;
};

export type RepeatedConditionReport = {
  rows: RepeatedConditionRow[];
  counts: {
    fixtures: number;
    joined: number;
    lost: number;
    incorrectlyAttributed: number;
    abstained: number;
  };
};

export function compareRepeatedConditionFixtures(
  fixtures: readonly RepeatedConditionFixture[],
): RepeatedConditionReport {
  const rows = fixtures.map((fixture): RepeatedConditionRow => {
    const expected = [...fixture.expected];
    const actual = [...(fixture.actual ?? [])];
    const joinedExpected = actual.flatMap((value) => {
      const included = expected.filter(
        (condition) => condition !== value && value.includes(condition),
      );
      return included.length > 1 ? included : [];
    });
    const lostExpected = expected.filter(
      (condition) => !actual.includes(condition),
    );
    const unexpectedActual = actual.filter(
      (value) =>
        !expected.includes(value) &&
        !expected.every((condition) => value.includes(condition)),
    );
    const sourceStatedPreserved = fixture.sourceStated
      ? actual.length === fixture.sourceStated.length &&
        fixture.sourceStated.every((value) => actual.includes(value))
      : undefined;

    return {
      id: fixture.id,
      expected,
      actual,
      joinedExpected,
      lostExpected,
      unexpectedActual,
      abstained: actual.length === 0,
      sourceStatedPreserved,
    };
  });

  return {
    rows,
    counts: {
      fixtures: rows.length,
      joined: rows.filter((row) => row.joinedExpected.length > 0).length,
      lost: rows.reduce((count, row) => count + row.lostExpected.length, 0),
      incorrectlyAttributed: rows.filter(
        (row) =>
          row.sourceStatedPreserved === false ||
          row.unexpectedActual.length > 0,
      ).length,
      abstained: rows.filter((row) => row.abstained).length,
    },
  };
}

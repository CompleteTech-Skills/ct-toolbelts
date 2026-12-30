# Offline inference evaluation

## Scope

This is a hand-labelled, synthetic set of 18 made-up listings evaluated with
`measureInference`. The examples vary which field supplies the clue (name,
description or source tags), include ambiguous category signals and negated use
cases, and include listings with too little information. Expected labels are
stored separately from each listing's input in the test. No real site listings
were collected, and this set is not evidence about any site's population.

After stopping task objects at coordinated clause boundaries (including
“and flags” without adding `flag` as a task verb), the counts below describe
only these 18 examples. Category weights and name inference were not changed.
For each field, the labelled denominator
is `correct + wrong + leftEmpty`; the coverage denominator is the same count,
and coverage is `(correct + wrong) / labelled`. Accuracy among returned values
uses `correct + wrong` as its denominator and is `correct / (correct + wrong)`.
Unlabelled examples are reported separately and excluded from both rates.

## Results

| Field     | Correct | Wrong | Left empty | Unlabelled | Labelled denominator | Returned denominator | Accuracy among returned |     Coverage |
| --------- | ------: | ----: | ---------: | ---------: | -------------------: | -------------------: | ----------------------: | -----------: |
| Category  |      12 |     5 |          0 |          1 |                   17 |                   17 |           12/17 (70.6%) | 17/17 (100%) |
| Tasks     |       8 |     0 |          3 |          7 |                   11 |                    8 |              8/8 (100%) | 8/11 (72.7%) |
| Use cases |       8 |     0 |          2 |          8 |                   10 |                    8 |              8/8 (100%) | 8/10 (80.0%) |

The rates are small-set descriptive values, not estimates of performance on
real listings. `leftEmpty` means an expected label was supplied but inference
returned no value. `unlabelled` means the hand-labelled set supplies no expected
value for that field; it is not counted as correct or incorrect.

## Representative misses

- Category: “Cloud test dashboard” was labelled `testing-and-quality`, while
  inference returns `other` because testing-and-quality and infrastructure tie
  at 3 points and no category leads by two.
- Tasks: “Checks invoice totals and flags arithmetic errors.” was previously
  counted as wrong because its object absorbed “and flags arithmetic errors”.
  Stopping the object at that coordinated clause without adding `flag` as a
  supported task verb now returns “check invoice totals” and brings task
  accuracy among returned values to 8/8 on this synthetic set.
- Use cases: the negative-only “Never use this skill when approving payments.”
  has no positive use case, and the expected empty list produces a `leftEmpty`
  count. The metric does not treat an absent inferred value as a correct
  negative prediction.

## Reproduction

Run the focused offline test:

```sh
node --experimental-strip-types --test --test-concurrency=1 test/inference-evaluation.test.mjs
```

The test asserts the four counts for every field and separately checks that
inference preserves stated category, task and use-case values.

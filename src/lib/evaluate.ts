// Accuracy against known labels: the bundled sample's hand labels, or a real matter's canaries.
import type { GoldLabel, ReviewResult } from './types';

export interface Metrics {
  n: number;
  responsiveRecall: number | null;
  responsivePrecision: number | null;
  hotRecall: number | null;
  privilegedRecall: number | null;
  missed: string[];
  secondsPerEmail: number | null;
}

const ratio = (a: number, b: number) => (b ? a / b : null);

/** "unsure" counts as caught for recall, because every unsure item goes to a human. */
export function evaluate(results: ReviewResult[], gold: GoldLabel[]): Metrics {
  const byId = new Map(results.map((r) => [r.id, r]));
  const g = gold.filter((x) => byId.has(x.id));
  const flagged = (r: ReviewResult) => r.responsive !== 'no' || r.privileged;
  const posGold = g.filter((x) => x.responsive && !x.privileged);
  const caught = posGold.filter((x) => flagged(byId.get(x.id)!));
  const predictedYes = g.filter((x) => byId.get(x.id)!.responsive === 'yes' && !x.privileged);
  const truePositives = predictedYes.filter((x) => x.responsive);
  const hotGold = g.filter((x) => x.hot);
  const hotCaught = hotGold.filter((x) => byId.get(x.id)!.hot);
  const privGold = g.filter((x) => x.privileged);
  const privCaught = privGold.filter((x) => byId.get(x.id)!.privileged);
  const timed = g.map((x) => byId.get(x.id)!.ms).filter((ms) => ms > 0);
  return {
    n: g.length,
    responsiveRecall: ratio(caught.length, posGold.length),
    responsivePrecision: ratio(truePositives.length, predictedYes.length),
    hotRecall: ratio(hotCaught.length, hotGold.length),
    privilegedRecall: ratio(privCaught.length, privGold.length),
    missed: posGold.filter((x) => !flagged(byId.get(x.id)!)).map((x) => x.id),
    secondsPerEmail: timed.length ? timed.reduce((a, b) => a + b, 0) / timed.length / 1000 : null,
  };
}

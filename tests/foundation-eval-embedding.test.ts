/**
 * Encoder evaluation: kNN, linear probe, retrieval, RankMe, alignment/uniformity,
 * linear CKA and per-item agreement. Reference values were computed with NumPy 2.5
 * and scikit-learn (LogisticRegression, lbfgs) and are hard-coded here.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fromRows } from '../src/lib/foundation/eval/linalg';
import { knnClassify, knnLeaveOneOut, knnOverlap } from '../src/lib/foundation/eval/knn';
import {
  crossValidateProbe,
  fitLogisticRegression,
  predictProba,
  stratifiedFolds,
} from '../src/lib/foundation/eval/probe';
import {
  averagePrecision,
  recallAtK,
  retrievalFromEmbeddings,
} from '../src/lib/foundation/eval/retrieval';
import {
  alignment,
  linearCka,
  pairedCosine,
  rankMe,
  uniformity,
} from '../src/lib/foundation/eval/representation';

describe('kNN (cosine, temperature-weighted votes)', () => {
  const train = fromRows([
    [1, 0],
    [0.9, 0.1],
    [0, 1],
    [0.1, 0.9],
    [0.7, 0.7],
  ]);
  const y = [0, 0, 1, 1, 1];

  it('finds neighbours [1, 0, 4] and predicts class 0 for (0.8, 0.3) with k = 3', () => {
    const r = knnClassify(train, y, fromRows([[0.8, 0.3]]), { k: 3, temperature: 0.07 });
    expect(r.neighbours[0]).toEqual([1, 0, 4]);
    expect(r.predictions).toEqual([0]);
  });

  it('plain majority vote when temperature is null', () => {
    // nearest three to (0.1, 1) are items 3, 2 and 4, all class 1
    const r = knnClassify(train, y, fromRows([[0.1, 1]]), { k: 3, temperature: null });
    expect(r.predictions).toEqual([1]);
  });

  it('rejects k < 1 and mismatched labels', () => {
    expect(() => knnClassify(train, y, train, { k: 0 })).toThrow(/k/);
    expect(() => knnClassify(train, [0, 1], train, { k: 1 })).toThrow(/labels/);
  });

  it('kNN overlap is 1 for identical embeddings and < 1 otherwise', () => {
    expect(knnOverlap(train, train, 2)).toBeCloseTo(1, 12);
    const other = fromRows([
      [0, 1],
      [0.9, 0.1],
      [1, 0],
      [0.1, 0.9],
      [0.7, 0.7],
    ]);
    expect(knnOverlap(train, other, 1)).toBeLessThan(1);
  });
});

describe('multinomial logistic regression matches scikit-learn', () => {
  const X = fromRows([
    [0.0, 0.2],
    [0.3, -0.1],
    [0.1, 0.4],
    [-0.2, 0.1],
    [2.0, 1.8],
    [1.7, 2.4],
    [2.3, 2.1],
    [1.9, 1.6],
    [-1.8, 2.2],
    [-2.1, 1.7],
    [-1.5, 2.6],
    [0.2, 1.5],
  ]);
  const y = [0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2];

  // sklearn LogisticRegression(C = 1 / (2·λ·N)), lbfgs, tol 1e-12
  const cases: { lambda: number; rows: number[][]; query: number[][] }[] = [
    {
      lambda: 0.01,
      rows: [
        [0.9166782695310558, 0.014478009523994802, 0.0688437209449494],
        [0.018591390472509392, 0.9533577901794607, 0.02805081934802997],
        [0.008103924878168255, 0.0007240531704891424, 0.9911720219513426],
        [0.21838502159384365, 0.15331108016651754, 0.6283038982396388],
      ],
      query: [
        [0.4471132813060902, 0.4023792298858649, 0.15050748880804493],
        [0.35056465098313794, 0.006419228554481599, 0.6430161204623803],
      ],
    },
    {
      lambda: 0.1,
      rows: [
        [0.7018613265672782, 0.11227862886189738, 0.18586004457082433],
        [0.13366787123824114, 0.777322729960142, 0.08900939880161705],
        [0.11015734485961001, 0.03859743596027997, 0.8512452191801101],
        [0.32926251103326015, 0.2857047721104529, 0.3850327168562869],
      ],
      query: [
        [0.41938525540219934, 0.4045043712873488, 0.1761103733104519],
        [0.4252281141542008, 0.07311722782450547, 0.5016546580212937],
      ],
    },
  ];

  for (const c of cases) {
    it(`λ = ${c.lambda}: training and query probabilities agree to 1e-5`, () => {
      const model = fitLogisticRegression(X, y, 3, { lambda: c.lambda });
      const P = predictProba(model, X);
      [0, 4, 8, 11].forEach((row, i) => {
        for (let k = 0; k < 3; k++) expect(P[row]![k]).toBeCloseTo(c.rows[i]![k]!, 5);
      });
      const Q = predictProba(model, fromRows([
        [1, 1],
        [-1, 1],
      ]));
      for (let r = 0; r < 2; r++) for (let k = 0; k < 3; k++) expect(Q[r]![k]).toBeCloseTo(c.query[r]![k]!, 5);
    });
  }

  it('two classes: matches sklearn binary LogisticRegression with C = 1 / (λ·N), not 1 / (2·λ·N)', () => {
    // With two softmax rows the penalty λ(‖w0‖² + ‖w1‖²) is minimised at w0 = −w1 = w/2,
    // i.e. (λ/2)‖w‖² on sklearn's single weight vector.
    const Xb = fromRows([[0.5, 1.2], [1.1, 0.3], [0.9, 1.4], [1.6, 0.8], [-0.7, -0.2], [-1.2, 0.4], [-0.3, -1.1], [0.2, -0.6], [0.4, 0.1], [-0.1, 0.9]]);
    const yb = [1, 1, 1, 1, 0, 0, 0, 0, 1, 0];
    const refs = [
      { lambda: 0.01, rows: [0.8656335555997327, 0.019891275081208918, 0.5701677495325371, 0.3613169501137493], query: [0.9672789614260893, 0.02651870983648972] },
      { lambda: 0.1, rows: [0.7196705722318693, 0.17401443980979842, 0.5126096622243083, 0.4927358314273063], query: [0.8084091624025538, 0.2489351179121887] },
    ];
    for (const r of refs) {
      const m = fitLogisticRegression(Xb, yb, 2, { lambda: r.lambda });
      const P = predictProba(m, Xb);
      [0, 4, 8, 9].forEach((row, i) => expect(P[row]![1]).toBeCloseTo(r.rows[i]!, 5));
      const Q = predictProba(m, fromRows([[1, 1], [-1, 1]]));
      r.query.forEach((q, i) => expect(Q[i]![1]).toBeCloseTo(q, 5));
    }
  });

  it('stratified folds deal each class round-robin', () => {
    expect(stratifiedFolds([0, 0, 0, 1, 1, 1, 0], 3)).toEqual([0, 1, 2, 0, 1, 2, 0]);
    expect(() => stratifiedFolds([0, 1], 1)).toThrow(/folds/);
  });
});

describe('retrieval', () => {
  it('AP and recall@k on relevance lists', () => {
    expect(averagePrecision([0, 1, 0, 1, 0])).toBeCloseTo(0.5, 12);
    expect(averagePrecision([1, 0, 0, 0, 1])).toBeCloseTo(0.7, 12);
    expect(recallAtK([0, 1, 0, 1, 0], 1)).toBe(0);
    expect(recallAtK([0, 1, 0, 1, 0], 2)).toBe(1);
    expect(averagePrecision([0, 0])).toBe(0);
  });

  it('leave-one-out retrieval from embeddings (NumPy reference)', () => {
    const E = fromRows([
      [1, 0],
      [0.9, 0.2],
      [0.1, 1],
      [0, 0.8],
      [0.7, 0.7],
      [0.6, -0.1],
    ]);
    const r = retrievalFromEmbeddings(E, [0, 0, 1, 1, 1, 0], [1, 2]);
    expect(r.mAP).toBeCloseTo(0.9166666666666666, 12);
    expect(r.recallAtK[1]).toBeCloseTo(0.8333333333333334, 12);
    expect(r.recallAtK[2]).toBeCloseTo(1, 12);
  });
});

describe('representation quality', () => {
  it('RankMe', () => {
    expect(rankMe(fromRows([
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 1, 1],
    ]))).toBeCloseTo(2.8284272564760577, 6);
    expect(rankMe(fromRows([
      [1, 2, 3],
      [2, 4, 6],
      [3, 6, 9],
    ]))).toBeCloseTo(1.0000031236240052, 5);
    const Z3 = fromRows([
      [0.126, -0.132, 0.64, 0.105],
      [-0.536, 0.362, 1.304, 0.947],
      [-0.704, -1.265, -0.623, 0.041],
      [-2.325, -0.219, -1.246, -0.732],
      [-0.544, -0.316, 0.412, 1.043],
      [-0.129, 1.366, -0.665, 0.352],
    ]);
    expect(rankMe(Z3)).toBeCloseTo(3.695129257109894, 6);
  });

  it('alignment and uniformity (Wang & Isola)', () => {
    const X = fromRows([
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]);
    const Y = fromRows([
      [1, 0.1],
      [-1, 0.1],
      [0, 1],
      [0, -1],
    ]);
    expect(alignment(X, Y)).toBeCloseTo(0.004962809790010865, 10);
    expect(uniformity(X)).toBeCloseTo(-4.396348967229015, 10);
  });

  it('linear CKA is invariant to rotation, isotropic scale and shift', () => {
    const A = fromRows([
      [1, 2],
      [3, 4],
      [5, 7],
      [0, 1],
    ]);
    // B = 3·A·R(90°) + 5
    const B = fromRows([
      [3 * 2 + 5, 3 * -1 + 5],
      [3 * 4 + 5, 3 * -3 + 5],
      [3 * 7 + 5, 3 * -5 + 5],
      [3 * 1 + 5, 3 * -0 + 5],
    ]);
    expect(linearCka(A, B)).toBeCloseTo(1, 10);
    const C = fromRows([
      [1, 0],
      [0, 1],
      [1, 1],
      [0, 0],
    ]);
    expect(linearCka(A, C)).toBeCloseTo(0.6842591983586537, 10);
  });

  it('linear CKA between embeddings of different width (NumPy reference)', () => {
    const Z3 = fromRows([
      [0.126, -0.132, 0.64, 0.105],
      [-0.536, 0.362, 1.304, 0.947],
      [-0.704, -1.265, -0.623, 0.041],
      [-2.325, -0.219, -1.246, -0.732],
      [-0.544, -0.316, 0.412, 1.043],
      [-0.129, 1.366, -0.665, 0.352],
    ]);
    const B3 = fromRows([
      [0.903, 0.094, -0.743],
      [-0.922, -0.458, 0.22],
      [-1.01, -0.209, -0.159],
      [0.541, 0.215, 0.355],
      [-0.654, -0.13, 0.784],
      [1.493, -1.259, 1.514],
    ]);
    expect(linearCka(Z3, B3)).toBeCloseTo(0.3873741016673573, 10);
    expect(() => linearCka(Z3, fromRows([[1, 2]]))).toThrow(/same inputs/);
  });

  it('paired cosine reports mean, min and per-item values', () => {
    const r = pairedCosine(fromRows([
      [1, 0],
      [0, 1],
    ]), fromRows([
      [1, 0],
      [1, 1],
    ]));
    expect(r.perItem[0]).toBeCloseTo(1, 12);
    expect(r.perItem[1]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(r.min).toBeCloseTo(Math.SQRT1_2, 12);
    expect(r.mean).toBeCloseTo((1 + Math.SQRT1_2) / 2, 12);
  });
});

describe('toy fixture embeddings (ONNX Runtime CPU + scikit-learn reference)', () => {
  const fx = JSON.parse(
    readFileSync(new URL('./fixtures/foundation-toy-embeddings.json', import.meta.url), 'utf8'),
  ) as {
    // embeddings are stored rounded to 7 decimals; references use the unrounded values
    labels: string[];
    A: number[][];
    A_int8: number[][];
    B: number[][];
    expected: Record<string, number>;
  };
  const classes = [...new Set(fx.labels)];
  const y = fx.labels.map((l) => classes.indexOf(l));
  const A = fromRows(fx.A);
  const A8 = fromRows(fx.A_int8);
  const B = fromRows(fx.B);
  const e = fx.expected;

  it('kNN leave-one-out accuracy, k = 5, τ = 0.07', () => {
    expect(knnLeaveOneOut(A, y, { k: 5, temperature: 0.07 }).accuracy).toBeCloseTo(e['knn_loo_k5_A']!, 10);
    expect(knnLeaveOneOut(B, y, { k: 5, temperature: 0.07 }).accuracy).toBeCloseTo(e['knn_loo_k5_B']!, 10);
  });

  it('4-fold linear probe with fold-wise standardisation, λ = 0.01', () => {
    const a = crossValidateProbe(A, y, { folds: 4, lambdas: [1e-2], standardize: true });
    const b = crossValidateProbe(B, y, { folds: 4, lambdas: [1e-2], standardize: true });
    expect(a.accuracy).toBeCloseTo(e['probe_cv4_lam1e-2_A']!, 10);
    expect(b.accuracy).toBeCloseTo(e['probe_cv4_lam1e-2_B']!, 10);
    expect(a.correct).toHaveLength(24);
    expect(a.lambda).toBe(1e-2);
  });

  it('CKA, cosine agreement and RankMe: model against its int8 quantisation and against another model', () => {
    expect(linearCka(A, A8)).toBeCloseTo(e['cka_A_A8']!, 6);
    expect(linearCka(A, B)).toBeCloseTo(e['cka_A_B']!, 6);
    const c = pairedCosine(A, A8);
    expect(c.mean).toBeCloseTo(e['cos_A_A8_mean']!, 6);
    expect(c.min).toBeCloseTo(e['cos_A_A8_min']!, 6);
    expect(rankMe(A)).toBeCloseTo(e['rankme_A']!, 6);
    expect(rankMe(B)).toBeCloseTo(e['rankme_B']!, 6);
  });

  it('retrieval mAP and recall@1', () => {
    const a = retrievalFromEmbeddings(A, y, [1]);
    const b = retrievalFromEmbeddings(B, y, [1]);
    expect(a.mAP).toBeCloseTo(e['map_A']!, 10);
    expect(a.recallAtK[1]).toBeCloseTo(e['r1_A']!, 10);
    expect(b.mAP).toBeCloseTo(e['map_B']!, 10);
    expect(b.recallAtK[1]).toBeCloseTo(e['r1_B']!, 10);
  });
});

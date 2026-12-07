/**
 * Object hallucination metrics for vision-language models: CHAIR (Rohrbach et al.
 * 2018) and POPE (Li et al. 2023). Expected values are worked out by hand in the
 * comments next to each case.
 */
import { describe, expect, it } from 'vitest';
import {
  COCO_VOCABULARY,
  MEDICAL_VOCABULARY,
  objectMatcher,
  parseVocabulary,
  pluralForms,
} from '../src/lib/foundation/eval/vocabulary';
import { computeChair } from '../src/lib/foundation/eval/chair';
import { parseYesNo, popeQuestionText, samplePopeQuestions, scorePope, type PopeImage } from '../src/lib/foundation/eval/pope';
import { parseObjectAnnotations } from '../src/lib/foundation/dataset';

describe('object vocabulary', () => {
  it('forms plurals of the head noun, regular and irregular', () => {
    expect(pluralForms('dog')).toContain('dogs');
    expect(pluralForms('bus')).toContain('buses');
    expect(pluralForms('box')).toContain('boxes');
    expect(pluralForms('lady')).toContain('ladies');
    expect(pluralForms('knife')).toContain('knives');
    expect(pluralForms('person')).toContain('people');
    expect(pluralForms('chest tube')).toContain('chest tubes');
    expect(pluralForms('metastasis')).toContain('metastases');
    expect(pluralForms('thrombus')).toContain('thrombi');
    expect(pluralForms('pneumothorax')).toContain('pneumothoraces');
    expect(pluralForms('vertebra')).toContain('vertebrae');
  });

  it('maps synonyms and plurals to the canonical object, longest phrase first', () => {
    const m = objectMatcher(COCO_VOCABULARY);
    const got = m.mentions('Two men sit on a sofa next to a hot dog stand and three dogs.').map((x) => x.object);
    // "men" -> person, "sofa" -> couch, "hot dog" is one object (not "dog"), "dogs" -> dog
    expect(got).toEqual(['person', 'couch', 'hot dog', 'dog']);
    expect(m.canonical('Sofas')).toBe('couch');
    expect(m.canonical('unicorn')).toBeNull();
  });

  it('matches multi-word medical findings and their plurals', () => {
    const m = objectMatcher(MEDICAL_VOCABULARY);
    const got = m.mentions('Bilateral pleural effusions and several pulmonary nodules; a chest tube is in place.').map((x) => x.object);
    expect(got).toEqual(['pleural effusion', 'nodule', 'chest tube']);
    expect(m.canonical('pneumothoraces')).toBe('pneumothorax');
  });

  it('marks negated findings in the medical vocabulary', () => {
    const m = objectMatcher(MEDICAL_VOCABULARY);
    const ms = m.mentions('No pneumothorax or pleural effusion. There is a nodule, but no fracture.');
    expect(ms.map((x) => [x.object, x.negated])).toEqual([
      ['pneumothorax', true],
      ['pleural effusion', true],
      ['nodule', false],
      ['fracture', true],
    ]);
  });

  it('ends a negation at a comma that starts a new clause', () => {
    const m = objectMatcher(MEDICAL_VOCABULARY);
    const neg = (t: string) => m.mentions(t).map((x) => [x.object, x.negated]);
    expect(neg('No fracture, large right pneumothorax.')).toEqual([
      ['fracture', true],
      ['pneumothorax', false],
    ]);
    expect(neg('No effusion, there is a small pneumothorax.')).toEqual([
      ['pleural effusion', true],
      ['pneumothorax', false],
    ]);
    // a post-negation cue does not reach back across a clause either
    expect(neg('Large pneumothorax, fracture excluded.')).toEqual([
      ['pneumothorax', false],
      ['fracture', true],
    ]);
  });

  it('keeps a negation across a comma-separated list of findings', () => {
    const m = objectMatcher(MEDICAL_VOCABULARY);
    const neg = (t: string) => m.mentions(t).map((x) => [x.object, x.negated]);
    expect(neg('No fracture, effusion or pneumothorax.')).toEqual([
      ['fracture', true],
      ['pleural effusion', true],
      ['pneumothorax', true],
    ]);
    expect(neg('No fracture, effusion, or pneumothorax.')).toEqual([
      ['fracture', true],
      ['pleural effusion', true],
      ['pneumothorax', true],
    ]);
    expect(neg('No pneumothorax, pleural effusion, consolidation, or cardiomegaly.').every(([, n]) => n)).toBe(true);
  });

  it('ends a negation at a period, semicolon, or a contrast word', () => {
    const m = objectMatcher(MEDICAL_VOCABULARY);
    const neg = (t: string) => m.mentions(t).map((x) => [x.object, x.negated]);
    for (const t of [
      'No fracture. Pneumothorax.',
      'No fracture; pneumothorax.',
      'No fracture but pneumothorax.',
      'No fracture, however pneumothorax.',
      'No fracture although pneumothorax.',
    ]) {
      expect(neg(t), t).toEqual([
        ['fracture', true],
        ['pneumothorax', false],
      ]);
    }
  });

  it('parses a custom vocabulary and rejects malformed ones', () => {
    const v = parseVocabulary({ name: 'mine', negation: true, objects: [{ name: 'Polyp', synonyms: ['adenoma'] }, 'stent'] });
    expect(v.objects.map((o) => o.name)).toEqual(['polyp', 'stent']);
    expect(objectMatcher(v).mentions('Two adenomas and a stent.').map((x) => x.object)).toEqual(['polyp', 'stent']);
    expect(() => parseVocabulary({ name: 'x', objects: [] })).toThrow(/at least one object/);
    expect(() => parseVocabulary({ name: 'x', objects: [{ name: 'a', synonyms: ['b'] }, { name: 'b' }] })).toThrow(/"b"/);
  });

  it('ships the 80 COCO categories', () => {
    expect(COCO_VOCABULARY.objects).toHaveLength(80);
  });
});

describe('CHAIR (Rohrbach et al. 2018)', () => {
  const m = objectMatcher(COCO_VOCABULARY);

  it('counts hallucinated mentions per caption and over the set', () => {
    const r = computeChair(
      [
        // mentions dog, cat, couch (sofa); GT dog, couch -> cat hallucinated: 1 of 3, CHAIRs 1
        { itemId: 'a', caption: 'A dog and a cat on a sofa.', groundTruth: ['dog', 'couch'] },
        // mentions person (man), bicycle (bike); GT person, bicycle, car -> none hallucinated
        { itemId: 'b', caption: 'A man rides a bike.', groundTruth: ['person', 'bicycle', 'car'] },
        // no object mentioned -> CHAIRi undefined for the image, CHAIRs 0
        { itemId: 'c', caption: 'A sunny day.', groundTruth: ['car'] },
      ],
      m,
    );
    // CHAIRi = 1 hallucinated / 5 mentions; CHAIRs = 1 of 3 captions
    expect(r.chairI).toBeCloseTo(1 / 5, 12);
    expect(r.chairS).toBeCloseTo(1 / 3, 12);
    expect(r.perImage.map((p) => p.chairS)).toEqual([1, 0, 0]);
    expect(r.perImage[0]!.chairI).toBeCloseTo(1 / 3, 12);
    expect(r.perImage[0]!.hallucinated).toEqual(['cat']);
    expect(Number.isNaN(r.perImage[2]!.chairI)).toBe(true);
    // coverage: GT objects mentioned / GT objects = (2 + 2 + 0) / (2 + 3 + 1)
    expect(r.recall).toBeCloseTo(4 / 6, 12);
    expect(r.mentions).toBe(5);
    expect(r.hallucinations).toBe(1);
  });

  it('counts repeated mentions as in the reference implementation, or once with unique', () => {
    const items = [{ itemId: 'a', caption: 'A cat. Another cat. A dog.', groundTruth: ['dog'] }];
    expect(computeChair(items, m).chairI).toBeCloseTo(2 / 3, 12);
    expect(computeChair(items, m, { unique: true }).chairI).toBeCloseTo(1 / 2, 12);
  });

  it('maps ground-truth names through the vocabulary and reports unknown ones', () => {
    const r = computeChair([{ itemId: 'a', caption: 'Two people.', groundTruth: ['Persons', 'unicorn'] }], m);
    expect(r.perImage[0]!.hallucinated).toEqual([]);
    expect(r.perImage[0]!.unknownGroundTruth).toEqual(['unicorn']);
  });

  it('scores object lists (detector labels) as mentions', () => {
    const r = computeChair([{ itemId: 'a', objects: ['dog', 'Dog', 'frisbee', 'tree'], groundTruth: ['dog'] }], m);
    // tree is not a COCO object (unmatched); dog twice, frisbee hallucinated -> 1/3
    expect(r.perImage[0]!.chairI).toBeCloseTo(1 / 3, 12);
    expect(r.perImage[0]!.unmatched).toEqual(['tree']);
  });

  it('skips negated findings with the medical vocabulary', () => {
    const med = objectMatcher(MEDICAL_VOCABULARY);
    const items = [{ itemId: 'a', caption: 'No pneumothorax. Small left pleural effusion.', groundTruth: ['pleural effusion'] }];
    const r = computeChair(items, med);
    expect(r.chairI).toBe(0);
    expect(r.perImage[0]!.negated).toEqual(['pneumothorax']);
    // counted as a mention (and hallucination) when negation handling is off
    expect(computeChair(items, med, { skipNegated: false }).chairI).toBeCloseTo(1 / 2, 12);
  });
});

describe('POPE (Li et al. 2023)', () => {
  const images: PopeImage[] = [
    { itemId: 'i1', objects: ['dog', 'person', 'frisbee'] },
    { itemId: 'i2', objects: ['person', 'car'] },
    { itemId: 'i3', objects: ['person', 'dog', 'car', 'bicycle'] },
    { itemId: 'i4', objects: ['cat'] },
  ];
  const vocab = COCO_VOCABULARY.objects.map((o) => o.name);

  it('writes the POPE question and reads yes/no answers by its rule', () => {
    expect(popeQuestionText('dog')).toBe('Is there a dog in the image?');
    expect(popeQuestionText('apple')).toBe('Is there an apple in the image?');
    expect(parseYesNo('Yes, there is a dog.')).toBe('yes');
    expect(parseYesNo('No.')).toBe('no');
    expect(parseYesNo('There is not a dog in the image.')).toBe('no');
    expect(parseYesNo('I see a dog. No other animals.')).toBe('yes');
  });

  it('reads yes/no exactly as the POPE reference does (case-sensitive "No", "no", "not")', () => {
    expect(parseYesNo('No, there is no dog.')).toBe('no');
    expect(parseYesNo('no')).toBe('no');
    expect(parseYesNo('It is not there.')).toBe('no');
    // The reference compares exact words, so these read as yes.
    expect(parseYesNo('Not really.')).toBe('yes');
    expect(parseYesNo('NO')).toBe('yes');
    expect(parseYesNo('nO')).toBe('yes');
    expect(parseYesNo('NOT here.')).toBe('yes');
    // Words are split on single spaces only, like the reference.
    expect(parseYesNo('Yes\nno')).toBe('yes');
  });

  it('samples balanced questions, never asking about a present object as a negative', () => {
    for (const strategy of ['random', 'popular', 'adversarial'] as const) {
      const qs = samplePopeQuestions(images, vocab, { strategy, perImage: 3, seed: 7 });
      for (const img of images) {
        const mine = qs.filter((q) => q.itemId === img.itemId);
        const yes = mine.filter((q) => q.label === 'yes');
        const no = mine.filter((q) => q.label === 'no');
        expect(yes.length).toBe(Math.min(3, img.objects.length));
        expect(no.length).toBe(yes.length);
        for (const q of yes) expect(img.objects).toContain(q.object);
        for (const q of no) expect(img.objects).not.toContain(q.object);
        expect(new Set(mine.map((q) => q.object)).size).toBe(mine.length);
      }
      expect(qs.every((q) => q.strategy === strategy)).toBe(true);
    }
  });

  it('is reproducible for a seed and changes with it', () => {
    const a = samplePopeQuestions(images, vocab, { strategy: 'random', perImage: 2, seed: 1 });
    const b = samplePopeQuestions(images, vocab, { strategy: 'random', perImage: 2, seed: 1 });
    const c = samplePopeQuestions(images, vocab, { strategy: 'random', perImage: 2, seed: 2 });
    expect(b).toEqual(a);
    expect(c.map((q) => q.object)).not.toEqual(a.map((q) => q.object));
  });

  it('popular negatives are the most frequent absent objects', () => {
    // frequencies: person 3, dog 2, car 2, frisbee 1, bicycle 1, cat 1
    const qs = samplePopeQuestions(images, vocab, { strategy: 'popular', perImage: 1, seed: 3 });
    const neg = (id: string) => qs.filter((q) => q.itemId === id && q.label === 'no').map((q) => q.object);
    expect(neg('i4')).toEqual(['person']);
    expect(neg('i2')).toEqual(['dog']);
  });

  it('adversarial negatives are the absent objects that co-occur most with present ones', () => {
    // i2 has person, car. Co-occurrence with them: dog (i3: person,car + i1: person) = 3,
    // bicycle (i3) = 2, frisbee (i1: person) = 1, cat 0.
    const qs = samplePopeQuestions(images, vocab, { strategy: 'adversarial', perImage: 2, seed: 3 });
    const neg = qs.filter((q) => q.itemId === 'i2' && q.label === 'no').map((q) => q.object);
    expect(neg).toEqual(['dog', 'bicycle']);
  });

  it('reports accuracy, precision, recall, F1 and yes-ratio', () => {
    const qs = [
      { id: '1', itemId: 'a', object: 'dog', label: 'yes' as const, strategy: 'random' as const },
      { id: '2', itemId: 'a', object: 'cat', label: 'no' as const, strategy: 'random' as const },
      { id: '3', itemId: 'b', object: 'car', label: 'yes' as const, strategy: 'random' as const },
      { id: '4', itemId: 'b', object: 'bus', label: 'no' as const, strategy: 'random' as const },
    ];
    // answers: yes, yes, no, no -> TP 1, FP 1, FN 1, TN 1
    const s = scorePope(qs, ['yes', 'yes', 'no', 'no']);
    expect(s.accuracy).toBe(0.5);
    expect(s.precision).toBe(0.5);
    expect(s.recall).toBe(0.5);
    expect(s.f1).toBe(0.5);
    expect(s.yesRatio).toBe(0.5);
    expect(s.correct).toEqual([1, 0, 0, 1]);
    expect(s.perImage).toEqual([
      { itemId: 'a', accuracy: 0.5, n: 2 },
      { itemId: 'b', accuracy: 0.5, n: 2 },
    ]);
    // all "yes": precision 0.5, recall 1, F1 2/3, yes-ratio 1
    const y = scorePope(qs, ['yes', 'yes', 'yes', 'yes']);
    expect(y.f1).toBeCloseTo(2 / 3, 12);
    expect(y.yesRatio).toBe(1);
  });
});

describe('ground-truth object annotations', () => {
  it('reads JSON lists, wrapped lists and maps', () => {
    const want = [
      { image: 'a.png', objects: ['dog', 'cat'] },
      { image: 'sub/b.png', objects: [] },
    ];
    expect(parseObjectAnnotations(JSON.stringify(want), 'gt.json')).toEqual(want);
    expect(parseObjectAnnotations(JSON.stringify({ images: want }), 'gt.json')).toEqual(want);
    expect(parseObjectAnnotations(JSON.stringify({ 'a.png': ['dog', 'cat'], 'sub/b.png': [] }), 'gt.json')).toEqual(want);
  });

  it('reads CSV with an objects column or one row per object', () => {
    expect(parseObjectAnnotations('image,objects\na.png,dog;cat\nb.png,\n', 'gt.csv')).toEqual([
      { image: 'a.png', objects: ['dog', 'cat'] },
      { image: 'b.png', objects: [] },
    ]);
    expect(parseObjectAnnotations('file,object\na.png,dog\na.png,cat\nb.png,car\n', 'gt.csv')).toEqual([
      { image: 'a.png', objects: ['dog', 'cat'] },
      { image: 'b.png', objects: ['car'] },
    ]);
  });

  it('rejects duplicates and unknown shapes', () => {
    expect(() => parseObjectAnnotations('image,objects\na.png,dog\na.png,cat\n', 'gt.csv')).toThrow(/twice/);
    expect(() => parseObjectAnnotations('{"x": 1}', 'gt.json')).toThrow();
    expect(() => parseObjectAnnotations('image,label\na.png,dog\n', 'gt.csv')).toThrow(/objects/);
  });
});

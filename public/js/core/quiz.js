// Multiple-choice quiz logic (pure, no DOM).
// A question is { id, q, options: [text...], answer: indexOfCorrectOption, why }.

/** Shuffle a question's options, remembering where the correct one landed. */
export function prepareQuestion(question, rng) {
  const order = rng.shuffle(question.options.map((_, index) => index));
  return {
    id: question.id,
    q: question.q,
    why: question.why,
    options: order.map((index) => question.options[index]),
    correctIndex: order.indexOf(question.answer),
  };
}

/**
 * Score a set of prepared questions.
 * `selections` maps question id -> chosen option index (missing = unanswered).
 */
export function scoreMcq(prepared, selections) {
  const results = {};
  let correct = 0;
  let answered = 0;
  for (const question of prepared) {
    const selected = selections[question.id];
    const hasAnswer = Number.isInteger(selected);
    const isCorrect = hasAnswer && selected === question.correctIndex;
    if (hasAnswer) answered += 1;
    if (isCorrect) correct += 1;
    results[question.id] = { selected: hasAnswer ? selected : null, correctIndex: question.correctIndex, isCorrect };
  }
  return { correct, answered, total: prepared.length, results };
}

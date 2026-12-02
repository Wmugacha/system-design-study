// The shape every topic module must have. validateTopic() is run by the test
// suite against every registered topic, so a malformed new topic fails
// `npm test` with a readable message instead of breaking the page.
//
// Topic = {
//   id: 'url-slug', number: 4, title, tagline,
//   concepts:   [{ title, html }],
//   takeaways:  [text],
//   simulators: [{ id, title, blurb, mount(element) -> optional cleanup function }],
//   drills:     [{ id, title, generate(rng) -> instance }]          (see core/drill.js)
//   quiz: {
//     mcq:   [{ id, q, options: [text...], answer: index, why }],
//     short: [{ id, q, model, points: [text...] }],
//   },
//   prompts:    [{ id, title, brief: html, checklist: [text...] }],
// }

const isText = (value) => typeof value === 'string' && value.trim().length > 0;

function uniqueIds(items, label, problems) {
  const seen = new Set();
  for (const item of items) {
    if (!isText(item.id)) problems.push(`${label}: an item has no id`);
    else if (seen.has(item.id)) problems.push(`${label}: duplicate id "${item.id}"`);
    seen.add(item.id);
  }
}

/** Returns a list of problems with a topic definition (empty list = valid). */
export function validateTopic(topic) {
  const problems = [];
  if (!topic || typeof topic !== 'object') return ['topic is not an object'];
  if (!isText(topic.id) || !/^[a-z0-9-]+$/.test(topic.id)) problems.push('id must be a lowercase slug (a-z, 0-9, hyphen)');
  if (!Number.isInteger(topic.number) || topic.number < 1) problems.push('number must be a positive integer');
  if (!isText(topic.title)) problems.push('title is required');
  if (!isText(topic.tagline)) problems.push('tagline is required');

  if (!Array.isArray(topic.concepts) || topic.concepts.length === 0) problems.push('concepts: at least one section is required');
  for (const section of topic.concepts ?? []) {
    if (!isText(section.title) || !isText(section.html)) problems.push('concepts: each section needs a title and html');
  }
  if (!Array.isArray(topic.takeaways) || !topic.takeaways.every(isText)) problems.push('takeaways must be a list of strings');

  if (!Array.isArray(topic.simulators)) problems.push('simulators must be an array (it may be empty)');
  for (const sim of topic.simulators ?? []) {
    if (!isText(sim.title) || !isText(sim.blurb)) problems.push(`simulator "${sim.id}": title and blurb are required`);
    if (typeof sim.mount !== 'function') problems.push(`simulator "${sim.id}": mount must be a function`);
  }
  uniqueIds(topic.simulators ?? [], 'simulators', problems);

  if (!Array.isArray(topic.drills) || topic.drills.length === 0) problems.push('drills: at least one drill is required');
  for (const drill of topic.drills ?? []) {
    if (!isText(drill.title)) problems.push(`drill "${drill.id}": title is required`);
    if (typeof drill.generate !== 'function') problems.push(`drill "${drill.id}": generate must be a function`);
  }
  uniqueIds(topic.drills ?? [], 'drills', problems);

  const mcq = topic.quiz?.mcq;
  const short = topic.quiz?.short;
  if (!Array.isArray(mcq) || mcq.length === 0) problems.push('quiz.mcq: at least one question is required');
  for (const q of mcq ?? []) {
    if (!isText(q.q)) problems.push(`mcq "${q.id}": question text is required`);
    if (!Array.isArray(q.options) || q.options.length < 3 || !q.options.every(isText)) problems.push(`mcq "${q.id}": needs at least three text options`);
    else if (new Set(q.options).size !== q.options.length) problems.push(`mcq "${q.id}": options must be distinct`);
    if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= (q.options?.length ?? 0)) problems.push(`mcq "${q.id}": answer must be the index of an option`);
    if (!isText(q.why)) problems.push(`mcq "${q.id}": an explanation (why) is required`);
  }
  uniqueIds(mcq ?? [], 'quiz.mcq', problems);
  if (!Array.isArray(short) || short.length === 0) problems.push('quiz.short: at least one question is required');
  for (const q of short ?? []) {
    if (!isText(q.q) || !isText(q.model)) problems.push(`short "${q.id}": question and model answer are required`);
    if (!Array.isArray(q.points) || q.points.length === 0 || !q.points.every(isText)) problems.push(`short "${q.id}": points must be a non-empty list of strings`);
  }
  uniqueIds(short ?? [], 'quiz.short', problems);

  if (!Array.isArray(topic.prompts) || topic.prompts.length < 2) problems.push('prompts: at least two design prompts are required');
  for (const prompt of topic.prompts ?? []) {
    if (!isText(prompt.title) || !isText(prompt.brief)) problems.push(`prompt "${prompt.id}": title and brief are required`);
    if (!Array.isArray(prompt.checklist) || prompt.checklist.length < 4 || !prompt.checklist.every(isText)) problems.push(`prompt "${prompt.id}": checklist needs at least four items`);
  }
  uniqueIds(topic.prompts ?? [], 'prompts', problems);
  return problems;
}

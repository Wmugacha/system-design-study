// Hash-based routing: #/ (home) and #/topic/<id>/<tab>.
// Hash routes need no server-side rewrite rules, so the site works from any
// static file server and under any sub-path behind a reverse proxy.

export const TABS = [
  { id: 'concepts', label: 'Concepts' },
  { id: 'simulator', label: 'Simulator' },
  { id: 'drills', label: 'Drills' },
  { id: 'quiz', label: 'Quiz' },
  { id: 'prompts', label: 'Design prompts' },
];

const TAB_IDS = TABS.map((tab) => tab.id);

export function parseHash(hash) {
  const path = String(hash ?? '').replace(/^#/, '').split('?')[0];
  let parts;
  try {
    parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return { name: 'notfound' };
  }
  if (parts.length === 0) return { name: 'home' };
  if (parts[0] === 'topic' && parts[1] && parts.length <= 3) {
    return { name: 'topic', id: parts[1], tab: TAB_IDS.includes(parts[2]) ? parts[2] : 'concepts' };
  }
  return { name: 'notfound' };
}

export function topicHash(id, tab = 'concepts') {
  return `#/topic/${encodeURIComponent(id)}/${tab}`;
}

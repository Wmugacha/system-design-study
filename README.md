# System design study

A self-hosted, interactive study site for system design. It covers fifteen topics, in the order of Alex Xu's *System Design Interview, Volume 1*:

1. Scale from zero to millions of users
2. Back-of-the-envelope estimation
3. A framework for system design interviews
4. Rate limiter
5. Consistent hashing
6. Key-value store
7. Unique ID generator
8. URL shortener
9. Web crawler
10. Notification system
11. News feed
12. Chat system
13. Search autocomplete
14. Video streaming (YouTube)
15. Cloud file storage (Google Drive)

Every topic has five tabs:

| Tab | What is in it |
|---|---|
| Concepts | A short explanation of the ideas and trade-offs, written for this site |
| Simulator | One or two interactive models (hash ring, rate-limiting algorithms, cache eviction, quorum replication, Snowflake IDs, a crawler, queues, feeds, a trie, a transcoding scheduler, block sync and more) |
| Drills | Back-of-the-envelope exercises. Numbers are randomised on every attempt; each has a worked solution |
| Quiz | Multiple choice (auto-marked, options reshuffled each attempt) and short-answer questions with model answers you mark yourself against |
| Design prompts | Open-ended design questions with a notes box and a checklist to compare your design with |

Progress (best quiz score, drills solved, short answers rated, prompts reviewed, your notes) is shown on the home page. It is always saved in the browser, and when you set a password it is also synced to your server, so your laptop and phone show the same progress (see [Progress sync](#progress-sync-across-devices)).

The site is plain HTML, CSS and JavaScript modules, plus a small Node service for sync. There is no framework, no build step and no third-party package; nothing is loaded from other websites, so it also works on a server with no internet access.

## Run it locally

You need [Node.js](https://nodejs.org) 20 or newer (used only for the development server and the tests).

```bash
npm start
```

Then open <http://localhost:8080>. To use another port: `PORT=3000 npm start`.

To try progress sync locally, start it with a password: `SDS_PASSWORD=choose-one npm start`. The browser asks for user `study` and that password, and progress is saved in `data/progress.json`.

No Node? Any static file server pointed at `public/` works, for example `python3 -m http.server 8080 --directory public`. Progress then stays in the browser. Opening `public/index.html` directly from disk does not work, because browsers only load JavaScript modules over HTTP.

## Run the tests

```bash
npm test
```

This runs about 440 unit tests with Node's built-in test runner; there is nothing to install. They cover:

- every simulation and calculation module (`public/js/topics/*/logic.js`)
- the shared logic: number formatting and parsing, drill grading, quiz scoring, progress tracking, routing
- progress sync: merging two devices' progress, resets, offline behaviour, and the API server (password check, saving, concurrent saves, bad requests)
- every topic's structure, and every drill for 150 random seeds (answers must be finite and positive, the worked solution must be complete, and the exact answer must be graded correct)
- the script that creates new topics

On a machine without Node, run the same tests in a container: `docker compose run --rm test`.

## Deploy on a Linux server with Docker

Requirements: Docker Engine with the Compose plugin.

Copy the project to the server (or clone it there), then from the project folder:

```bash
cp .env.example .env
nano .env                    # set SDS_PASSWORD to switch on sync and the login prompt
docker compose up -d --build
```

The site is now on port 8080 of the server: `http://<server-address>:8080`.

What that command does: it runs the unit tests and stops if any fail, then starts two containers. `web` is nginx: it serves the site, checks the password and passes `/api/` requests on. `api` is the small Node service that stores your progress in a Docker volume called `progress`. Both restart automatically after a reboot or crash.

Useful commands:

```bash
docker compose ps            # status of both containers, including health checks
docker compose logs -f       # access log, errors, and whether sync is on
docker compose down          # stop and remove the containers (progress is kept in its volume)
docker compose up -d --build # after changing any file or .env: rebuild and replace
```

Settings, in `.env`:

| Variable | Default | Meaning |
|---|---|---|
| `SDS_PASSWORD` | empty | Switches on progress sync and puts the whole site behind a login prompt. Empty: no password, progress stays in each browser |
| `SDS_USER` | `study` | User name for the login prompt |
| `SDS_PORT` | `8080` | Port on the server |
| `SDS_BIND` | `0.0.0.0` | Address to listen on. Use `127.0.0.1` when nginx on the server sits in front (next section) |

The login is HTTP Basic authentication, which sends the password with every request. Over plain `http://` anyone on the network path could read it, so use HTTPS (next section) before relying on the password, and choose one you use nowhere else.

## Running behind Nginx

To serve the site on port 80/443 under a proper host name, let the nginx on your server forward requests to the container.

1. Publish the container on localhost only. Create `.env`:

   ```bash
   SDS_BIND=127.0.0.1
   SDS_PORT=8080
   ```

   and apply it with `docker compose up -d`.

2. Add a proxy configuration. `nginx/reverse-proxy.example.conf` contains two ready-made variants:

   **Its own host name** (for example `study.example.com`):

   ```nginx
   server {
       listen 80;
       server_name study.example.com;

       location / {
           proxy_pass http://127.0.0.1:8080;
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
       }
   }
   ```

   **A path on an existing site** (for example `example.com/study/`), placed inside that site's `server` block:

   ```nginx
   location = /study {
       return 301 /study/;
   }

   location /study/ {
       proxy_pass http://127.0.0.1:8080/;
       proxy_redirect / /study/;
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
   }
   ```

   The site uses only relative URLs and `#/...` routes, so it works under any path with no rebuild.

3. Enable and reload:

   ```bash
   sudo cp nginx/reverse-proxy.example.conf /etc/nginx/sites-available/system-design-study
   sudo ln -s /etc/nginx/sites-available/system-design-study /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   ```

4. For HTTPS, the simplest route is Certbot: `sudo certbot --nginx -d study.example.com`.

The password prompt passes straight through this proxy; nothing extra is needed. With sync on, your progress lives on the server, so moving from `http://server:8080` to `https://study.example.com` loses nothing: sign in at the new address and it is there. With sync off, progress belongs to each browser *and address*: export it at the old address and import it at the new one.

### Without Docker

Static files only, no sync: copy `public/` to the server and serve it with nginx:

```bash
sudo mkdir -p /var/www/system-design-study
sudo cp -r public/* /var/www/system-design-study/
```

Use `nginx/default.conf` as the server block, changing `root` and `server_name`, and **delete** the `auth_request /_auth;` line and the `/_auth` and `/api/` blocks (they expect the API container). Progress then stays in each browser.

With sync, also run the API with Node 20+ (for example as a systemd service): `SDS_PASSWORD=... DATA_DIR=/var/lib/system-design-study API_PORT=3000 node server/index.mjs`, keep those blocks, and change `http://api:3000` to `http://127.0.0.1:3000` in them.

## Project layout

```
public/                     everything the browser loads (this folder is the website)
  index.html
  css/styles.css
  fonts/                    two open-licensed typefaces, self-hosted
  js/
    app.js                  entry point: registry + progress store + router
    core/                   shared logic, no page access (unit-tested)
      format.js             number formatting and parsing of typed answers
      rng.js                seeded random numbers (repeatable drills and simulations)
      hash.js               32-bit hashing used by several topics
      drill.js              drill engine: generate, grade, validate
      quiz.js               shuffle options, score answers
      progress.js           progress store on localStorage, summaries
      sync.js               merging two copies of progress; the browser's sync client
      router.js             #/topic/<id>/<tab> routes
      schema.js             the shape of a topic, and its validator
      dom.js                small helpers for building elements
    ui/                     the pages: sidebar, home, topic tabs, shared widgets
    topics/
      index.js              the registry: which topics exist, in what order
      01-scaling/           one folder per topic
        index.js            content: concepts, drills, quiz, prompts
        logic.js            simulation and calculation code (no page access)
        simulator.js        the interactive interface built on logic.js
      02-estimation/ ... 15-cloud-storage/
      _template/            starting point for new topics
server/
  api.mjs                   progress API: password check, load, merge and save
  index.mjs                 runs the API (the "api" container)
tests/
  core/                     tests for public/js/core, the API and the scaffold script
  topics/                   one test file per topic, plus all-topics.test.js
scripts/
  serve.mjs                 development server with the API built in (npm start)
  new-topic.mjs             creates a new topic (npm run new-topic)
nginx/
  default.conf              nginx inside the web container
  reverse-proxy.example.conf  nginx on your server, in front of the container
Dockerfile, docker-compose.yml, .env.example
```

The rule that keeps it testable: **`logic.js` never touches the page.** It exports plain functions and classes, takes time and randomness as arguments, and is what the tests exercise. `simulator.js` is a thin layer that draws what `logic.js` computes.

## Adding a topic

```bash
npm run new-topic -- payment-system "Design a payment system"
```

This copies `public/js/topics/_template/` to the next numbered folder (here `16-payment-system/`), fills in the id, number and title, adds a starter test in `tests/topics/`, and registers the topic in `public/js/topics/index.js`. Reload the site and the topic is in the sidebar. Then edit the three files:

**`index.js`** is the content. It exports one object:

```js
export default {
  id: 'payment-system',            // used in the address: #/topic/payment-system
  number: 16,
  title: 'Design a payment system',
  short: 'Payment system',         // optional shorter name for the sidebar
  tagline: 'One sentence under the title.',
  concepts:  [{ title, html }],    // sections of the Concepts tab
  takeaways: ['...'],              // the "What to remember" box
  simulators: [{ id, title, blurb, mount }],   // may be an empty list
  drills:    [{ id, title, generate(rng) }],
  quiz: {
    mcq:   [{ id, q, options: ['...'], answer: 0, why }],   // answer = index of the correct option
    short: [{ id, q, model, points: ['...'] }],
  },
  prompts:   [{ id, title, brief, checklist: ['...'] }],    // at least two
};
```

**A drill** returns a fresh instance from a random-number generator. Use `rng` for every random choice so that tests can replay it:

```js
generate(rng) {
  const perDay = rng.pick([1e6, 10e6, 100e6]);
  return {
    scenario: `A service receives <strong>${compact(perDay)}</strong> requests a day.`,
    parts: [{ id: 'rate', label: 'Average rate', unit: 'per second', answer: perDay / 86_400 }],
    solution: [`${compact(perDay)} ÷ 86,400 ≈ <strong>${approx(perDay / 86_400)}</strong> per second.`],
  };
}
```

Answers within ±20% are marked correct; set `tolerance` on a part to change that (for example `0.01` when the answer must be exact).

**`logic.js`** holds any calculation or simulation the topic needs. Keep it free of `document` and `window`, and add tests for it in `tests/topics/<folder>.test.js`.

**`simulator.js`** exports functions of the form `mount(element)`. Build the interface inside `element`; return a clean-up function if you start a timer. `public/js/ui/widgets.js` has the shared controls (`slider`, `segmented`, `select`, `toggle`, `button`) and read-outs (`stats`, `bars`, `lineChart`, `table`, `note`, `plot`); any existing topic shows how they are used.

Finally:

```bash
npm test                        # checks the new topic's structure and drills automatically
docker compose up -d --build    # redeploy
```

`npm test` fails with a readable message if the topic is malformed (a missing field, a quiz answer that points at no option, a drill that produces a non-number), so mistakes are caught before they reach the page.

To remove or reorder topics, edit the list in `public/js/topics/index.js`. Topic `number` values must match their position in that list.

## How progress is stored

- **Always in the browser**: `localStorage`, key `sds.progress.v1`. The site keeps working when the server or the network is unavailable.
- **On your server too, when `SDS_PASSWORD` is set**: see the next section.
- Topic progress is a weighted score: quiz best score 35%, drills solved 30%, design prompts reviewed 20%, short answers 15%.
- The home page can export progress to a JSON file, import it, and reset it.
- The light or dark theme choice is stored separately under `sds.theme` and is not synced.

## Progress sync across devices

Set `SDS_PASSWORD` in `.env` and run `docker compose up -d --build`. From then on:

- The browser asks for a user name and password the first time you open the site, and remembers them.
- The page sends your progress to the server a moment after each change, and fetches it when you open the site or switch back to its window. The sidebar shows the state: *Synced to your server*, *Syncing*, *Offline* (work is kept and sent when the server is back) or *Saved in this browser only* (sync is switched off).
- Progress from different devices is **merged**, not overwritten: the best quiz score and the drills solved are the highest from any device; your design-prompt notes and short-answer ratings are whichever were saved most recently. Progress you had in a browser before switching sync on is merged in on the first visit.
- **Reset** and **Import** replace progress on every device, including ones that were offline at the time: a device holding the old data does not bring it back.
- If you write notes for the same design prompt on two devices before either syncs, the later save wins. Avoid editing the same notes in two places at once.

Where it is kept: one file, `progress.json`, in the Docker volume `progress`. It survives rebuilds and `docker compose down`, but not `docker compose down -v`, which deletes volumes.

Backups. The simplest is the **Export to file** button. On the server:

```bash
docker compose cp api:/data/progress.json ./progress-backup.json    # back up
docker compose cp ./progress-backup.json api:/data/progress.json    # restore, then reload the site
```

When the server is unreachable the page keeps working from the browser's copy. While the `api` container itself is down, though, nginx cannot check the password and the site answers with an error until Docker restarts it (normally within seconds).

## Conventions used in the drills

- Decimal units: 1 KB = 1,000 bytes, 1 MB = 10^6 bytes, and so on.
- A day is 86,400 seconds; rounding it to 10^5 keeps you inside the tolerance.
- Answers can be typed as `4500`, `4,500`, `4.5k`, `1.2M`, `3e9` or `10^6`.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Blank page when opening `index.html` from disk | Modules need HTTP. Use `npm start` or any static server |
| `docker compose up` stops during the build with failing tests | A change broke a test. Run `npm test` (or `docker compose run --rm test`) to see which |
| Port 8080 already in use | Set `SDS_PORT` in `.env` to a free port |
| Changes do not appear after redeploying | Run `docker compose up -d --build` (the `--build` matters). Browsers revalidate files on each visit, so no cache clearing is needed |
| Progress disappeared | Without sync it is tied to the browser and the site's address: check you are on the same address. With sync, check `docker compose logs api` and that the `progress` volume still exists. Keep an export as a backup either way |
| Sidebar says *Saved in this browser only* although you set a password | The `api` container did not get it. Check `.env` is next to `docker-compose.yml`, then `docker compose up -d --build` and `docker compose logs api` (it prints whether sync is on) |
| Sidebar says *Sync failed: the server did not accept your password* | The password changed since the browser saved it. Close the browser (or sign out of the site in its settings) and sign in again |
| Every page answers 500 | The `api` container is down, so nginx cannot check the password. `docker compose ps` and `docker compose logs api` |

## Credits

The topic list follows the chapters of Alex Xu's *System Design Interview: An Insider's Guide* (Volume 1). The explanations, exercises, questions and code here were written independently for this project; the book is the place to go for the full treatment of each design.

Fonts: Barlow Semi Condensed and Source Serif 4, both under the SIL Open Font License (see `public/fonts/LICENSE.txt`).

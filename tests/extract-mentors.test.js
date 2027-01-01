/* eslint-env node */
const test = require('node:test');
const assert = require('node:assert');
const {
  extractMentors,
  extractForOrg,
  extractAnchorCandidates,
  stripHtml,
  normalizeHttpUrl,
  detectChannelType,
  isGitHubProfileUrl,
  isMeaningfulGitHubHandle,
  isMeaningfulMentorName,
} = require('../scripts/extract-mentors.js');

const FETCHED_AT = '2026-01-01T00:00:00.000Z';
const IDEAS_URL = 'https://demo.example/gsoc/ideas';
const ORG = { name: 'Demo Org', ideas: IDEAS_URL };

const CONTACT_PAGE = `
<html><head><style>.mentor { color: red }</style></head><body>
  <h1>Project ideas</h1>
  <p>Questions? <a href="https://discord.gg/demo#rules">Demo &amp; friends chat</a></p>
  <p>Or write to <a href='https://groups.google.com/g/demo-dev'>here</a>.</p>
  <h2>Faster parser</h2>
  <p>Possible mentor <a href="https://github.com/janedoe">Jane</a>, or ask @sam-roe.</p>
</body></html>`;

const NO_CONTACT_PAGE = '<html><body><h1>Project ideas</h1><p>Coming soon.</p></body></html>';

function extract(html) {
  return extractMentors(html, ORG, { fetchedAt: FETCHED_AT });
}

// Replaces fetch for one test, so nothing here can reach the network.
function stubFetch(t, implementation) {
  const fetchMock = t.mock.method(globalThis, 'fetch', implementation);
  const errorMock = t.mock.method(console, 'error', () => {});
  return { fetchMock, errorMock };
}

test('reads channels, mailing lists and mentors from an ideas page', () => {
  const entry = extract(CONTACT_PAGE);
  // Mentor order depends on which link mentions them first, and is not a promise.
  entry.mentors.sort((a, b) => a.github.localeCompare(b.github));
  assert.deepStrictEqual(entry, {
    org: 'Demo Org',
    ideasUrl: IDEAS_URL,
    channels: [
      { type: 'Discord', url: 'https://discord.gg/demo', label: 'Demo & friends chat' },
    ],
    mentors: [
      { name: '', github: 'janedoe', githubUrl: 'https://github.com/janedoe' },
      { name: '', github: 'sam-roe', githubUrl: 'https://github.com/sam-roe' },
    ],
    mailingLists: [
      // "here" says nothing on its own, so the label falls back to the org name.
      { type: 'Mailing list', url: 'https://groups.google.com/g/demo-dev', label: 'Demo Org Mailing list' },
    ],
    tip: 'Introduce yourself in the public channel before asking project-specific questions.',
    status: 'ok',
    lastFetched: FETCHED_AT,
  });
});

test('any one kind of contact is enough for the ok status', () => {
  const channel = extract('<a href="https://demo.zulipchat.com/">Zulip</a>');
  assert.strictEqual(channel.status, 'ok');
  assert.match(channel.tip, /GSoC stream/);

  const list = extract('<a href="https://lists.demo.example/dev">dev list</a>');
  assert.strictEqual(list.status, 'ok');
  assert.match(list.tip, /intro email/);

  const mentor = extract('<p>mentor: Jane Doe</p>');
  assert.strictEqual(mentor.status, 'ok');
  assert.deepStrictEqual(mentor.mentors, [{ name: 'Jane Doe', github: '', githubUrl: '' }]);
  assert.strictEqual(mentor.tip, '');
});

test('a page without contacts is no-contact-found', () => {
  for (const html of ['', NO_CONTACT_PAGE]) {
    const entry = extract(html);
    assert.strictEqual(entry.status, 'no-contact-found');
    assert.deepStrictEqual(entry.channels, []);
    assert.deepStrictEqual(entry.mailingLists, []);
    assert.deepStrictEqual(entry.mentors, []);
    assert.strictEqual(entry.tip, '');
  }
});

test('lists each channel and mentor once', () => {
  const entry = extract(`
    <p>mentor @JaneDoe</p>
    <p>mentor <a href="https://github.com/janedoe">Jane</a></p>
    <a href="https://discord.gg/demo">Discord</a>
    <a href="https://discord.gg/demo#again">Discord again</a>`);
  assert.deepStrictEqual(entry.mentors.map((m) => m.github.toLowerCase()), ['janedoe']);
  assert.deepStrictEqual(entry.channels.map((c) => c.url), ['https://discord.gg/demo']);
});

test('needs mentor wording near a GitHub link or handle', () => {
  const page = '<a href="https://github.com/janedoe">Jane</a> and @sam-roe wrote this page.';
  assert.deepStrictEqual(extract(page).mentors, []);
  assert.strictEqual(extract(`<p>Mentors:</p>${page}`).mentors.length, 2);
});

test('does not read handles out of email addresses, scripts or styles', () => {
  const entry = extract(`
    <p>contact jane@example.org</p>
    <script>const text = "mentor: Jane Doe @janedoe";</script>
    <style>/* mentor @samroe */</style>`);
  assert.deepStrictEqual(entry.mentors, []);
});

test('accepts a bare slack.com link only when the text invites people in', () => {
  const link = (label) => `<a href="https://slack.com/demo">${label}</a>`;
  assert.deepStrictEqual(extract(link('our sponsor')).channels, []);
  assert.strictEqual(extract(link('Join us')).channels.length, 1);
  assert.strictEqual(extract('<a href="https://demo.slack.com">x</a>').channels.length, 1);
});

test('reads quoted, unquoted and upper-case anchors', () => {
  const anchors = extractAnchorCandidates(
    `<a href="/one">One</a><A class=x HREF='/two'><b>Two</b></A><a href=/three>Three</a><a name="x">None</a>`
  );
  assert.deepStrictEqual(
    anchors.map(({ href, label }) => [href, label]),
    [['/one', 'One'], ['/two', 'Two'], ['/three', 'Three'], ['', 'None']]
  );
});

test('stops at an unfinished anchor and keeps the ones before it', () => {
  for (const broken of ['<a href="/two"', '<a href="/two">Two']) {
    const anchors = extractAnchorCandidates(`<a href="/one">One</a>${broken}`);
    assert.deepStrictEqual(anchors.map((a) => a.href), ['/one']);
  }
});

test('turns HTML into plain text and decodes entities once', () => {
  assert.strictEqual(stripHtml('<p>Ada&nbsp;&amp;\n <b>Bob</b></p>'), 'Ada & Bob');
  assert.strictEqual(stripHtml('a<script>x()</script>b<STYLE>c{}</STYLE>d'), 'a b d');
  assert.strictEqual(stripHtml('&amp;lt;b&amp;gt;'), '&lt;b&gt;');
  assert.strictEqual(stripHtml(null), '');
});

test('resolves links and refuses anything that is not http or https', () => {
  assert.strictEqual(normalizeHttpUrl('../chat#top', IDEAS_URL), 'https://demo.example/chat');
  // matrix.to keeps the room name in the fragment.
  assert.strictEqual(
    normalizeHttpUrl('https://matrix.to/#/#demo:matrix.org', IDEAS_URL),
    'https://matrix.to/#/#demo:matrix.org'
  );
  for (const href of ['javascript:alert(1)', 'mailto:jane@example.org', 'https://']) {
    assert.strictEqual(normalizeHttpUrl(href, IDEAS_URL), null, href);
  }
});

test('recognises chat and mailing list hosts', () => {
  const hosts = {
    'demo.slack.com': 'Slack',
    'demo.zulipchat.com': 'Zulip',
    'matrix.to': 'Matrix',
    'app.element.io': 'Matrix',
    'irc.libera.chat': 'IRC',
    'irc.oftc.net': 'IRC',
    'discord.gg': 'Discord',
    'groups.google.com': 'Mailing list',
    'lists.demo.example': 'Mailing list',
    'demo.example': null,
    // Lookalikes must not pass for the real service.
    'notslack.com': null,
    'discord.com.demo.example': null,
  };
  for (const [host, type] of Object.entries(hosts)) {
    assert.strictEqual(detectChannelType(`https://${host}/x`), type, host);
  }
  assert.strictEqual(detectChannelType('not a url'), null);
});

test('takes a GitHub handle only from a profile URL', () => {
  assert.deepStrictEqual(isGitHubProfileUrl('https://github.com/jane-doe/'), {
    github: 'jane-doe',
    githubUrl: 'https://github.com/jane-doe',
  });
  for (const url of [
    'https://github.com/',
    'https://github.com/demo/repo',
    'https://github.com/-jane',
    `https://github.com/${'a'.repeat(40)}`,
    'https://gist.github.com/janedoe',
    'https://github.com.demo.example/janedoe',
    'not a url',
  ]) {
    assert.strictEqual(isGitHubProfileUrl(url), null, url);
  }
  assert.ok(isGitHubProfileUrl(`https://github.com/${'a'.repeat(39)}`));
});

test('filters out handles and names that are not people', () => {
  for (const handle of ['janedoe', 'jane-doe', 'Jane']) {
    assert.strictEqual(isMeaningfulGitHubHandle(handle), true, handle);
  }
  for (const handle of ['', 'bob', 'GSoC', 'mentors', 'demo-org', 'demo-project', 'libdemo']) {
    assert.strictEqual(isMeaningfulGitHubHandle(handle), false, handle);
  }
  for (const name of ['Jane Doe', 'Jean-Luc Picard']) {
    assert.strictEqual(isMeaningfulMentorName(name), true, name);
  }
  for (const name of ['', undefined, 'Al', 'Project', 'Contact Us', 'Co-mentor']) {
    assert.strictEqual(isMeaningfulMentorName(name), false, String(name));
  }
});

test('fetches the ideas page of an org and parses it', async (t) => {
  const { fetchMock } = stubFetch(t, async () => new Response(CONTACT_PAGE));
  const entry = await extractForOrg({ ...ORG, ideas: ` ${IDEAS_URL} ` }, FETCHED_AT);
  assert.strictEqual(entry.status, 'ok');
  assert.strictEqual(entry.lastFetched, FETCHED_AT);
  assert.strictEqual(fetchMock.mock.callCount(), 1);
  assert.strictEqual(fetchMock.mock.calls[0].arguments[0], IDEAS_URL);
});

test('a page that loads without contacts is not reported as a failure', async (t) => {
  stubFetch(t, async () => new Response(NO_CONTACT_PAGE));
  const entry = await extractForOrg(ORG, FETCHED_AT);
  assert.strictEqual(entry.status, 'no-contact-found');
});

test('an HTTP error or a network error is fetch-failed', async (t) => {
  const failures = {
    // The body has contacts, which must not be read from an error page.
    'HTTP 404': async () => new Response(CONTACT_PAGE, { status: 404 }),
    'socket closed': async () => { throw new Error('socket closed'); },
  };
  for (const [message, implementation] of Object.entries(failures)) {
    await t.test(message, async (st) => {
      const { errorMock } = stubFetch(st, implementation);
      const entry = await extractForOrg(ORG, FETCHED_AT);
      assert.strictEqual(entry.status, 'fetch-failed');
      assert.deepStrictEqual(
        [entry.channels, entry.mailingLists, entry.mentors],
        [[], [], []]
      );
      assert.match(errorMock.mock.calls[0].arguments[0], new RegExp(`Demo Org: ${message}`));
    });
  }
});

test('an org without an ideas URL is fetch-failed and makes no request', async (t) => {
  const { fetchMock } = stubFetch(t, async () => new Response(CONTACT_PAGE));
  for (const ideas of [undefined, '', '  ']) {
    const entry = await extractForOrg({ name: 'Demo Org', ideas }, FETCHED_AT);
    assert.strictEqual(entry.status, 'fetch-failed');
  }
  assert.strictEqual(fetchMock.mock.callCount(), 0);
});

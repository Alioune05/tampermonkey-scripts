import test from 'node:test';
import assert from 'node:assert/strict';
import { load, fakeStorage } from './userscript.mjs';

const FACEBOOK = 'riot-fb-oauth-auto.user.js';
const GOOGLE = 'riot-google-oauth-auto.user.js';
const BOTH = [FACEBOOK, GOOGLE];

// isRiotFlow decides whether these scripts may click a consent button on the
// user's behalf, which makes it the one thing in here worth pinning down.
function riotFlow(file, href) {
  const api = load(
    file,
    ['RIOT_HOSTS', 'FLOW_PARAMS', 'isRiotHost', 'isRiotFlowUrl', 'isRiotFlow'],
    { location: { href } },
  );
  return api.isRiotFlow();
}

const dialog = {
  [FACEBOOK]: 'https://www.facebook.com/dialog/oauth?client_id=123',
  [GOOGLE]: 'https://accounts.google.com/v3/signin/accountchooser?client_id=123',
};

const withRedirect = (file, uri) => `${dialog[file]}&redirect_uri=${encodeURIComponent(uri)}`;

for (const file of BOTH) {
  test(`${file}: a redirect back to Riot is a Riot flow`, () => {
    assert.equal(riotFlow(file, withRedirect(file, 'https://auth.riotgames.com/callback')), true);
    assert.equal(riotFlow(file, withRedirect(file, 'https://riotgames.com/callback')), true);
  });

  test(`${file}: an unrelated redirect is not`, () => {
    assert.equal(riotFlow(file, withRedirect(file, 'https://example.com/callback')), false);
    assert.equal(riotFlow(file, dialog[file]), false, 'no redirect parameter at all');
  });

  // These two both passed the previous substring check, which is the whole
  // reason the guard was rewritten: either one would have let a page the user
  // did not initiate get its OAuth consent clicked automatically.
  test(`${file}: riotgames in the path does not count`, () => {
    assert.equal(riotFlow(file, withRedirect(file, 'https://evil.example/riotgames')), false);
    assert.equal(riotFlow(file, withRedirect(file, 'https://evil.example/?x=riotgames')), false);
  });

  test(`${file}: a lookalike host does not count`, () => {
    assert.equal(riotFlow(file, withRedirect(file, 'https://riotgames.com.evil.example/')), false);
    assert.equal(riotFlow(file, withRedirect(file, 'https://notriotgames.com/')), false);
    assert.equal(riotFlow(file, withRedirect(file, 'https://riotgames.example/')), false);
  });

  test(`${file}: a bare host in app_domain counts`, () => {
    assert.equal(riotFlow(file, `${dialog[file]}&app_domain=riotgames.com`), true);
    assert.equal(riotFlow(file, `${dialog[file]}&app_domain=evil.example`), false);
  });

  test(`${file}: the request nested one level deep is found`, () => {
    const inner = withRedirect(file, 'https://auth.riotgames.com/callback');
    const outer = `${dialog[file]}&next=${encodeURIComponent(inner)}`;
    assert.equal(riotFlow(file, outer), true);

    const innocent = withRedirect(file, 'https://example.com/callback');
    assert.equal(riotFlow(file, `${dialog[file]}&next=${encodeURIComponent(innocent)}`), false);
  });

  test(`${file}: a malformed URL is refused rather than thrown on`, () => {
    assert.equal(riotFlow(file, 'https://www.facebook.com/?redirect_uri=%%%'), false);
    assert.equal(riotFlow(file, 'https://www.facebook.com/?redirect_uri=javascript:alert(1)'), false);
  });
}

test('the Google consent step is recognised through continue', () => {
  const href = 'https://accounts.google.com/signin/oauth/consent'
    + `?continue=${encodeURIComponent('https://auth.riotgames.com/next')}`;
  assert.equal(riotFlow(GOOGLE, href), true);
});

// The URL Facebook actually serves the Continue button on, copied verbatim from
// a real Riot login. Every params[...] value is a JSON literal, so the redirect
// arrives quoted and with escaped slashes.
test('the real Facebook GDP consent URL is a Riot flow', () => {
  const href = 'https://www.facebook.com/privacy/consent/?flow=gdp'
    + '&params%5Bapp_id%5D=344190606773871'
    + '&params%5Bnext%5D=%22confirm%22'
    + '&params%5Bredirect_uri%5D=%22https%3A%5C%2F%5C%2Fauthenticate.riotgames.com'
    + '%5C%2Fredirects%5C%2Ffacebook%22'
    + '&params%5Bscope%5D=%5B%22email%22%5D'
    + '&params%5Bsteps%5D=%7B%7D'
    + '&source=gdp_delegated';
  assert.equal(riotFlow(FACEBOOK, href), true);

  const elsewhere = href.replace('authenticate.riotgames.com', 'evil.example');
  assert.equal(riotFlow(FACEBOOK, elsewhere), false, 'another redirect must not pass');
});

// Facebook's GDP interstitial wraps the original request as params[redirect_uri]
// (and sometimes as a JSON blob). That is the page with the Continue button, and
// it is often the first URL the script actually runs on: /dialog/oauth 302s.
test('Facebook GDP params[redirect_uri] is a Riot flow', () => {
  const href = 'https://www.facebook.com/privacy/consent/gdp/'
    + `?params[redirect_uri]=${encodeURIComponent('https://auth.riotgames.com/callback')}`;
  assert.equal(riotFlow(FACEBOOK, href), true);
  assert.equal(
    riotFlow(FACEBOOK, 'https://www.facebook.com/privacy/consent/gdp/?params[app_id]=123'),
    false,
    'an app_id alone is not a redirect target',
  );
});

test('Facebook GDP JSON params blob is a Riot flow', () => {
  const href = 'https://www.facebook.com/privacy/consent/gdp/'
    + `?params=${encodeURIComponent(JSON.stringify({
      app_id: '123',
      redirect_uri: 'https://auth.riotgames.com/callback',
    }))}`;
  assert.equal(riotFlow(FACEBOOK, href), true);
});

test('Facebook path-relative next still reaches the Riot redirect', () => {
  const inner = '/v21.0/dialog/oauth?redirect_uri='
    + encodeURIComponent('https://auth.riotgames.com/callback');
  const href = 'https://www.facebook.com/login.php?next=' + encodeURIComponent(inner);
  assert.equal(riotFlow(FACEBOOK, href), true);
});

test('Facebook two levels of nesting still count', () => {
  const dialog = 'https://www.facebook.com/v21.0/dialog/oauth?redirect_uri='
    + encodeURIComponent('https://auth.riotgames.com/callback');
  const login = 'https://www.facebook.com/login.php?next=' + encodeURIComponent(dialog);
  const gdp = 'https://www.facebook.com/privacy/consent/gdp/?next='
    + encodeURIComponent(login);
  assert.equal(riotFlow(FACEBOOK, gdp), true);
});

// --- flow mark -------------------------------------------------------------

function flowMark(file, stored = {}, session = {}) {
  const storage = fakeStorage(stored);
  const items = { ...session };
  const sessionStorage = {
    getItem: (key) => (key in items ? items[key] : null),
    setItem: (key, value) => { items[key] = value; },
  };
  const api = load(
    file,
    ['TAB_KEY', 'FLOW_KEY', 'FLOW_TTL', 'isFresh', 'markFlow', 'tabInFlow', 'flowRecentlyStarted'],
    { ...storage, sessionStorage },
  );
  return { ...api, values: storage.values, items };
}

for (const file of BOTH) {
  test(`${file}: marking a flow makes both guards pass`, () => {
    const mark = flowMark(file);
    assert.equal(mark.tabInFlow(), false, 'nothing seen yet');
    assert.equal(mark.flowRecentlyStarted(), false);

    mark.markFlow();
    assert.equal(mark.tabInFlow(), true);
    assert.equal(mark.flowRecentlyStarted(), true);
  });

  test(`${file}: a mark older than the window is ignored`, () => {
    const stale = Date.now() - 11 * 60 * 1000;
    const mark = flowMark(file, {}, {});
    mark.values[mark.FLOW_KEY] = stale;
    mark.items[mark.TAB_KEY] = String(stale);

    assert.equal(mark.flowRecentlyStarted(), false, 'an abandoned flow must expire');
    assert.equal(mark.tabInFlow(), false);
  });

  test(`${file}: a mark from another tab does not vouch for this one`, () => {
    // GM storage is shared across tabs, sessionStorage is not: a flow started
    // elsewhere may close the success page, but must not drive a consent click
    // in a tab that never saw the request.
    const mark = flowMark(file);
    mark.values[mark.FLOW_KEY] = Date.now();

    assert.equal(mark.flowRecentlyStarted(), true);
    assert.equal(mark.tabInFlow(), false);
  });

  test(`${file}: unreadable sessionStorage is treated as no mark`, () => {
    const storage = fakeStorage();
    const api = load(
      file,
      ['TAB_KEY', 'FLOW_KEY', 'FLOW_TTL', 'isFresh', 'markFlow', 'tabInFlow', 'flowRecentlyStarted'],
      {
        ...storage,
        sessionStorage: {
          getItem: () => { throw new Error('blocked'); },
          setItem: () => { throw new Error('blocked'); },
        },
      },
    );

    assert.equal(api.tabInFlow(), false);
    // Marking must still reach GM storage even when the tab storage refuses.
    api.markFlow();
    assert.equal(api.flowRecentlyStarted(), true);
  });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './userscript.mjs';

// isRiotFlow decides whether these scripts are allowed to click a consent
// button on the user's behalf, so it is the one thing worth pinning down.
//
// Only the cases that must keep working are asserted here. The current
// implementation also accepts a URL that merely contains "riotgames" anywhere,
// which is too permissive: these tests are written so they still pass once that
// is tightened to a redirect_uri host check.
function riotFlow(file, href) {
  const url = new URL(href);
  const location = { href, search: url.search, hostname: url.hostname, pathname: url.pathname };
  return load(file, ['isRiotFlow'], { location }).isRiotFlow();
}

const FACEBOOK = 'riot-fb-oauth-auto.user.js';
const GOOGLE = 'riot-google-oauth-auto.user.js';

test('the Facebook OAuth dialog for Riot is recognised', () => {
  const href = 'https://www.facebook.com/dialog/oauth?client_id=123'
    + '&redirect_uri=https%3A%2F%2Fauth.riotgames.com%2Fcallback';
  assert.equal(riotFlow(FACEBOOK, href), true);
});

test('an unrelated Facebook OAuth dialog is left alone', () => {
  const href = 'https://www.facebook.com/dialog/oauth?client_id=123'
    + '&redirect_uri=https%3A%2F%2Fexample.com%2Fcallback';
  assert.equal(riotFlow(FACEBOOK, href), false);
});

test('a plain Facebook login page is left alone', () => {
  assert.equal(riotFlow(FACEBOOK, 'https://www.facebook.com/login'), false);
});

test('the Google account chooser for Riot is recognised', () => {
  const href = 'https://accounts.google.com/v3/signin/accountchooser'
    + '?redirect_uri=https%3A%2F%2Fauth.riotgames.com%2Fcallback';
  assert.equal(riotFlow(GOOGLE, href), true);
});

test('the Google consent page for Riot is recognised through continue', () => {
  const href = 'https://accounts.google.com/signin/oauth/consent'
    + '?continue=https%3A%2F%2Fauth.riotgames.com%2Fnext';
  assert.equal(riotFlow(GOOGLE, href), true);
});

test('an unrelated Google account chooser is left alone', () => {
  const href = 'https://accounts.google.com/v3/signin/accountchooser'
    + '?redirect_uri=https%3A%2F%2Fexample.com%2Fcallback';
  assert.equal(riotFlow(GOOGLE, href), false);
});

test('a Google page with no parameters at all is left alone', () => {
  assert.equal(riotFlow(GOOGLE, 'https://accounts.google.com/AccountChooser'), false);
});

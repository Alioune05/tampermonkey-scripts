import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './userscript.mjs';

const FILE = 'gdrive-secrets-sync-oauth-auto.user.js';

function flow(href, html = '') {
  const api = load(FILE, ['STATE', 'FLOW_PARAMS', 'isOurFlowUrl', 'STATE_IN_PAGE', 'isOurFlow'], {
    location: { href },
    document: { documentElement: { innerHTML: html } },
  });
  return api.isOurFlow();
}

function api() {
  return load(FILE, ['normalize', 'classify', 'pickClick']);
}

const auth = 'https://accounts.google.com/o/oauth2/v2/auth?state=gdrive-secrets-sync'
  + '&redirect_uri=' + encodeURIComponent('http://127.0.0.1:4321');

test('a request carrying the CLI state is our flow', () => {
  assert.equal(flow(auth), true);
});

test('an unrelated OAuth request is not, including another localhost redirect', () => {
  assert.equal(flow('https://accounts.google.com/o/oauth2/v2/auth?state=gcloud'), false);
  assert.equal(flow('https://accounts.google.com/o/oauth2/v2/auth?state=gdrive-secrets-sync-evil'), false);
  assert.equal(
    flow('https://accounts.google.com/o/oauth2/v2/auth?redirect_uri='
      + encodeURIComponent('http://127.0.0.1:4321/gdrive-secrets-sync')),
    false,
  );
});

test('the state nested in continue is found, and a lookalike path is not', () => {
  const warning = 'https://accounts.google.com/signin/oauth/warning?continue=' + encodeURIComponent(auth);
  const chooser = 'https://accounts.google.com/v3/signin/accountchooser?continue=' + encodeURIComponent(warning);
  assert.equal(flow(chooser), true);

  const innocent = 'https://accounts.google.com/signin/oauth/warning?continue='
    + encodeURIComponent('https://evil.example/gdrive-secrets-sync');
  assert.equal(flow(innocent), false);
});

test('a continue that was percent-encoded twice still counts', () => {
  const href = 'https://accounts.google.com/v3/signin/accountchooser?continue='
    + encodeURIComponent(encodeURIComponent(auth));
  assert.equal(flow(href), true);
});

test('the account chooser URL without state is ours when the page carries the state', () => {
  const chooser = 'https://accounts.google.com/v3/signin/accountchooser';
  assert.equal(flow(chooser, '<a href="/signin?state=gdrive-secrets-sync&amp;x=1">'), true);
  assert.equal(flow(chooser, 'window.IJ_values = [\'\\x26state\\x3dgdrive-secrets-sync\\x26o2v\']'), true);
  assert.equal(flow(chooser, '["state","gdrive-secrets-sync"]'), true);
  assert.equal(flow(chooser, '[&quot;state&quot;,&quot;gdrive-secrets-sync&quot;]'), true);
  assert.equal(flow(chooser, 'state=gcloud client_id=447404492219'), false);
  assert.equal(flow(chooser, 'state=gdrive-secrets-sync-evil'), false);
  assert.equal(flow(chooser, 'gdrive-secrets-sync'), false);
});

test('a malformed continue is refused rather than thrown on', () => {
  assert.equal(flow('https://accounts.google.com/o/oauth2/auth?continue=%%%'), false);
});

test('button labels are classified, and Back to safety is never a consent', () => {
  const { classify } = api();
  assert.equal(classify('Revenir en lieu sûr'), 'safety');
  assert.equal(classify('  Back to safety  '), 'safety');
  assert.equal(classify('Paramètres avancés'), 'advanced');
  assert.equal(classify('Advanced'), 'advanced');
  assert.equal(classify('Accéder à gdrive-secrets-sync-cli (non sécurisé)'), 'unsafe');
  assert.equal(classify('Accéder à gdrive-secrets-sync-cli (non sécurisée)'), 'unsafe');
  assert.equal(classify('Go to gdrive-secrets-sync-cli (unsafe)'), 'unsafe');
  assert.equal(classify('Accéder à gdrive-secrets-sync-cli', 'Accéder à gdrive-secrets-sync-cli (non sécurisé)'), 'unsafe');
  assert.equal(classify('Continuer'), 'consent');
  assert.equal(classify('Continue'), 'consent');
  assert.equal(classify('Autoriser'), 'consent');
  assert.equal(classify('Allow'), 'consent');
  assert.equal(classify('Revenir en lieu sûr maintenant'), null);
  assert.equal(classify('Go to settings'), null);
});

test('the account chooser is passed only when it lists exactly one account', () => {
  const { soleAccountRow } = load(FILE, ['soleAccountRow']);
  const row = (email) => ({ el: { email }, email });
  assert.equal(soleAccountRow([row('me@gmail.com')]).email, 'me@gmail.com');
  assert.equal(soleAccountRow([row('me@gmail.com'), row('work@corp.com')]), null);
  assert.equal(soleAccountRow([row(''), { el: {}, email: 'Utiliser un autre compte' }]), null);
  assert.equal(soleAccountRow([row('me@gmail.com'), row('')]).email, 'me@gmail.com');
  assert.equal(soleAccountRow([]), null);
});

test('the unsafe link wins over Advanced, and safety is never chosen', () => {
  const { pickClick } = api();
  assert.equal(pickClick([
    { kind: 'advanced', visible: true },
    { kind: 'unsafe', visible: true },
  ]).kind, 'unsafe');
  assert.equal(pickClick([
    { kind: 'unsafe', visible: false },
    { kind: 'advanced', visible: true },
  ]).kind, 'advanced');
  assert.equal(pickClick([
    { kind: 'safety', visible: true },
    { kind: 'consent', visible: true },
  ]).kind, 'consent');
  assert.equal(pickClick([
    { kind: 'consent', visible: true },
    { kind: 'advanced', visible: true },
  ]).kind, 'advanced');
  assert.equal(pickClick([{ kind: 'safety', visible: true }]), null);
});

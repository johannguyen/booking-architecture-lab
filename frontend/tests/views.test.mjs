import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('booking views retain the app shell and search controls', async () => {
  const server = await createServer({ configFile: false, server: { middlewareMode: true, ws: false }, appType: 'custom' });
  try {
    const { App } = await server.ssrLoadModule('/src/app/App.tsx');
    const { Booking } = await server.ssrLoadModule('/src/components/Booking.tsx');
    const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { pathname: '/' } } });
    try {
      const startup = renderToStaticMarkup(createElement(App));
      assert.match(startup, /aria-label="Stays home"/);
      assert.match(startup, /role="status">Loading…/);
      assert.doesNotMatch(startup, /Booking navigation|Operator/);
    } finally {
      if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow);
      else delete globalThis.window;
    }
    const props = {
      catalog: { countries: [], cities: [], rooms: [] },
      ready: false, hosted: false, paymentsConfigured: true,
      onProfile() {}, onBook() {}, onBackend() {},
    };
    const waiting = renderToStaticMarkup(createElement(Booking, props));
    assert.match(waiting, /aria-label="Find a stay"/);
    assert.match(waiting, />Search<\/button>/);
    assert.match(waiting, /Go to profile/);
    assert.doesNotMatch(waiting, /Reserve stay/);
    const ready = renderToStaticMarkup(createElement(Booking, { ...props, ready: true }));
    assert.doesNotMatch(ready, /Go to profile/);
  } finally {
    await server.close();
  }
});

import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { checkPortalToken } from './portalAuth.js';

process.env.CBIOPORTAL_API_URL = 'http://portal.test';
const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

function stubFetch(respond: () => Response | Promise<Response>) {
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return respond();
    }) as typeof fetch;
    return calls;
}

test('a token the portal accepts is valid, then cached', async () => {
    const calls = stubFetch(() => new Response('{}', { status: 200 }));
    assert.equal(await checkPortalToken('good-token'), 'valid');
    assert.equal(await checkPortalToken('good-token'), 'valid');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://portal.test/api/info');
    assert.deepEqual(calls[0].init?.headers, {
        Authorization: 'Bearer good-token',
    });
});

test('401 and 403 from the portal reject the token', async () => {
    stubFetch(() => new Response('', { status: 401 }));
    assert.equal(await checkPortalToken('expired-token'), 'rejected');
    stubFetch(() => new Response('', { status: 403 }));
    assert.equal(await checkPortalToken('other-token'), 'rejected');
});

test('rejections are not cached', async () => {
    stubFetch(() => new Response('', { status: 401 }));
    assert.equal(await checkPortalToken('new-token'), 'rejected');
    stubFetch(() => new Response('{}', { status: 200 }));
    assert.equal(await checkPortalToken('new-token'), 'valid');
});

test('other statuses and network errors leave the token unchecked', async () => {
    stubFetch(() => new Response('', { status: 502 }));
    assert.equal(await checkPortalToken('token-a'), 'unavailable');
    stubFetch(() => new Response('', { status: 302 }));
    assert.equal(await checkPortalToken('token-b'), 'unavailable');
    stubFetch(() => {
        throw new TypeError('fetch failed');
    });
    assert.equal(await checkPortalToken('token-c'), 'unavailable');
});

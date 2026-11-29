import {InkloopError} from '../core/errors';
import type {Http} from '../core/http';

/**
 * XMLHttpRequest rather than fetch: it has a real timeout and accepts a Blob
 * body (react-native/Libraries/Network/convertRequestBody.js turns a Blob into
 * {blob}, so the bytes never pass through JS strings). SuperClaude calls HTTPS
 * APIs from the tablet with XMLHttpRequest and xhr.timeout.
 */
export const xhrHttp: Http = req =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(req.method, req.url);
    for (const [k, v] of Object.entries(req.headers)) {
      xhr.setRequestHeader(k, v);
    }
    xhr.responseType = 'text';
    xhr.timeout = req.timeoutMs;
    xhr.onload = () => resolve({status: xhr.status, text: xhr.responseText ?? ''});
    xhr.onerror = () => reject(new InkloopError('offline', 'Could not reach the hub. Check Wi-Fi and try again.'));
    xhr.ontimeout = () => reject(new InkloopError('timeout', 'The hub did not answer in time. Try again.'));
    const body = req.body;
    xhr.send(body === undefined ? null : typeof body === 'string' ? body : (body.data as Blob));
  });

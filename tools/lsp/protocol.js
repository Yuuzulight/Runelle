'use strict';

const MAX_MESSAGE_BYTES = 1048576;

function encodeMessage(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  if (body.length > MAX_MESSAGE_BYTES) {
    throw new Error('LspMessageLimit');
  }
  const header = Buffer.from('Content-Length: ' + body.length + '\r\n\r\n', 'ascii');
  return Buffer.concat([header, body]);
}

function createMessageParser(onMessage, onError) {
  let buffer = Buffer.alloc(0);
  const sep = Buffer.from('\r\n\r\n', 'ascii');

  function feed(chunk) {
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    buffer = buffer.length ? Buffer.concat([buffer, incoming]) : incoming;

    while (true) {
      const headerEnd = buffer.indexOf(sep);
      if (headerEnd === -1) {
        if (buffer.length > 8192) {
          buffer = Buffer.alloc(0);
          onError?.(new Error('HeaderLimit'));
        }
        return;
      }
      const headerText = buffer.subarray(0, headerEnd).toString('ascii');
      let contentLength = null;
      for (const line of headerText.split('\r\n')) {
        const match = /^Content-Length:\s*(\d+)$/i.exec(line.trim());
        if (match) contentLength = Number(match[1]);
      }
      if (!Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > MAX_MESSAGE_BYTES) {
        buffer = Buffer.alloc(0);
        onError?.(new Error('InvalidContentLength'));
        return;
      }
      const bodyStart = headerEnd + sep.length;
      if (buffer.length < bodyStart + contentLength) return;

      const bodyBytes = buffer.subarray(bodyStart, bodyStart + contentLength);
      buffer = buffer.subarray(bodyStart + contentLength);

      let message;
      try {
        message = JSON.parse(bodyBytes.toString('utf8'));
      } catch (err) {
        onError?.(err);
        continue;
      }
      onMessage(message);
    }
  }

  return { feed };
}

module.exports = {
  MAX_MESSAGE_BYTES,
  encodeMessage,
  createMessageParser,
};

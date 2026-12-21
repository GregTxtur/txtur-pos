import {createServer} from 'node:http';
import {readFileSync, realpathSync} from 'node:fs';
import {timingSafeEqual} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {Dialect, LocalLinter, SuggestionKind} from 'harper.js';
import {binary} from 'harper.js/binary';

const linter = new LocalLinter({binary, dialect: Dialect.American});
await linter.setup();

const proofreadingKinds = new Set([
  'Agreement', 'BoundaryError', 'Capitalization', 'Formatting', 'Grammar',
  'Punctuation', 'Repetition', 'Spelling', 'Typo',
]);
const proofreadingRules = new Set(['AnA', 'Cant', 'ModalOf']);

function protectedRanges(text) {
  const ranges = [];
  const protectedText = /https?:\/\/[^\s<>]+|www\.[^\s<>]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b[\w-]*[A-Z][\w-]*\d[\w-]*\b/gi;
  // Harper reports Unicode code points, while JavaScript regex indices are UTF-16.
  const offsets = [];
  let offset = 0;
  let index = 0;
  for (const character of text) {
    offsets[offset] = index;
    offset += character.length;
    index++;
  }
  offsets[offset] = index;
  for (const match of text.matchAll(protectedText)) {
    ranges.push({start: offsets[match.index], end: offsets[match.index + match[0].length]});
  }
  return ranges;
}

export async function polishDraft(draft) {
  let text = draft;
  for (let pass = 0; pass < 3; pass++) {
    const lints = await linter.organizedLints(text, {language: 'plaintext'});
    const protectedSpans = protectedRanges(text);
    const edits = [];
    for (const [rule, group] of Object.entries(lints)) {
      for (const lint of group) {
        try {
          const kind = lint.lint_kind();
          if (!proofreadingKinds.has(kind) && !proofreadingRules.has(rule)) continue;
          const original = lint.get_problem_text();
          // Unknown capitalized names and acronyms are usually intentional.
          if (kind === 'Spelling' && /^\p{Lu}/u.test(original)) continue;
          const span = lint.span();
          const {start, end} = span;
          span.free();
          if (protectedSpans.some(range => start < range.end && end > range.start)) continue;
          const suggestions = lint.suggestions();
          try {
            const suggestion = suggestions[0];
            if (!suggestion) continue;
            const replacement = suggestion.get_replacement_text();
            if (/\r|\n/.test(original)||/\r|\n/.test(replacement)) continue;
            edits.push({start, end, replacement,
              insertAfter: suggestion.kind() === SuggestionKind.InsertAfter,
              spelling: kind === 'Spelling'});
          } finally {
            for (const suggestion of suggestions) suggestion.free();
          }
        } finally {
          lint.free();
        }
      }
    }
    if (!edits.length) break;
    const characters = [...text];
    edits.sort((a, b) => b.start - a.start || Number(b.spelling) - Number(a.spelling));
    let cursor = characters.length;
    for (const edit of edits) {
      if (edit.end > cursor || (edit.start === cursor && edit.start === edit.end)) continue;
      characters.splice(edit.insertAfter ? edit.end : edit.start,
        edit.insertAfter ? 0 : edit.end - edit.start, ...edit.replacement);
      cursor = edit.start;
    }
    const updated = characters.join('');
    if (updated === text) break;
    text = updated;
  }
  return text.trim();
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Access-Control-Allow-Origin': 'null',
    'Access-Control-Allow-Headers': 'Content-Type, X-TXTUR-Sales',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(value));
}

export function startPolishServer(port = 60469) {
  const token = readFileSync(process.env.TXTUR_POLISH_TOKEN_FILE || new URL('.sales-bridge/token', import.meta.url));
  return createServer(async (request, response) => {
    if (request.url !== '/polish' || request.headers.origin !== 'null') {
      sendJson(response, 403, {error: 'Open the local Thread beta to polish a draft.'});
      return;
    }
    if (request.method === 'OPTIONS') {sendJson(response, 200, {}); return;}
    const provided = Buffer.from(request.headers['x-txtur-sales'] || '');
    if (request.method !== 'POST' || provided.length !== token.length || !timingSafeEqual(provided, token)) {
      sendJson(response, 403, {error: 'Open the local Thread beta to polish a draft.'});
      return;
    }
    let draft;
    try {
      const length = Number(request.headers['content-length']);
      if (!Number.isInteger(length) || length < 1 || length > 76000 ||
          (request.headers['content-type'] || '').split(';')[0] !== 'application/json') throw Error();
      const chunks = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > length) throw Error();
        chunks.push(chunk);
      }
      ({draft} = JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (typeof draft !== 'string' || !draft.trim() || draft.length > 12000) throw Error();
    } catch {
      sendJson(response, 400, {error: 'Enter a draft of up to 12,000 characters.'});
      return;
    }
    try {
      sendJson(response, 200, {text: await polishDraft(draft)});
    } catch {
      sendJson(response, 500, {error: 'The spelling and grammar check could not finish.'});
    }
  }).listen(port, '127.0.0.1');
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  startPolishServer(Number(process.env.TXTUR_POLISH_PORT) || undefined);
}

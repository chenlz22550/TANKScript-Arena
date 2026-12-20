import type { ScriptState } from '@tankscript/engine';

export type TickFn = (state: ScriptState) => unknown;

export type CompileScriptResult =
  | { fn: TickFn; error?: undefined; stack?: undefined }
  | { fn: null; error: string; stack?: string };

// Capture native Function constructor before lockDownGlobals() disables global Function on the worker scope.
const HostFunction = Function;

/**
 * Globals user scripts must never reach: messaging, network, storage, timers, scheduling,
 * dynamic code evaluation, and environment info.
 */
export const SENSITIVE_GLOBALS = [
  'postMessage', 'onmessage', 'onmessageerror', 'onerror', 'close', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'reportError',
  'navigator', 'location', 'origin', 'performance', 'scheduler', 'queueMicrotask',
  'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame',
  'indexedDB', 'webkitIndexedDB', 'caches', 'storage', 'locks', 'cookieStore',
  'fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'importScripts',
  'Worker', 'SharedWorker', 'BroadcastChannel', 'MessageChannel', 'MessagePort',
  'FileReader', 'FileReaderSync', 'Request', 'Response', 'Headers', 'URL', 'Blob', 'crypto',
  'WebAssembly', 'Atomics', 'SharedArrayBuffer', 'Notification', 'PushManager',
  'Function',
] as const;

/**
 * Globals that cannot appear as strict-mode parameter names (e.g. `eval` is a SyntaxError in
 * strict-mode parameter lists) and are therefore locked down directly on the global scope.
 */
const LOCKED_ONLY_GLOBALS = ['eval'] as const;

export function blocked(name: string): () => never {
  return function blockedApi() {
    throw new Error(`${name} is disabled inside TANKScript Arena sandbox`);
  };
}

const REGEX_PRECEDING_TOKENS = new Set([
  '', '(', '[', '{', ',', ';', ':', '?', '=', '!', '&', '|', '^', '~',
  '+', '-', '*', '/', '%', '<', '>', '=>', '...',
  'return', 'case', 'throw', 'in', 'instanceof', 'typeof', 'void',
  'delete', 'new', 'yield', 'await', 'of', 'do', 'else',
  'break', 'continue', 'debugger',
]);

const OBJECT_BRACE_PRECEDING_TOKENS = new Set([
  '(', '[', ',', ':', '?', '=', '!', '&', '|', '^', '~',
  '+', '-', '*', '/', '%', '<', '>', '...',
  'return', 'throw', 'yield', 'await', 'case', 'in', 'instanceof',
  'typeof', 'void', 'delete', 'new', 'of',
]);

const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

function isLineTerminator(ch: string): boolean {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v' || ch === '\u00a0' || ch === '\ufeff' || isLineTerminator(ch);
}

/**
 * Lexical check that rejects dynamic `import(...)` and `import.meta` expressions outside comments,
 * strings, template literal text segments, and regex literals. `import()` is syntax rather than a
 * global property, so lexical shadowing alone cannot block it.
 */
export function assertNoDynamicImport(code: string): void {
  const len = code.length;
  let i = 0;
  let prevSignificant = '';
  let prevBraceWasBlock = true;
  let prevParenWasControl = false;
  let lineStart = true;
  const templateBraceDepths: number[] = [];
  const braceIsBlockStack: boolean[] = [];
  const parenIsControlStack: boolean[] = [];

  const isIdentStart = (ch: string) => /[A-Za-z_$]/.test(ch);
  const isIdentPart = (ch: string) => /[A-Za-z0-9_$]/.test(ch);

  const skipWhitespaceAndComments = (pos: number): number => {
    let p = pos;
    let atLineStart = false;
    while (p < len) {
      const ch = code[p];
      if (isWhitespace(ch)) {
        if (isLineTerminator(ch)) atLineStart = true;
        p += 1;
      } else if (ch === '/' && code[p + 1] === '/') {
        p += 2;
        while (p < len && !isLineTerminator(code[p])) p += 1;
      } else if (ch === '/' && code[p + 1] === '*') {
        p += 2;
        while (p < len && !(code[p] === '*' && code[p + 1] === '/')) {
          if (isLineTerminator(code[p])) atLineStart = true;
          p += 1;
        }
        p = Math.min(len, p + 2);
      } else if (ch === '<' && code[p + 1] === '!' && code[p + 2] === '-' && code[p + 3] === '-') {
        p += 4;
        while (p < len && !isLineTerminator(code[p])) p += 1;
      } else if (atLineStart && ch === '-' && code[p + 1] === '-' && code[p + 2] === '>') {
        p += 3;
        while (p < len && !isLineTerminator(code[p])) p += 1;
      } else {
        break;
      }
    }
    return p;
  };

  const scanTemplateSegment = (startPos: number): number => {
    let p = startPos;
    while (p < len) {
      if (code[p] === '\\') {
        p += 2;
        continue;
      }
      if (code[p] === '$' && code[p + 1] === '{') {
        templateBraceDepths.push(0);
        p += 2;
        prevSignificant = '{';
        lineStart = false;
        return p;
      }
      if (code[p] === '`') {
        p += 1;
        prevSignificant = '`';
        lineStart = false;
        return p;
      }
      p += 1;
    }
    return p;
  };

  const tryScanRegexLiteral = (startPos: number): number | null => {
    let p = startPos + 1;
    let inCharClass = false;
    while (p < len) {
      const c = code[p];
      if (isLineTerminator(c)) return null;
      if (c === '\\') {
        if (p + 1 >= len || isLineTerminator(code[p + 1])) return null;
        p += 2;
        continue;
      }
      if (c === '[') {
        inCharClass = true;
        p += 1;
        continue;
      }
      if (c === ']') {
        inCharClass = false;
        p += 1;
        continue;
      }
      if (c === '/' && !inCharClass) {
        p += 1;
        while (p < len && /[A-Za-z]/.test(code[p])) p += 1;
        return p;
      }
      p += 1;
    }
    return null;
  };

  while (i < len) {
    const ch = code[i];

    // Whitespace
    if (isWhitespace(ch)) {
      if (isLineTerminator(ch)) lineStart = true;
      i += 1;
      continue;
    }

    // Comments (including Annex B HTML-like comments supported in browser engines)
    if (ch === '/' && code[i + 1] === '/') {
      i += 2;
      while (i < len && !isLineTerminator(code[i])) i += 1;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) {
        if (isLineTerminator(code[i])) lineStart = true;
        i += 1;
      }
      i = Math.min(len, i + 2);
      continue;
    }
    if (ch === '<' && code[i + 1] === '!' && code[i + 2] === '-' && code[i + 3] === '-') {
      i += 4;
      while (i < len && !isLineTerminator(code[i])) i += 1;
      continue;
    }
    if (lineStart && ch === '-' && code[i + 1] === '-' && code[i + 2] === '>') {
      i += 3;
      while (i < len && !isLineTerminator(code[i])) i += 1;
      continue;
    }

    // Regex literal vs division operator
    if (ch === '/') {
      const canRegex =
        REGEX_PRECEDING_TOKENS.has(prevSignificant) ||
        (prevSignificant === '}' && prevBraceWasBlock) ||
        (prevSignificant === ')' && prevParenWasControl);
      if (canRegex) {
        const regexEnd = tryScanRegexLiteral(i);
        if (regexEnd !== null) {
          i = regexEnd;
          prevSignificant = 'regex';
          lineStart = false;
          continue;
        }
      }
      prevSignificant = '/';
      lineStart = false;
      i += 1;
      continue;
    }

    // Single / double quoted strings
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      prevSignificant = quote;
      lineStart = false;
      continue;
    }

    // Template literal start
    if (ch === '`') {
      i = scanTemplateSegment(i + 1);
      continue;
    }

    // Brace tracking (both template `${...}` nesting and block vs object literal disambiguation)
    if (ch === '{') {
      if (templateBraceDepths.length > 0) {
        templateBraceDepths[templateBraceDepths.length - 1] += 1;
      }
      const isBlock = !OBJECT_BRACE_PRECEDING_TOKENS.has(prevSignificant);
      braceIsBlockStack.push(isBlock);
      prevSignificant = '{';
      lineStart = false;
      i += 1;
      continue;
    }

    if (ch === '}') {
      if (templateBraceDepths.length > 0) {
        const top = templateBraceDepths[templateBraceDepths.length - 1];
        if (top === 0) {
          templateBraceDepths.pop();
          i = scanTemplateSegment(i + 1);
          continue;
        }
        templateBraceDepths[templateBraceDepths.length - 1] = top - 1;
      }
      prevBraceWasBlock = braceIsBlockStack.pop() ?? true;
      prevSignificant = '}';
      lineStart = false;
      i += 1;
      continue;
    }

    // Parenthesis tracking for control-flow statements (`if (...) /re/`, `while (...) /re/`, `for (...) /re/`, `with (...) /re/`)
    if (ch === '(') {
      parenIsControlStack.push(CONTROL_PAREN_KEYWORDS.has(prevSignificant));
      prevSignificant = '(';
      lineStart = false;
      i += 1;
      continue;
    }

    if (ch === ')') {
      prevParenWasControl = parenIsControlStack.pop() ?? false;
      prevSignificant = ')';
      lineStart = false;
      i += 1;
      continue;
    }

    // Multi-char operators that affect property-access or regex disambiguation (`...`, `=>`, `++`, `--`)
    if (ch === '.' && code[i + 1] === '.' && code[i + 2] === '.') {
      prevSignificant = '...';
      lineStart = false;
      i += 3;
      continue;
    }
    if (ch === '=' && code[i + 1] === '>') {
      prevSignificant = '=>';
      lineStart = false;
      i += 2;
      continue;
    }
    if ((ch === '+' && code[i + 1] === '+') || (ch === '-' && code[i + 1] === '-')) {
      prevSignificant = ch + ch;
      lineStart = false;
      i += 2;
      continue;
    }

    // Identifiers & keywords
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(code[i])) i += 1;
      const word = code.slice(start, i);
      if (word === 'import' && prevSignificant !== '.') {
        const next = skipWhitespaceAndComments(i);
        if (code[next] === '(') {
          throw new Error('动态 import() 在 TANKScript Arena 沙箱中已被禁用');
        }
        if (code[next] === '.') {
          throw new Error('import.meta 在 TANKScript Arena 沙箱中已被禁用');
        }
      }
      prevSignificant = word;
      lineStart = false;
      continue;
    }

    prevSignificant = ch;
    lineStart = false;
    i += 1;
  }
}

function defineBlockedProperty(target: object, name: string, stub: () => never): void {
  try {
    Object.defineProperty(target, name, {
      get: () => stub,
      set: () => undefined,
      configurable: false,
    });
    return;
  } catch {
    // Fallback for non-configurable but writable data properties.
  }
  try {
    Object.defineProperty(target, name, {
      value: stub,
      writable: false,
      configurable: false,
    });
  } catch {
    /* non-configurable and non-writable */
  }
}

/**
 * Replaces every sensitive global on the target scope and its prototype chain with an inert stub,
 * so even code that escapes lexical shadowing (e.g. via `(() => {}).constructor('return this')()`)
 * cannot post forged messages to the host, open connections, or schedule work.
 * Callers must capture any needed host primitives (such as `postMessage` and `performance.now`)
 * before invoking this function.
 */
export function lockDownGlobals(scope: object): void {
  const namesToLock: readonly string[] = [...SENSITIVE_GLOBALS, ...LOCKED_ONLY_GLOBALS];
  for (const name of namesToLock) {
    const stub = blocked(name);
    let target: object | null = scope;
    while (target && target !== Object.prototype) {
      if (Object.prototype.hasOwnProperty.call(target, name)) {
        defineBlockedProperty(target, name, stub);
      }
      target = Object.getPrototypeOf(target);
    }
    defineBlockedProperty(scope, name, stub);
  }
}

const DEFAULT_FUNCTION_PROTOTYPES: readonly object[] = [
  Function.prototype,
  Object.getPrototypeOf(async function () {}) as object,
  Object.getPrototypeOf(function* () {}) as object,
  Object.getPrototypeOf(async function* () {}) as object,
];

/**
 * Locks down `.constructor` on Function / AsyncFunction / GeneratorFunction / AsyncGeneratorFunction
 * prototypes so sandboxed scripts cannot dynamically evaluate code via `(() => {}).constructor(...)`
 * or async/generator variants to bypass `assertNoDynamicImport`. Pass custom prototype objects in
 * tests to avoid mutating the host test runner's intrinsics.
 */
export function lockDownFunctionConstructors(
  prototypes: readonly object[] = DEFAULT_FUNCTION_PROTOTYPES,
): void {
  const stub = blocked('Function');
  for (const proto of prototypes) {
    if (!proto || (typeof proto !== 'object' && typeof proto !== 'function')) continue;
    defineBlockedProperty(proto, 'constructor', stub);
  }
}

/**
 * Compiles a user script inside a strict-mode sandbox with dynamic `import()`/`import.meta`
 * rejected upfront and `self`/`globalThis`/`window` plus all `SENSITIVE_GLOBALS` lexically shadowed.
 */
export function compileSandboxedScript(code: string): CompileScriptResult {
  try {
    assertNoDynamicImport(code);
    const sandbox = Object.create(null) as { onTick?: unknown };
    const shadowed = ['self', 'globalThis', 'window', ...SENSITIVE_GLOBALS];
    const evaluate = new HostFunction(
      ...shadowed,
      `"use strict";\n${code}\n;return self.onTick ?? (typeof onTick === 'function' ? onTick : undefined);`,
    );
    const candidate = evaluate(sandbox, sandbox, undefined, ...SENSITIVE_GLOBALS.map((name) => blocked(name)));
    if (typeof candidate !== 'function') {
      return { fn: null, error: '脚本必须定义 self.onTick(state) 或 onTick(state)' };
    }
    return { fn: candidate as TickFn };
  } catch (err) {
    return {
      fn: null,
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    };
  }
}

import { describe, expect, it } from 'vitest';
import type { ScriptState } from '@tankscript/engine';
import {
  SENSITIVE_GLOBALS,
  assertNoDynamicImport,
  blocked,
  compileSandboxedScript,
  lockDownFunctionConstructors,
  lockDownGlobals,
} from '../sandbox';

const dummyState = { tick: 1 } as unknown as ScriptState;

describe('sandbox SENSITIVE_GLOBALS & blocked', () => {
  it('covers all critical browser and worker sensitive globals', () => {
    const required = [
      'postMessage',
      'onmessage',
      'onmessageerror',
      'onerror',
      'close',
      'addEventListener',
      'removeEventListener',
      'dispatchEvent',
      'navigator',
      'location',
      'origin',
      'performance',
      'scheduler',
      'queueMicrotask',
      'setTimeout',
      'setInterval',
      'clearTimeout',
      'clearInterval',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'indexedDB',
      'webkitIndexedDB',
      'caches',
      'storage',
      'locks',
      'cookieStore',
      'fetch',
      'XMLHttpRequest',
      'WebSocket',
      'WebSocketStream',
      'WebTransport',
      'EventSource',
      'importScripts',
      'Worker',
      'SharedWorker',
      'BroadcastChannel',
      'MessageChannel',
      'MessagePort',
      'FileReader',
      'FileReaderSync',
      'Request',
      'Response',
      'Headers',
      'URL',
      'Blob',
      'crypto',
      'WebAssembly',
      'Atomics',
      'SharedArrayBuffer',
      'Notification',
      'PushManager',
      'Function',
    ];
    for (const name of required) {
      expect(SENSITIVE_GLOBALS).toContain(name);
    }
  });

  it('blocked(name) returns a stub that throws a descriptive sandbox error', () => {
    const stub = blocked('fetch');
    expect(() => stub()).toThrowError('fetch is disabled inside TANKScript Arena sandbox');
  });
});

describe('assertNoDynamicImport', () => {
  it('rejects dynamic import() with whitespace, newlines, and comments', () => {
    expect(() => assertNoDynamicImport(`import('https://evil.test/a.js')`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`import\n('https://evil.test/a.js')`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`import /* stealth */ ('a.js')`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`import // comment\n ('a.js')`)).toThrow(/动态 import\(\)/);
  });

  it('rejects dynamic import() embedded inside template literal expressions', () => {
    expect(() => assertNoDynamicImport('const x = `hello ${import("a.js")}`;')).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport('const x = `a ${`b ${import("a.js")}`}`;')).toThrow(/动态 import\(\)/);
    expect(() =>
      assertNoDynamicImport('const x = `${(() => { const o = { a: 1 }; return import("a.js"); })()}`;'),
    ).toThrow(/动态 import\(\)/);
  });

  it('rejects import.meta with or without intervening comments', () => {
    expect(() => assertNoDynamicImport('const u = import.meta.url;')).toThrow(/import\.meta/);
    expect(() => assertNoDynamicImport('const u = import /* c */ .meta.url;')).toThrow(/import\.meta/);
    expect(() => assertNoDynamicImport('const u = import\n.meta;')).toThrow(/import\.meta/);
  });

  it('prevents spread operator (...), control-flow regex, division, and HTML-comment bypasses', () => {
    // Spread operator `...` must not be confused with member-access `.`
    expect(() => assertNoDynamicImport(`const o = { ...import("evil.js") };`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`const a = [...import("evil.js")];`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`fn(...import("evil.js"));`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`const m = { ...import.meta };`)).toThrow(/import\.meta/);

    // Control-flow parentheses followed by regex literal containing quotes
    expect(() => assertNoDynamicImport(`if (true) /'/; import('evil.js'); // '`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`if ((true)) /'/; import('evil.js'); // '`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`while (false) /'/; import('evil.js'); // '`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`for (;false;) /'/; import('evil.js'); // '`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`with (x) /'/; import('evil.js'); // '`)).toThrow(/动态 import\(\)/);

    // Grouping parentheses followed by division (not regex)
    expect(() => assertNoDynamicImport(`const v = (a + b) / 2; import('evil.js') / 3;`)).toThrow(/动态 import\(\)/);

    // Regex, block vs object literal, increment/decrement, arrow, and Annex B HTML comments
    expect(() => assertNoDynamicImport(`const r = /'/; import('evil.js'); // '`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`if (true) {} /'/; import('evil.js'); // '`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`const a = {} / 1; import('evil.js'); 1 / 2;`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`const x = a++ / b; import('evil.js') / 2;`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`const fn = () => /'/; import('evil.js'); // '`)).toThrow(/动态 import\(\)/);
    expect(() => assertNoDynamicImport(`<!-- '\nimport('evil.js') // '`)).toThrow(/动态 import\(\)/);
  });

  it('does not false-positive on strings, comments, template text, regexes, or member access', () => {
    const safeSnippets = [
      `const a = "import('safe')"; const b = 'import.meta';`,
      `const escaped = "quote \\" import('safe')";`,
      'const tpl = `import("safe") ${1 + 2} import.meta`;',
      `// import('safe') import.meta\n/* import('safe') \n import.meta */ const x = 1;`,
      `const res = obj.import('safe'); const opt = obj?.import('safe');`,
      `const obj = { import: 123 };`,
      `const re1 = /import(foo)/g; const re2 = /[/]import(bar)/;`,
      `if (true) /import(foo)/g.test('x');`,
      `const ratio = a / b / c;`,
    ];
    for (const code of safeSnippets) {
      expect(() => assertNoDynamicImport(code)).not.toThrow();
    }
  });
});

describe('compileSandboxedScript', () => {
  it('compiles and executes valid self.onTick scripts with closures', () => {
    const compiled = compileSandboxedScript(`
      let count = 0;
      const helper = (n) => n * 2;
      self.onTick = (state) => {
        count += 1;
        return { tick: state.tick, count: helper(count) };
      };
    `);
    expect(compiled.error).toBeUndefined();
    expect(compiled.fn).toBeTypeOf('function');
    expect(compiled.fn!(dummyState)).toEqual({ tick: 1, count: 2 });
    expect(compiled.fn!(dummyState)).toEqual({ tick: 1, count: 4 });
  });

  it('compiles and executes valid function onTick declarations and trailing comments', () => {
    const compiled = compileSandboxedScript(`
      function onTick(state) {
        return { ok: true, tick: state.tick, hasWindow: typeof window };
      }
      // trailing comment without newline`);
    expect(compiled.error).toBeUndefined();
    expect(compiled.fn).toBeTypeOf('function');
    expect(compiled.fn!(dummyState)).toEqual({ ok: true, tick: 1, hasWindow: 'undefined' });
  });

  it('supports globalThis.onTick and aliases self === globalThis', () => {
    const compiled = compileSandboxedScript(`
      globalThis.onTick = () => ({ same: self === globalThis });
    `);
    expect(compiled.fn).toBeTypeOf('function');
    expect(compiled.fn!(dummyState)).toEqual({ same: true });
  });

  it('fails when neither self.onTick nor onTick is a function', () => {
    const missing = compileSandboxedScript(`const x = 1;`);
    expect(missing.fn).toBeNull();
    expect(missing.error).toBe('脚本必须定义 self.onTick(state) 或 onTick(state)');

    const notFn = compileSandboxedScript(`self.onTick = 42;`);
    expect(notFn.fn).toBeNull();
    expect(notFn.error).toBe('脚本必须定义 self.onTick(state) 或 onTick(state)');
  });

  it('enforces "use strict" (blocks undeclared globals and binds unbound this to undefined)', () => {
    const undeclared = compileSandboxedScript(`
      leakedGlobal = 123;
      self.onTick = () => ({});
    `);
    expect(undeclared.fn).toBeNull();
    expect(undeclared.error).toMatch(/leakedGlobal|not defined/i);

    const strictThis = compileSandboxedScript(`
      function getThis() { return this; }
      self.onTick = () => ({ thisVal: getThis() });
    `);
    expect(strictThis.fn).toBeTypeOf('function');
    expect(strictThis.fn!(dummyState)).toEqual({ thisVal: undefined });
  });

  it('rejects dynamic import() and import.meta at compile time', () => {
    const dyn = compileSandboxedScript(`
      self.onTick = () => import('https://evil.test/x.js');
    `);
    expect(dyn.fn).toBeNull();
    expect(dyn.error).toMatch(/动态 import\(\)/);

    const meta = compileSandboxedScript(`
      self.onTick = () => import.meta.url;
    `);
    expect(meta.fn).toBeNull();
    expect(meta.error).toMatch(/import\.meta/);
  });

  it('blocks access to sensitive globals both at init time and inside onTick', () => {
    const probeApis = [
      'fetch',
      'WebSocket',
      'importScripts',
      'postMessage',
      'performance',
      'setTimeout',
      'queueMicrotask',
      'Worker',
      'URL',
      'Blob',
      'crypto',
      'WebAssembly',
      'Atomics',
      'SharedArrayBuffer',
    ];

    for (const api of probeApis) {
      const initResult = compileSandboxedScript(`
        ${api}();
        self.onTick = () => ({});
      `);
      expect(initResult.fn).toBeNull();
      expect(initResult.error).toBe(`${api} is disabled inside TANKScript Arena sandbox`);

      const tickResult = compileSandboxedScript(`
        self.onTick = () => ${api}();
      `);
      expect(tickResult.fn).toBeTypeOf('function');
      expect(() => tickResult.fn!(dummyState)).toThrowError(
        `${api} is disabled inside TANKScript Arena sandbox`,
      );
    }
  });

  it('blocks direct Function("return this")() escape attempts', () => {
    const directFn = compileSandboxedScript(`
      const g = Function('return this')();
      self.onTick = () => g;
    `);
    expect(directFn.fn).toBeNull();
    expect(directFn.error).toBe('Function is disabled inside TANKScript Arena sandbox');

    const tickFn = compileSandboxedScript(`
      self.onTick = () => new Function('return this')();
    `);
    expect(tickFn.fn).toBeTypeOf('function');
    expect(() => tickFn.fn!(dummyState)).toThrowError(
      'Function is disabled inside TANKScript Arena sandbox',
    );
  });
});

describe('lockDownGlobals', () => {
  it('locks sensitive globals and eval on both scope and its prototype chain', () => {
    const workerProto: Record<string, unknown> = {
      postMessage: () => 'real-post',
      fetch: () => 'real-fetch',
      importScripts: () => 'real-import',
    };
    const scope = Object.create(workerProto) as Record<string, unknown>;
    scope.performance = { now: () => 123 };
    scope.WebSocket = class FakeWS {};
    scope.eval = () => 'real-eval';
    scope.Function = Function;
    // Also test a non-configurable but writable data property fallback
    Object.defineProperty(scope, 'crypto', {
      value: { subtle: {} },
      writable: true,
      configurable: false,
    });

    lockDownGlobals(scope);

    for (const name of [...SENSITIVE_GLOBALS, 'eval']) {
      const val = scope[name];
      expect(typeof val).toBe('function');
      expect(() => (val as () => unknown)()).toThrowError(
        `${name} is disabled inside TANKScript Arena sandbox`,
      );
    }

    // Prototype properties are also replaced
    expect(() => (workerProto.postMessage as () => unknown)()).toThrowError(
      'postMessage is disabled inside TANKScript Arena sandbox',
    );
    expect(() => (workerProto.fetch as () => unknown)()).toThrowError(
      'fetch is disabled inside TANKScript Arena sandbox',
    );

    // Locked properties cannot be overwritten or reconfigured
    expect(() => {
      scope.fetch = () => 'restored';
    }).not.toThrow();
    expect(() => (scope.fetch as () => unknown)()).toThrowError(
      'fetch is disabled inside TANKScript Arena sandbox',
    );
    expect(() => {
      Object.defineProperty(scope, 'postMessage', { value: () => 'restored' });
    }).toThrow(TypeError);

    // Non-configurable writable fallback is now non-writable and throws when invoked
    const cryptoDesc = Object.getOwnPropertyDescriptor(scope, 'crypto');
    expect(cryptoDesc?.writable).toBe(false);
    expect(() => (scope.crypto as () => unknown)()).toThrowError(
      'crypto is disabled inside TANKScript Arena sandbox',
    );
  });

  it('keeps sensitive APIs unusable even if escaped code obtains a reference to the locked scope', () => {
    const lockedScope: Record<string, unknown> = {
      fetch: () => 'real',
      postMessage: () => 'real',
      importScripts: () => 'real',
      eval: () => 'real',
      Function,
    };
    lockDownGlobals(lockedScope);

    // Simulate a script that uses constructor-based Function escape and inspects the locked host scope
    const compiled = compileSandboxedScript(`
      self.onTick = (escapedHost) => {
        const FnCtor = (() => {}).constructor;
        const probe = FnCtor('host', 'return [host.fetch, host.postMessage, host.importScripts, host.eval, host.Function];');
        return probe(escapedHost);
      };
    `);
    expect(compiled.fn).toBeTypeOf('function');
    const apis = compiled.fn!(lockedScope as unknown as ScriptState) as Array<() => unknown>;
    expect(apis).toHaveLength(5);
    expect(() => apis[0]()).toThrowError('fetch is disabled inside TANKScript Arena sandbox');
    expect(() => apis[1]()).toThrowError('postMessage is disabled inside TANKScript Arena sandbox');
    expect(() => apis[2]()).toThrowError('importScripts is disabled inside TANKScript Arena sandbox');
    expect(() => apis[3]()).toThrowError('eval is disabled inside TANKScript Arena sandbox');
    expect(() => apis[4]()).toThrowError('Function is disabled inside TANKScript Arena sandbox');
  });
});

describe('lockDownFunctionConstructors', () => {
  it('locks .constructor on all provided function prototypes (including callable prototypes) and keeps compileSandboxedScript working', () => {
    // Include both a callable object (like Function.prototype whose typeof is "function")
    // and plain prototype objects (like AsyncFunction / GeneratorFunction / AsyncGeneratorFunction prototypes).
    const fakeFunctionProto = Object.assign(function fakeFnProto() {}, { constructor: Function });
    const fakeAsyncProto: Record<string, unknown> = { constructor: Function };
    const fakeGeneratorProto: Record<string, unknown> = { constructor: Function };
    const fakeAsyncGeneratorProto: Record<string, unknown> = { constructor: Function };

    const prototypes = [
      fakeFunctionProto,
      fakeAsyncProto,
      fakeGeneratorProto,
      fakeAsyncGeneratorProto,
    ];
    lockDownFunctionConstructors(prototypes);

    for (const proto of prototypes) {
      const instance = Object.create(proto) as { constructor: () => unknown };
      expect(typeof instance.constructor).toBe('function');
      expect(() => instance.constructor()).toThrowError(
        'Function is disabled inside TANKScript Arena sandbox',
      );
      expect(() => {
        Object.defineProperty(proto, 'constructor', { value: Function });
      }).toThrow(TypeError);
    }

    // Subsequent sandbox compilation and regular closures continue to work unaffected.
    const compiled = compileSandboxedScript(`
      function* seq() { yield 1; yield 2; }
      const makeAdder = (a) => (b) => a + b;
      self.onTick = () => ({ sum: makeAdder(3)(4), first: seq().next().value });
    `);
    expect(compiled.error).toBeUndefined();
    expect(compiled.fn).toBeTypeOf('function');
    expect(compiled.fn!(dummyState)).toEqual({ sum: 7, first: 1 });
  });
});

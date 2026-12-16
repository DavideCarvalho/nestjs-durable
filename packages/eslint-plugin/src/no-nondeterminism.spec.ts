import Module from 'node:module';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { noNondeterminism } from './no-nondeterminism';

// typescript-eslint 8 does not support TypeScript 7's API-less compiler package yet; load its
// parser against the `@typescript/typescript6` compatibility API (the setup TypeScript recommends
// for tools that resolve the `typescript` peer directly) without changing this package's TS 7.
const moduleApi = Module as unknown as {
  _resolveFilename: (request: string, parent: unknown, ...rest: unknown[]) => string;
};
const resolveFilename = moduleApi._resolveFilename;
moduleApi._resolveFilename = function (request, parent, ...rest) {
  if (request === 'typescript') {
    return resolveFilename.call(this, '@typescript/typescript6', parent, ...rest);
  }
  return resolveFilename.call(this, request, parent, ...rest);
};
let parser: typeof import('@typescript-eslint/parser');
try {
  parser = await import('@typescript-eslint/parser');
} finally {
  moduleApi._resolveFilename = resolveFilename;
}

function lint(code: string) {
  const linter = new Linter({ configType: 'flat' });
  return linter.verify(code, {
    languageOptions: {
      parser: parser as never,
      parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
    },
    plugins: { d: { rules: { rule: noNondeterminism as never } } },
    rules: { 'd/rule': 'error' },
  });
}

const workflow = (body: string) => `
  @Workflow({ name: 'wf', version: '1' })
  class W {
    async run(ctx) {
      ${body}
    }
  }
`;

describe('no-nondeterminism', () => {
  it('flags Date.now() inside a @Workflow run', () => {
    const msgs = lint(workflow('const t = Date.now();'));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.message).toContain('ctx.now()');
  });

  it('flags Math.random(), new Date(), and crypto.randomUUID()', () => {
    expect(lint(workflow('const r = Math.random();'))[0]?.message).toContain(
      'ctx.sideEffect(() => Math.random())',
    );
    expect(lint(workflow('const d = new Date();'))[0]?.message).toContain(
      'new Date(await ctx.now())',
    );
    expect(lint(workflow('const id = crypto.randomUUID();'))[0]?.message).toContain(
      'ctx.sideEffect(() => crypto.randomUUID())',
    );
    expect(lint(workflow('const id = globalThis.crypto.randomUUID();'))).toHaveLength(1);
  });

  it('allows the ctx escape hatches', () => {
    expect(lint(workflow('const t = await ctx.now(); const d = new Date(t);'))).toHaveLength(0);
    expect(
      lint(workflow('const id = await ctx.sideEffect(() => crypto.randomUUID());')),
    ).toHaveLength(0);
  });

  it('does not flag the same calls outside a @Workflow run', () => {
    expect(lint('function f() { return Date.now(); }')).toHaveLength(0);
    // A non-`run` method of a @Workflow class is not the deterministic body.
    expect(
      lint(`
        @Workflow({ name: 'wf', version: '1' })
        class W { helper() { return Math.random(); } }
      `),
    ).toHaveLength(0);
    // A class method named run WITHOUT the @Workflow decorator is just a method.
    expect(lint('class Plain { run() { return Date.now(); } }')).toHaveLength(0);
  });

  it('does not flag non-determinism inside a ctx.sideEffect / ctx.task callback (checkpointed)', () => {
    // The sideEffect body runs once and is checkpointed, so `new Date()` there is replay-safe.
    expect(
      lint(workflow('const s = await ctx.sideEffect(() => new Date().toISOString());')),
    ).toHaveLength(0);
    expect(
      lint(workflow("await ctx.task('t', async () => { const r = Math.random(); });")),
    ).toHaveLength(0);
    // ...but a banned call in the orchestration body, even alongside steps, is still flagged.
    expect(lint(workflow('await ctx.sideEffect(() => 1); const t = Date.now();'))).toHaveLength(1);
  });

  it('still flags non-determinism passed directly as a ctx.step() argument (no closure to shelter it)', () => {
    // ctx.step is always-dispatched (handler ref/name + input) — it never wraps a checkpointed
    // closure, so a banned call anywhere in the orchestration body around it is still flagged.
    expect(lint(workflow("await ctx.step('setup', { at: Date.now() });"))).toHaveLength(1);
  });
});

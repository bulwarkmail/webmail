# Test clean-up: brief for one work package

Temporary file, removed before the branch merges.

You own one work package: the test files listed in `.test-prune/chunk-NN.tsv`
(the number is in your task). Nobody else touches those files, and you touch
no test file outside the list. Do the work yourself, start no subagents.

The goal has two halves, for every file in your list:

1. Remove tests that are useless.
2. Make slow tests fast.

The suite has 3,093 files and 36,000 tests and takes 55 CPU-minutes on CI.
Most of that is per-file overhead (about 1 s for imports and jsdom per file),
the rest is test code.

## Set-up

- Work in your own checkout, on a branch `prune-NN` created from
  `origin/speed-up-and-prune-tests` after `git fetch origin`. If you were not
  given a separate worktree, make one with `git worktree add` next to the
  project checkout; never work in the project's main checkout.
- Dependencies: if the worktree has no `node_modules`, symlink the main
  checkout's when its `package-lock.json` is identical, otherwise `npm ci`.
- Run tests only by naming files: `node node_modules/vitest/vitest.mjs run
  --maxWorkers=2 <files>`. At most 30 files per run. Never start vitest with
  an empty file list (that runs all 3,093 files): build the list first, print
  it and its count, and stop if the count is 0. Quote paths with `[locale]`
  or `(main)` in them.
- Other agents work on the same machine. Two vitest workers at most, no dev
  server, no full `tsc`, no full lint. Lint the files you changed with
  `npx eslint <files>`.

## What earlier packages ran into

- The machine is busy (load average 30 and more), so whole-file timings are
  noisy. Compare per-test times from `--reporter=verbose` where you can, and
  treat a run that ends without any test results as a dead run to repeat.
- Vitest's module cache lives in the temp directory and other agents' runs
  clear it, which shows up as ENOENT while a file loads. Give your runs their
  own: `export TMPDIR=/tmp/prune-NN && mkdir -p "$TMPDIR"` before every
  vitest call, and delete that folder when you are done.
- The pre-commit hook runs a full `tsc` and runs out of memory here. Commit
  with `--no-verify`, and make sure the changed test files still run and
  `npx eslint` passes on them. CI runs the full typecheck after the merge.
- The base branch moves while you work because other packages get merged
  into it. Don't rebase or merge it; your files are yours alone.
- A test that waits one `setTimeout(0)` tick for work that goes through
  WebCrypto or a dynamic import is flaky under load. Where you see that in a
  file you are changing anyway, wait for the observable effect instead.
- What paid off: product timers (autosave, undo windows, debounces, retries)
  moved onto fake timers; `getAllByRole('button', { name })` over a big tree
  replaced by a query that only looks at the elements that can match; a big
  component drawn once per file where the tests only read it; real key
  derivation run with a low round count through a test-only mock while one
  test still asserts the production value; a fake server that answered 404
  for a document the code retries on.

## The list

`chunk-NN.tsv` has one row per file: path, lines, number of tests, test time
on CI in ms (test code only, without the per-file overhead) and the single
tests that took a second or more. CI is about twice as slow as this machine.

Read every file in the list. Don't sample, and don't judge a test by its
name.

## Useless tests: remove them

Remove a test when one of these holds:

- It cannot fail. No assertion; an assertion only on what the test itself
  set up (a mock returns X, the test expects the mock's X); `expect` inside a
  callback or a `catch` that never runs; a promise that is not awaited; a
  `try/catch` that swallows the failure; `toBeDefined()` on something that is
  always defined; a condition that makes the assertions optional
  (`if (el) expect(...)`).
- The code under test is mocked away, so the test exercises the mock.
- It repeats another test: same code path, equivalent input, same
  assertion, in this file or a sibling file. Keep the clearer one. Different
  input that reaches the same branch counts as a repeat; different branches
  don't.
- It pins one implementation detail by reading a source file and matching
  text in it, where a behaviour test of the same thing exists or the detail
  has no effect a user or caller could see. Replace it with a behaviour test
  when the thing matters and nothing else covers it.
- It restates a constant (`expect(LIMIT).toBe(50)`), a type, or the
  behaviour of the language or a library.
- It is skipped or `todo` and nothing says when it comes back; an empty
  `describe`; helper code no test uses.
- It tests something that needs no test: trivial code (a getter, a
  pass-through, a default prop), copy (a string from the locale file shows
  up, a label reads X), styling (a class name, a colour, a spacing or size
  value is on an element), a config value, a rename, or what the type checker
  already catches (a function exists, a field has a type, an export is there).
- It repeats the implementation: the expected value is computed the way the
  code computes it, or the test asserts each internal call in order instead
  of the result.
- It exists for coverage only: it runs a code path and asserts nothing a
  user or caller would notice.

The owner's rule for this repo is one test per behaviour, and tests only
where they earn their place: a bug that could come back, logic with branches
or edge cases, security, data, money. Hold every test against that. Where
five tests check one behaviour with different inputs that take the same
branch, keep the one or two that cover the branches.

When you are not sure a test can fail, try it: break the code it claims to
test (flip the condition, return early) and run the file. A test that stays
green is useless. Put the code back afterwards (`git diff` on product files
must be empty before each commit unless you fixed a bug, see below).

Keep, also when small or odd-looking:

- Regression tests that name an issue or describe one concrete bug.
- Security tests: sanitizer corpora, auth, crypto, CSP, permission checks.
  A test vector is not a repeat of another vector.
- Repo-wide guards that read many files on purpose (translations complete,
  icon consistency, CSS oracles, workflow checks).
- Accessibility tests that check what assistive technology gets: roles,
  names, focus order, contrast, live regions. A class-name check is styling;
  a contrast or focus check is not.
- Anything you could not show to be useless. In doubt, keep.

A test that is weak but covers something that matters gets repaired rather
than deleted: add the missing `await`, assert on the result. A file left
without tests is deleted. Remove mocks, fixtures and imports that the
removed tests were the last users of.

Small files cost about a second each on CI just to start. Where two or more
files in your list test the same module with the same mocks and set-up and
are small, you may merge them into one. Don't merge files whose `vi.mock`
calls differ, or that rely on module state being fresh.

## Slow tests: make them fast

Work on every file in your list with 1,500 ms or more of test time, and
every single test listed as slow. Find where the time goes before changing
anything (`--reporter=verbose` shows per-test time). Common causes here:

- Real waiting: `setTimeout` sleeps, debounces and retries run on real
  timers. Use fake timers and advance them, or wait for the condition itself.
- `waitFor` on something that never appears, or a negative assertion that
  waits out its whole timeout. Assert once the state has settled instead.
- `findBy*` and `waitFor` where the element is already there: use `getBy*`.
- `vi.resetModules()` plus a fresh `import()` in every test, which loads the
  whole module graph again each time. Import once and reset the state.
- `userEvent` typing with its default delay: `userEvent.setup({ delay: null })`,
  or `fireEvent` where the keystrokes themselves are not under test.
- Rendering a whole page or app shell to check one child: render the child.
- Real key derivation, big loops, large generated inputs: use the smallest
  parameters that still exercise the code. A test that measures performance
  with a wall clock does not belong in the unit suite; keep the behaviour
  part and drop the timing part.
- Heavy imports at the top of a test that only needs one function.

Rules for this half:

- The test must still test the same thing. After reworking a test, check
  that it fails when the behaviour is broken.
- Don't raise timeouts and don't skip tests to make a file faster.
- Measure each file before and after on this machine, three runs each, and
  keep the median. Keep a change when it makes the file at least 20%
  faster or saves a second or more of its CI test time; otherwise leave it
  out.
- If the slowness is in product code (a real 2 s delay that should be
  injectable, say), make the smallest change that lets the test control it
  and say so in your report.

## Bugs

A test you repair may start failing because the product is wrong. Fix the
product bug when the fix is small and clear, in its own commit with the test
that shows it. Otherwise leave the test as `it.fails` with one line saying
what is wrong, and put it in your report.

## Commits

- One commit per finished step: one for the removals in a directory or
  subject area, one per file or group of files you made faster. Commit by
  path, only files you changed.
- Conventional Commits subject only, no scope, lowercase after the colon,
  imperative, no trailing period, no body: `test: remove tests that cannot
  fail from the composer`, `test: run the app lock controller tests on fake
  timers`.
- No co-author trailer, no "generated with" line, no AI attribution.
- Before the last push, run every file you changed or merged once more and
  make sure all of it is green. Then `git push -u origin prune-NN`. Push
  nothing else and open no pull request.
- Remove your worktree when the branch is pushed (unlink a symlinked
  `node_modules` first).

## Report

Your final message, in plain text, short:

- Branch name and head commit.
- Files read / files changed / files deleted / files merged.
- Tests removed, with a count per reason from the list above, and the five
  most telling examples (file, test name, why).
- Per sped-up file: before and after in ms on this machine.
- Tests you repaired, product bugs you fixed, tests left as `it.fails`.
- Anything in your list you did not get to, by file name.

## Second pass (only when your task says "second pass")

The files in `.test-prune/pass2-NN.tsv` were already reviewed once, under a
narrower rule set: only tests that cannot fail, test a mock, repeat another
test, pin source text or restate a constant were removed, and the slow files
were already reworked. That pass removed few tests. Yours applies the full
list under "Useless tests: remove them", above all the owner's rule: one test
per behaviour, and no tests for trivial code, copy, styling, config, or what
the type checker catches.

- Removals and repairs only. Don't rework tests for speed again, and don't
  split files an earlier pass merged. Merging further small files with the
  same mocks is welcome.
- Your branch is `prune2-NN`, created from `origin/speed-up-and-prune-tests`.
- Everything else in this brief applies: read every file, try a test when
  you are not sure it can fail, keep regression, security and accessibility
  tests, commit step by step, push, report.
